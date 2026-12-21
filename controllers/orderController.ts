import { Request, Response } from 'express';
import crypto from 'crypto';
import { fromNodeHeaders } from 'better-auth/node';
import { Order, type OrderStatus } from '../models/Order';
import { getAuth } from '../config/auth';

interface SessionUser {
  id: string;
  email: string;
  name?: string;
  role?: string;
}

async function getSessionUser(req: Request): Promise<SessionUser | null> {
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
}

function isStaff(user: SessionUser): boolean {
  return user.role === 'admin' || user.role === 'manager' || user.role === 'store_manager';
}

function canAccessOrder(order: { userId: string; userEmail: string }, user: SessionUser): boolean {
  if (isStaff(user)) return true;
  return order.userId === user.id || (Boolean(user.email) && order.userEmail === user.email);
}

const STATUS_PROGRESS_MAP: Record<OrderStatus, number> = {
  pending: 5,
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

// POST /api/orders
export async function createOrder(req: Request, res: Response): Promise<void> {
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
    } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ success: false, message: 'Cart items are required.' });
      return;
    }

    if (!address || !Array.isArray(destination) || destination.length !== 2) {
      res.status(400).json({ success: false, message: 'Valid delivery address and coordinates are required.' });
      return;
    }

    const computedSubtotal =
      typeof subtotal === 'number' && subtotal >= 0
        ? subtotal
        : items.reduce(
            (sum: number, i: { price?: number; qty?: number }) =>
              sum + (i.price || 0) * (i.qty || 1),
            0
          );

    const computedTotal =
      typeof total === 'number' && total >= 0 ? total : computedSubtotal + Number(deliveryFee || 0);

    const order = await Order.create({
      orderId: generateOrderId(),
      userId: sessionUser.id,
      userEmail: sessionUser.email,
      userName: sessionUser.name || 'GreenBasket Customer',
      storeName: storeName || items[0]?.storeName || 'GreenBasket Flagship',
      items,
      subtotal: computedSubtotal,
      deliveryFee: Number(deliveryFee || 0),
      total: computedTotal,
      paymentMethod: paymentMethod === 'sslcommerz' ? 'sslcommerz' : 'cod',
      paymentStatus: 'unpaid',
      orderStatus: 'pending',
      riderName: 'Sohel',
      riderProgress: STATUS_PROGRESS_MAP.pending,
      address: String(address).trim(),
      destination: [Number(destination[0]), Number(destination[1])],
    });

    res.status(201).json({ success: true, order });
  } catch (err) {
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

// GET /api/orders/user/:email (owner or staff only)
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

// GET /api/orders (supports ?userId= scoped to caller unless staff)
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

// GET /api/orders/:id (matches Mongo _id or orderId, strictly scoped)
export async function getOrderById(req: Request, res: Response): Promise<void> {
  try {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const idOrCode = req.params.id;
    const order = /^[a-f\d]{24}$/i.test(idOrCode)
      ? await Order.findById(idOrCode)
      : await Order.findOne({ orderId: idOrCode });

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
    res.status(400).json({ success: false, message: 'Invalid order identifier.' });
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

    const idOrCode = req.params.id;
    const order = /^[a-f\d]{24}$/i.test(idOrCode)
      ? await Order.findById(idOrCode)
      : await Order.findOne({ orderId: idOrCode });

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

    order.orderStatus = 'cancelled';
    order.riderProgress = 0;
    await order.save();

    res.json({ success: true, order });
  } catch (err) {
    console.error('cancelOrder error:', err);
    res.status(400).json({ success: false, message: 'Could not cancel order.' });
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

    const nextStatus = req.body.orderStatus as OrderStatus;
    if (!Object.prototype.hasOwnProperty.call(STATUS_PROGRESS_MAP, nextStatus)) {
      res.status(400).json({ success: false, message: 'Invalid order status.' });
      return;
    }

    const idOrCode = req.params.id;
    const order = /^[a-f\d]{24}$/i.test(idOrCode)
      ? await Order.findById(idOrCode)
      : await Order.findOne({ orderId: idOrCode });

    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    order.orderStatus = nextStatus;
    order.riderProgress =
      typeof req.body.riderProgress === 'number'
        ? Math.max(0, Math.min(100, req.body.riderProgress))
        : STATUS_PROGRESS_MAP[nextStatus];

    await order.save();
    res.json({ success: true, order });
  } catch (err) {
    console.error('updateOrderStatus error:', err);
    res.status(400).json({ success: false, message: 'Failed to update order status.' });
  }
}