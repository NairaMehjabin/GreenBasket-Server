import { Request, Response } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { fromNodeHeaders } from 'better-auth/node';
import { Order, type OrderStatus, type PaymentMethod } from '../models/Order';
import { Transaction } from '../models/Transaction';
import { Product } from '../models/Product';
import { getAuth } from '../config/auth';

interface SessionUser {
  id: string;
  email: string;
  name?: string;
  role?: string;
}

interface OrderLineItem {
  productId?: string;
  name: string;
  storeName?: string;
  unit?: string;
  price: number;
  qty: number;
  image?: string;
}

async function getSessionUser(req: Request): Promise<SessionUser | null> {
  try {
    const auth = await getAuth();
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (!session?.user) return null;

    const raw = session.user as unknown as Record<string, unknown>;
    return {
      id: String(raw.id || ''),
      email: String(raw.email || '').toLowerCase(),
      name: typeof raw.name === 'string' ? raw.name : 'Member',
      role: typeof raw.role === 'string' ? raw.role.toLowerCase() : 'customer',
    };
  } catch (err) {
    console.error('getSessionUser error:', err);
    return null;
  }
}

function isStaff(user: SessionUser): boolean {
  return user.role === 'admin' || user.role === 'manager' || user.role === 'store_manager';
}

function canAccessOrder(order: { userId: string; userEmail: string }, user: SessionUser): boolean {
  if (isStaff(user)) return true;
  return order.userId === user.id || (Boolean(user.email) && order.userEmail === user.email);
}

const STATUS_PROGRESS_MAP: Record<OrderStatus, number> = {
  pending: 0,
  approved: 0,
  disapproved: 0,
  confirmed: 20,
  preparing: 40,
  ready_for_delivery: 55,
  out_for_delivery: 75,
  delivered: 100,
  cancelled: 0,
};

function generateOrderId(): string {
  const stamp = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `GB-${stamp}-${rand}`;
}

function generateTxnId(prefix: 'COD' | 'STR'): string {
  return `TXN-${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

async function findOrderByIdOrCode(idOrCode: string) {
  const trimmed = String(idOrCode || '').trim();
  if (!trimmed) return null;
  if (/^[a-f\d]{24}$/i.test(trimmed)) {
    return Order.findById(trimmed);
  }
  return Order.findOne({ orderId: trimmed });
}

async function decrementStockForItems(items: OrderLineItem[]): Promise<{
  ok: boolean;
  message?: string;
  applied: Array<{ productId: string; qty: number }>;
}> {
  const applied: Array<{ productId: string; qty: number }> = [];

  for (const item of items) {
    const pid = item.productId;
    const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
    if (!pid || qty <= 0 || !mongoose.Types.ObjectId.isValid(pid)) continue;

    const updated = await Product.findOneAndUpdate(
      { _id: pid, stock: { $gte: qty } },
      { $inc: { stock: -qty } },
      { new: true }
    );

    if (!updated) {
      for (const prev of applied) {
        await Product.findByIdAndUpdate(prev.productId, { $inc: { stock: prev.qty } }).catch(() => {});
      }
      return {
        ok: false,
        message: `Insufficient stock for ${item.name || 'an item in your basket'}.`,
        applied: [],
      };
    }

    applied.push({ productId: pid, qty });
  }

  return { ok: true, applied };
}

async function restoreStockForItems(items: OrderLineItem[]): Promise<void> {
  for (const item of items) {
    const pid = item.productId;
    const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
    if (!pid || qty <= 0 || !mongoose.Types.ObjectId.isValid(pid)) continue;

    await Product.findByIdAndUpdate(pid, { $inc: { stock: qty } }).catch(() => {});
  }
}

async function markCodTransactionPaidOnDelivery(orderId: string): Promise<void> {
  await Transaction.findOneAndUpdate(
    { orderId, paymentMethod: 'cod', status: { $nin: ['cancelled', 'refunded'] } },
    { $set: { status: 'paid', paidAt: new Date() } }
  ).catch(() => {});
}

async function cancelUnpaidTransactionOnOrderCancel(orderId: string): Promise<void> {
  await Transaction.findOneAndUpdate(
    { orderId, status: { $nin: ['paid', 'refunded'] } },
    { $set: { status: 'cancelled' } }
  ).catch(() => {});
}

// POST /api/orders
export async function createOrder(req: Request, res: Response): Promise<void> {
  let appliedStock: Array<{ productId: string; qty: number }> = [];

  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required to place an order.' });
      return;
    }

    const {
      items,
      subtotal,
      deliveryFee = 2.5,
      total,
      paymentMethod = 'cod',
      address,
      destination,
      storeName,
      customerName,
      customerPhone,
    } = (req.body || {}) as {
      items?: OrderLineItem[];
      subtotal?: number;
      deliveryFee?: number;
      total?: number;
      paymentMethod?: string;
      address?: string;
      destination?: [number, number];
      storeName?: string;
      customerName?: string;
      customerPhone?: string;
    };

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ success: false, message: 'Cart items are required.' });
      return;
    }

    const normalizedPhone = String(customerPhone || '').trim();
    const phoneDigits = normalizedPhone.replace(/\D/g, '');
    if (phoneDigits.length < 7) {
      res.status(400).json({
        success: false,
        message: 'A valid contact phone number is required before checkout.',
      });
      return;
    }

    if (!address || !Array.isArray(destination) || destination.length !== 2) {
      res.status(400).json({
        success: false,
        message: 'Valid delivery address and coordinates are required.',
      });
      return;
    }

    const stockResult = await decrementStockForItems(items);
    if (!stockResult.ok) {
      res.status(409).json({
        success: false,
        message: stockResult.message || 'Insufficient stock for one or more items.',
      });
      return;
    }
    appliedStock = stockResult.applied;

    const computedSubtotal =
      typeof subtotal === 'number' && Number.isFinite(subtotal) && subtotal >= 0
        ? subtotal
        : items.reduce((sum, i) => sum + (Number(i.price) || 0) * (Number(i.qty) || 1), 0);

    const safeFee = Number.isFinite(Number(deliveryFee)) ? Math.max(0, Number(deliveryFee)) : 2.5;
    const computedTotal =
      typeof total === 'number' && Number.isFinite(total) && total >= 0
        ? total
        : computedSubtotal + safeFee;

    const normalizedMethod: PaymentMethod =
      paymentMethod === 'stripe'
        ? 'stripe'
        : paymentMethod === 'sslcommerz'
          ? 'sslcommerz'
          : 'cod';
    const txnMethod: 'cod' | 'stripe' = normalizedMethod === 'cod' ? 'cod' : 'stripe';
    const txnCode = generateTxnId(txnMethod === 'stripe' ? 'STR' : 'COD');
    const resolvedStoreName = storeName || items[0]?.storeName || 'GreenBasket Flagship';
    const resolvedCustomerName =
      typeof customerName === 'string' && customerName.trim()
        ? customerName.trim()
        : sessionUser.name || 'GreenBasket Customer';

    const order = await Order.create({
      orderId: generateOrderId(),
      userId: sessionUser.id,
      userEmail: sessionUser.email,
      userName: resolvedCustomerName,
      customerPhone: normalizedPhone,
      storeName: resolvedStoreName,
      items,
      subtotal: computedSubtotal,
      deliveryFee: safeFee,
      total: computedTotal,
      paymentMethod: normalizedMethod,
      paymentStatus: 'unpaid',
      approvalStatus: 'pending',
      transactionId: txnCode,
      orderStatus: 'pending',
      riderName: 'Sohel',
      riderProgress: 0,
      address: String(address).trim(),
      destination: [Number(destination[0]) || 24.3636, Number(destination[1]) || 88.6084],
      stockDeducted: appliedStock.length > 0,
      stockRestored: false,
    });

    await Transaction.create({
      transactionId: txnCode,
      orderId: order.orderId,
      orderObjectId: order._id,
      userId: sessionUser.id,
      customerEmail: sessionUser.email,
      customerName: resolvedCustomerName,
      storeName: resolvedStoreName,
      paymentMethod: txnMethod,
      amount: computedTotal,
      deliveryFee: safeFee,
      currency: 'bdt',
      status: 'pending',
    });

    res.status(201).json({ success: true, order, transactionId: txnCode });
  } catch (err) {
    for (const prev of appliedStock) {
      await Product.findByIdAndUpdate(prev.productId, { $inc: { stock: prev.qty } }).catch(() => {});
    }
    console.error('createOrder error:', err);
    res.status(500).json({ success: false, message: 'Failed to create order.' });
  }
}

// GET /api/orders/mine
export async function getMyOrders(req: Request, res: Response): Promise<void> {
  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const orders = await Order.find({
      $or: [{ userId: sessionUser.id }, { userEmail: sessionUser.email }],
    }).sort({ createdAt: -1 });

    res.json({ success: true, orders });
  } catch (err) {
    console.error('getMyOrders error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch orders.' });
  }
}

// GET /api/orders/user/:email
export async function getOrdersByUserEmail(req: Request, res: Response): Promise<void> {
  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const requestedEmail = decodeURIComponent(req.params.email || '').toLowerCase().trim();
    if (!isStaff(sessionUser) && requestedEmail !== sessionUser.email) {
      res.status(403).json({ success: false, message: 'You can only view your own orders.' });
      return;
    }

    const orders = await Order.find({ userEmail: requestedEmail }).sort({ createdAt: -1 });
    res.json({ success: true, orders });
  } catch (err) {
    console.error('getOrdersByUserEmail error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch user orders.' });
  }
}

// GET /api/orders
export async function getOrders(req: Request, res: Response): Promise<void> {
  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const requestedUserId = typeof req.query.userId === 'string' ? req.query.userId : '';
    if (!isStaff(sessionUser)) {
      if (requestedUserId && requestedUserId !== sessionUser.id) {
        res.status(403).json({ success: false, message: 'Forbidden.' });
        return;
      }
      const orders = await Order.find({
        $or: [{ userId: sessionUser.id }, { userEmail: sessionUser.email }],
      }).sort({ createdAt: -1 });
      res.json({ success: true, orders });
      return;
    }

    const filter = requestedUserId ? { userId: requestedUserId } : {};
    const orders = await Order.find(filter).sort({ createdAt: -1 });
    res.json({ success: true, orders });
  } catch (err) {
    console.error('getOrders error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch orders.' });
  }
}

// GET /api/orders/:id
export async function getOrderById(req: Request, res: Response): Promise<void> {
  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const order = await findOrderByIdOrCode(req.params.id);
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    if (!canAccessOrder(order, sessionUser)) {
      res.status(403).json({ success: false, message: 'You do not have permission to view this order.' });
      return;
    }

    res.json({ success: true, order });
  } catch (err) {
    console.error('getOrderById error:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch order.' });
  }
}

// PATCH /api/orders/:id/cancel
export async function cancelOrder(req: Request, res: Response): Promise<void> {
  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const order = await findOrderByIdOrCode(req.params.id);
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    if (!canAccessOrder(order, sessionUser)) {
      res.status(403).json({ success: false, message: 'Forbidden.' });
      return;
    }

    if (order.orderStatus === 'out_for_delivery' || order.orderStatus === 'delivered') {
      res.status(400).json({ success: false, message: 'Order can no longer be cancelled.' });
      return;
    }

    if (order.stockDeducted !== false && !order.stockRestored) {
      await restoreStockForItems(order.items || []);
      order.stockRestored = true;
    }

    order.orderStatus = 'cancelled';
    order.riderProgress = 0;
    await order.save();

    await cancelUnpaidTransactionOnOrderCancel(order.orderId);

    res.json({ success: true, order });
  } catch (err) {
    console.error('cancelOrder error:', err);
    res.status(500).json({ success: false, message: 'Could not cancel order.' });
  }
}

// PATCH /api/orders/:id/status (manager/admin only)
export async function updateOrderStatus(req: Request, res: Response): Promise<void> {
  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    if (!isStaff(sessionUser)) {
      res.status(403).json({ success: false, message: 'Manager or admin role required.' });
      return;
    }

    const nextStatus = req.body?.orderStatus as OrderStatus;
    if (!nextStatus || !Object.prototype.hasOwnProperty.call(STATUS_PROGRESS_MAP, nextStatus)) {
      res.status(400).json({ success: false, message: 'Invalid order status.' });
      return;
    }

    const order = await findOrderByIdOrCode(req.params.id);
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    if (nextStatus === 'disapproved') {
      order.approvalStatus = 'disapproved';
      order.rejectionReason =
        typeof req.body?.reason === 'string' && req.body.reason.trim()
          ? req.body.reason.trim()
          : 'Disapproved by manager';

      if (order.stockDeducted !== false && !order.stockRestored) {
        await restoreStockForItems(order.items || []);
        order.stockRestored = true;
      }
      await cancelUnpaidTransactionOnOrderCancel(order.orderId);

      order.orderStatus = 'disapproved';
      order.riderProgress = 0;
      await order.save();
      res.json({ success: true, order });
      return;
    }

    if (nextStatus === 'approved') {
      order.approvalStatus = 'approved';
      order.rejectionReason = undefined;
      order.orderStatus = 'approved';
      order.riderProgress = 0;
      await order.save();
      res.json({ success: true, order });
      return;
    }

    if (
      order.approvalStatus !== 'approved' &&
      nextStatus !== 'pending' &&
      nextStatus !== 'cancelled'
    ) {
      res.status(400).json({
        success: false,
        message: 'Order must be approved by a manager before advancing delivery status.',
      });
      return;
    }

    // For Stripe orders, require payment before rider dispatch begins.
    if (
      order.paymentMethod === 'stripe' &&
      order.paymentStatus !== 'paid' &&
      nextStatus !== 'pending' &&
      nextStatus !== 'cancelled'
    ) {
      res.status(409).json({
        success: false,
        message: 'Customer must complete Stripe payment before the rider can start delivery.',
      });
      return;
    }

    if (nextStatus === 'cancelled') {
      if (order.stockDeducted !== false && !order.stockRestored) {
        await restoreStockForItems(order.items || []);
        order.stockRestored = true;
      }
      await cancelUnpaidTransactionOnOrderCancel(order.orderId);
    }

    if (nextStatus === 'delivered') {
      if (order.paymentMethod === 'cod') {
        order.paymentStatus = 'paid';
        await markCodTransactionPaidOnDelivery(order.orderId);
      }
      order.orderStatus = 'delivered';
      order.riderProgress = 100;
      await order.save();
      res.json({ success: true, order });
      return;
    }

    order.orderStatus = nextStatus;
    if (nextStatus === 'pending') {
      order.riderProgress = 0;
    } else if (typeof req.body?.riderProgress === 'number' && Number.isFinite(req.body.riderProgress)) {
      order.riderProgress = Math.max(0, Math.min(100, req.body.riderProgress));
    } else {
      order.riderProgress = STATUS_PROGRESS_MAP[nextStatus];
    }

    await order.save();
    res.json({ success: true, order });
  } catch (err) {
    console.error('updateOrderStatus error:', err);
    res.status(500).json({ success: false, message: 'Failed to update order status.' });
  }
}

// DELETE /api/orders/:id
export async function deleteOrder(req: Request, res: Response): Promise<void> {
  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const order = await findOrderByIdOrCode(req.params.id);
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    if (!canAccessOrder(order, sessionUser)) {
      res.status(403).json({ success: false, message: 'Forbidden.' });
      return;
    }

    if (
      order.orderStatus !== 'delivered' &&
      order.orderStatus !== 'cancelled' &&
      order.orderStatus !== 'disapproved'
    ) {
      res.status(400).json({
        success: false,
        message: 'Only delivered, cancelled, or disapproved orders can be deleted.',
      });
      return;
    }

    await Order.deleteOne({ _id: order._id });
    res.json({ success: true, deletedOrderId: order.orderId });
  } catch (err) {
    console.error('deleteOrder error:', err);
    res.status(500).json({ success: false, message: 'Could not delete order.' });
  }
}

// DELETE /api/orders/clear-finished
export async function clearFinishedOrders(req: Request, res: Response): Promise<void> {
  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const ownerClause =
      isStaff(sessionUser) && req.query.all === 'true'
        ? {}
        : { $or: [{ userId: sessionUser.id }, { userEmail: sessionUser.email }] };

    const result = await Order.deleteMany({
      ...ownerClause,
      orderStatus: { $in: ['delivered', 'cancelled', 'disapproved'] },
    });

    res.json({
      success: true,
      deletedCount: result.deletedCount ?? 0,
    });
  } catch (err) {
    console.error('clearFinishedOrders error:', err);
    res.status(500).json({ success: false, message: 'Failed to clear finished orders.' });
  }
}

// PATCH /api/orders/:id/complete
export async function completeOrderDelivery(req: Request, res: Response): Promise<void> {
  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const order = await findOrderByIdOrCode(req.params.id);
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    if (!canAccessOrder(order, sessionUser)) {
      res.status(403).json({ success: false, message: 'Forbidden.' });
      return;
    }

    if (
      order.approvalStatus !== 'approved' ||
      order.orderStatus === 'pending' ||
      order.orderStatus === 'approved' ||
      order.orderStatus === 'cancelled' ||
      order.orderStatus === 'disapproved'
    ) {
      res.status(400).json({
        success: false,
        message: 'Only dispatched orders can be marked as delivered.',
      });
      return;
    }

    order.orderStatus = 'delivered';
    order.riderProgress = 100;
    if (order.paymentMethod === 'cod') {
      order.paymentStatus = 'paid';
      await markCodTransactionPaidOnDelivery(order.orderId);
    }
    await order.save();

    res.json({ success: true, order });
  } catch (err) {
    console.error('completeOrderDelivery error:', err);
    res.status(500).json({ success: false, message: 'Could not mark order as delivered.' });
  }
}