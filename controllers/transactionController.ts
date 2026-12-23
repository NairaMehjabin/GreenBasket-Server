import { Request, Response } from 'express';
import Stripe from 'stripe';
import { fromNodeHeaders } from 'better-auth/node';
import { Transaction } from '../models/Transaction';
import { Order } from '../models/Order';
import { getAuth } from '../config/auth';
import { refundOrderPayment } from '../services/refundService';

export { refundOrderPayment };

const stripeSecret = process.env.STRIPE_SECRET_KEY || '';
const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '';
const stripe = stripeSecret ? new Stripe(stripeSecret) : null;
const CLIENT_URL = (process.env.CLIENT_URL || 'http://localhost:3000')
  .split(',')[0]
  .trim()
  .replace(/\/+$/, '');

async function getSessionUser(req: Request) {
  const auth = await getAuth();
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session?.user) return null;
  const raw = session.user as unknown as Record<string, unknown>;
  return {
    id: String(raw.id || ''),
    email: String(raw.email || '').toLowerCase(),
    name: typeof raw.name === 'string' ? raw.name : 'Member',
    role: typeof raw.role === 'string' ? raw.role.toLowerCase() : 'customer',
  };
}

function isStaff(role: string) {
  return role === 'admin' || role === 'manager' || role === 'store_manager';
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
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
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
          refundedAmount: {
            $sum: { $cond: [{ $eq: ['$status', 'refunded'] }, '$amount', 0] },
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
        refundedAmount: 0,
      },
    });
  } catch (err) {
    console.error('getTransactions error:', err);
    res.status(500).json({ success: false, message: 'Failed to load transactions.' });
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
    const refunds = transactions.filter((t) => t.status === 'refunded');

    res.json({
      success: true,
      transactions,
      refunds,
      summary: {
        totalCount: transactions.length,
        refundCount: refunds.length,
        refundedAmount: refunds.reduce((sum, r) => sum + Number(r.amount || 0), 0),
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

    const { orderId } = req.body as { orderId?: string };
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
      { $set: { stripeSessionId: session.id, paymentMethod: 'stripe' } },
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
      order.paymentStatus = 'paid';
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

      res.json({ success: true, status: 'paid', orderId: order.orderId });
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
        await Order.findOneAndUpdate(
          { orderId },
          { $set: { paymentStatus: 'paid', stripeSessionId: session.id } }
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
    } else if (event.type === 'charge.refunded') {
      const charge = event.data.object as Stripe.Charge;
      const paymentIntentId =
        typeof charge.payment_intent === 'string' ? charge.payment_intent : undefined;
      if (paymentIntentId) {
        const txn = await Transaction.findOneAndUpdate(
          { stripePaymentIntentId: paymentIntentId },
          { $set: { status: 'refunded' } }
        );
        if (txn?.orderId) {
          await Order.findOneAndUpdate(
            { orderId: txn.orderId },
            { $set: { paymentStatus: 'refunded', refundedAt: new Date() } }
          );
        }
      }
    }

    res.json({ received: true });
  } catch (err) {
    console.error('Stripe webhook handler error:', err);
    res.status(500).json({ received: false });
  }
}

// POST /api/transactions/:orderId/refund
export async function refundOrderTransaction(req: Request, res: Response): Promise<void> {
  try {
    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }
    if (!isStaff(user.role)) {
      res.status(403).json({ success: false, message: 'Manager or admin role required.' });
      return;
    }

    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim()
        : 'Refunded by manager';

    const result = await refundOrderPayment(req.params.orderId, reason);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('refundOrderTransaction error:', err);
    res.status(400).json({
      success: false,
      message: err instanceof Error ? err.message : 'Failed to process refund.',
    });
  }
}