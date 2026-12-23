import { Request, Response } from 'express';
import Stripe from 'stripe';
import { fromNodeHeaders } from 'better-auth/node';
import { Transaction } from '../models/Transaction';
import { Order } from '../models/Order';
import { getAuth } from '../config/auth';

const stripeSecret = process.env.STRIPE_SECRET_KEY || '';
const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '';
const stripe = stripeSecret ? new Stripe(stripeSecret) : null;
const CLIENT_URL = (process.env.CLIENT_URL || 'http://localhost:3000')
  .split(',')[0]
  .trim()
  .replace(/\/+$/, '');

function extractStoreName(raw: Record<string, unknown>): string {
  const candidates = [raw.storeName, raw.assignedStore, raw.assignedStoreName, raw.store];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function getSessionUser(req: Request) {
  try {
    const auth = await getAuth();
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session?.user) return null;
    const raw = session.user as unknown as Record<string, unknown>;
    return {
      id: String(raw.id || ''),
      email: String(raw.email || '').toLowerCase(),
      name: typeof raw.name === 'string' ? raw.name : 'Member',
      role: typeof raw.role === 'string' ? raw.role.toLowerCase() : 'customer',
      storeName: extractStoreName(raw) || undefined,
    };
  } catch (err) {
    console.error('getSessionUser error:', err);
    return null;
  }
}

function isStaff(role: string) {
  return role === 'admin' || role === 'manager' || role === 'store_manager';
}

function isOrderApproved(order: { approvalStatus?: string; orderStatus?: string }) {
  return (
    order.approvalStatus === 'approved' ||
    ['approved', 'confirmed', 'preparing', 'ready_for_delivery', 'out_for_delivery', 'delivered'].includes(
      String(order.orderStatus || '').toLowerCase()
    )
  );
}

// GET /api/transactions (Admin only)
export async function getTransactions(req: Request, res: Response): Promise<void> {
  try {
    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }
    if (user.role !== 'admin') {
      res.status(403).json({ success: false, message: 'Admin access required.' });
      return;
    }

    const filter: Record<string, unknown> = {};
    const status =
      typeof req.query.status === 'string' ? req.query.status.toLowerCase().trim() : '';
    const method =
      typeof req.query.method === 'string' ? req.query.method.toLowerCase().trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    if (status && status !== 'all') filter.status = status;
    if (method && method !== 'all') filter.paymentMethod = method;
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      filter.$or = [
        { transactionId: rx },
        { orderId: rx },
        { customerEmail: rx },
        { customerName: rx },
      ];
    }

    const transactions = await Transaction.find(filter).sort({ createdAt: -1 }).lean();

    const summaryAgg = await Transaction.aggregate([
      {
        $group: {
          _id: null,
          totalCount: { $sum: 1 },
          paidRevenue: {
            $sum: { $cond: [{ $eq: ['$status', 'paid'] }, '$amount', 0] },
          },
          codPendingAmount: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$paymentMethod', 'cod'] },
                    { $eq: ['$status', 'pending'] },
                  ],
                },
                '$amount',
                0,
              ],
            },
          },
        },
      },
    ]);

    res.json({
      success: true,
      transactions,
      summary: summaryAgg[0] || {
        totalCount: 0,
        paidRevenue: 0,
        codPendingAmount: 0,
      },
    });
  } catch (err) {
    console.error('getTransactions error:', err);
    res.status(500).json({ success: false, message: 'Failed to load transactions.' });
  }
}

// GET /api/transactions/manager (Store Manager scoped to assigned store; Admin can pass ?storeName=)
export async function getManagerTransactions(req: Request, res: Response): Promise<void> {
  try {
    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }
    if (!isStaff(user.role)) {
      res.status(403).json({ success: false, message: 'Store manager or admin access required.' });
      return;
    }

    const requestedStore =
      typeof req.query.storeName === 'string' ? req.query.storeName.trim() : '';
    const effectiveStore =
      user.role === 'admin' ? requestedStore : user.storeName || requestedStore;

    const baseFilter: Record<string, unknown> = {};
    if (effectiveStore) {
      baseFilter.storeName = new RegExp(`^${escapeRegex(effectiveStore)}$`, 'i');
    }

    const filter: Record<string, unknown> = { ...baseFilter };
    const status =
      typeof req.query.status === 'string' ? req.query.status.toLowerCase().trim() : '';
    const method =
      typeof req.query.method === 'string' ? req.query.method.toLowerCase().trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    if (status && status !== 'all') filter.status = status;
    if (method && method !== 'all') filter.paymentMethod = method;
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      filter.$or = [
        { transactionId: rx },
        { orderId: rx },
        { customerEmail: rx },
        { customerName: rx },
      ];
    }

    const transactions = await Transaction.find(filter).sort({ createdAt: -1 }).lean();

    const summaryAgg = await Transaction.aggregate([
      { $match: baseFilter },
      {
        $group: {
          _id: null,
          totalCount: { $sum: 1 },
          paidRevenue: {
            $sum: { $cond: [{ $eq: ['$status', 'paid'] }, '$amount', 0] },
          },
          codPendingAmount: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$paymentMethod', 'cod'] },
                    { $eq: ['$status', 'pending'] },
                  ],
                },
                '$amount',
                0,
              ],
            },
          },
        },
      },
    ]);

    res.json({
      success: true,
      storeName: effectiveStore || null,
      transactions,
      summary: summaryAgg[0] || {
        totalCount: 0,
        paidRevenue: 0,
        codPendingAmount: 0,
      },
    });
  } catch (err) {
    console.error('getManagerTransactions error:', err);
    res.status(500).json({ success: false, message: 'Failed to load store transactions.' });
  }
}

// GET /api/transactions/mine
export async function getMyTransactions(req: Request, res: Response): Promise<void> {
  try {
    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const status =
      typeof req.query.status === 'string' ? req.query.status.toLowerCase().trim() : '';
    const filter: Record<string, unknown> = {
      $or: [{ userId: user.id }, { customerEmail: user.email }],
    };
    if (status && status !== 'all') {
      filter.status = status;
    }

    const transactions = await Transaction.find(filter).sort({ createdAt: -1 }).lean();

    res.json({
      success: true,
      transactions,
      summary: {
        totalCount: transactions.length,
      },
    });
  } catch (err) {
    console.error('getMyTransactions error:', err);
    res.status(500).json({ success: false, message: 'Failed to load your transactions.' });
  }
}

// POST /api/transactions/stripe/checkout
export async function createStripeCheckoutSession(req: Request, res: Response): Promise<void> {
  try {
    if (!stripe) {
      res.status(500).json({ success: false, message: 'Stripe is not configured on the server.' });
      return;
    }

    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const { orderId } = (req.body || {}) as { orderId?: string };
    if (!orderId) {
      res.status(400).json({ success: false, message: 'orderId is required.' });
      return;
    }

    const order = await Order.findOne({ orderId });
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    if (order.userId !== user.id && order.userEmail !== user.email) {
      res.status(403).json({ success: false, message: 'Forbidden.' });
      return;
    }

    if (order.paymentStatus === 'paid') {
      res.status(400).json({ success: false, message: 'This order is already paid.' });
      return;
    }

    if (
      order.orderStatus === 'cancelled' ||
      order.orderStatus === 'disapproved' ||
      order.approvalStatus === 'disapproved'
    ) {
      res.status(400).json({ success: false, message: 'Cancelled or disapproved orders cannot be paid.' });
      return;
    }

    if (!isOrderApproved(order)) {
      res.status(409).json({
        success: false,
        message: 'Stripe payment unlocks after manager approval.',
      });
      return;
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer_email: order.userEmail,
      line_items: [
        {
          price_data: {
            currency: 'bdt',
            product_data: { name: `GreenBasket Order ${order.orderId}` },
            unit_amount: Math.max(50, Math.round(Number(order.total || 0) * 100)),
          },
          quantity: 1,
        },
      ],
      metadata: { orderId: order.orderId },
      success_url: `${CLIENT_URL}/orders?payment=success&orderId=${encodeURIComponent(order.orderId)}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${CLIENT_URL}/orders?payment=cancelled&orderId=${encodeURIComponent(order.orderId)}`,
    });

    order.stripeSessionId = session.id;
    await order.save();

    await Transaction.findOneAndUpdate(
      { orderId: order.orderId },
      { $set: { stripeSessionId: session.id, paymentMethod: 'stripe', status: 'pending' } },
      { upsert: false }
    );

    res.json({ success: true, checkoutUrl: session.url, sessionId: session.id });
  } catch (err) {
    console.error('createStripeCheckoutSession error:', err);
    res.status(500).json({ success: false, message: 'Failed to create Stripe checkout session.' });
  }
}

// GET /api/transactions/stripe/verify
export async function verifyStripeSession(req: Request, res: Response): Promise<void> {
  try {
    if (!stripe) {
      res.status(500).json({ success: false, message: 'Stripe is not configured on the server.' });
      return;
    }

    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const orderId = typeof req.query.orderId === 'string' ? req.query.orderId : '';
    const sessionIdParam = typeof req.query.session_id === 'string' ? req.query.session_id : '';

    const order = orderId
      ? await Order.findOne({ orderId })
      : sessionIdParam
        ? await Order.findOne({ stripeSessionId: sessionIdParam })
        : null;

    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    if (!isStaff(user.role) && order.userId !== user.id && order.userEmail !== user.email) {
      res.status(403).json({ success: false, message: 'Forbidden.' });
      return;
    }

    const sessionId = sessionIdParam || order.stripeSessionId;
    if (!sessionId) {
      res.status(400).json({ success: false, message: 'No Stripe session found for order.' });
      return;
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const paymentIntentId =
      typeof session.payment_intent === 'string' ? session.payment_intent : undefined;

    if (session.payment_status === 'paid') {
      const approved = isOrderApproved(order);
      order.paymentStatus = 'paid';
      if (approved && (order.orderStatus === 'approved' || order.orderStatus === 'pending')) {
        order.orderStatus = 'confirmed';
        order.riderProgress = Math.max(Number(order.riderProgress) || 0, 20);
      }
      await order.save();

      await Transaction.findOneAndUpdate(
        { orderId: order.orderId },
        {
          $set: {
            status: 'paid',
            stripeSessionId: session.id,
            ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
            paidAt: new Date(),
          },
        }
      );

      res.json({
        success: true,
        status: 'paid',
        orderId: order.orderId,
      });
      return;
    }

    res.json({
      success: true,
      status: session.payment_status || 'pending',
      orderId: order.orderId,
    });
  } catch (err) {
    console.error('verifyStripeSession error:', err);
    res.status(500).json({ success: false, message: 'Failed to verify Stripe session.' });
  }
}

// POST /api/transactions/stripe/webhook
export async function handleStripeWebhook(req: Request, res: Response): Promise<void> {
  if (!stripe) {
    res.status(500).json({ received: false, message: 'Stripe is not configured.' });
    return;
  }

  let event: Stripe.Event;

  try {
    const signature = req.headers['stripe-signature'];
    if (stripeWebhookSecret && typeof signature === 'string') {
      event = stripe.webhooks.constructEvent(req.body as Buffer, signature, stripeWebhookSecret);
    } else {
      const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body);
      event = JSON.parse(raw) as Stripe.Event;
    }
  } catch (err) {
    console.error('Stripe webhook signature error:', err);
    res.status(400).json({ received: false, message: 'Invalid webhook payload.' });
    return;
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;
      const orderId = session.metadata?.orderId;
      const paymentIntentId =
        typeof session.payment_intent === 'string' ? session.payment_intent : undefined;

      if (orderId && session.payment_status === 'paid') {
        const existing = await Order.findOne({ orderId });
        const approved = existing ? isOrderApproved(existing) : false;
        const nextOrderStatus =
          approved && (existing?.orderStatus === 'approved' || existing?.orderStatus === 'pending')
            ? 'confirmed'
            : existing?.orderStatus;
        const nextProgress =
          nextOrderStatus === 'confirmed'
            ? Math.max(Number(existing?.riderProgress) || 0, 20)
            : existing?.riderProgress;

        await Order.findOneAndUpdate(
          { orderId },
          {
            $set: {
              paymentStatus: 'paid',
              stripeSessionId: session.id,
              ...(nextOrderStatus ? { orderStatus: nextOrderStatus } : {}),
              ...(typeof nextProgress === 'number' ? { riderProgress: nextProgress } : {}),
            },
          }
        );

        await Transaction.findOneAndUpdate(
          { orderId },
          {
            $set: {
              status: 'paid',
              stripeSessionId: session.id,
              ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
              paidAt: new Date(),
            },
          }
        );
      }
    }

    res.json({ received: true });
  } catch (err) {
    console.error('Stripe webhook handler error:', err);
    res.status(500).json({ received: false });
  }
}