import { Request, Response } from 'express';
import crypto from 'crypto';
import Stripe from 'stripe';
import { fromNodeHeaders } from 'better-auth/node';
import { Transaction } from '../models/Transaction';
import { Order } from '../models/Order';
import { getAuth } from '../config/auth';

const stripeSecret = process.env.STRIPE_SECRET_KEY || '';
const stripe = stripeSecret ? new Stripe(stripeSecret) : null;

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

// GET /api/transactions (Admin only, supports ?status= & ?method= & ?q=)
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
    const status = typeof req.query.status === 'string' ? req.query.status.toLowerCase().trim() : '';
    const method = typeof req.query.method === 'string' ? req.query.method.toLowerCase().trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    if (status && status !== 'all') filter.status = status;
    if (method && method !== 'all') filter.paymentMethod = method;
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ transactionId: rx }, { orderId: rx }, { customerEmail: rx }, { customerName: rx }];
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
                { $and: [{ $eq: ['$paymentMethod', 'cod'] }, { $eq: ['$status', 'pending'] }] },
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
      summary: summaryAgg[0] || { totalCount: 0, paidRevenue: 0, codPendingAmount: 0 },
    });
  } catch (err) {
    console.error('getTransactions error:', err);
    res.status(500).json({ success: false, message: 'Failed to load transactions.' });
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

    const isOwner = order.userId === user.id || order.userEmail === user.email;
    if (!isOwner && user.role !== 'admin') {
      res.status(403).json({ success: false, message: 'Forbidden.' });
      return;
    }

    const clientUrl = (process.env.CLIENT_URL || 'http://localhost:3000').split(',')[0].trim();
    const amountInMinorUnits = Math.max(50, Math.round(Number(order.total || 0) * 100));

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer_email: order.userEmail || user.email,
      line_items: [
        {
          price_data: {
            currency: 'bdt',
            product_data: {
              name: `GreenBasket Order ${order.orderId}`,
              description: order.storeName || 'GreenBasket Flagship',
            },
            unit_amount: amountInMinorUnits,
          },
          quantity: 1,
        },
      ],
      metadata: {
        orderId: order.orderId,
        userId: user.id,
      },
      success_url: `${clientUrl}/orders?payment=success&orderId=${encodeURIComponent(order.orderId)}`,
      cancel_url: `${clientUrl}/orders?payment=cancelled&orderId=${encodeURIComponent(order.orderId)}`,
    });

    const txnId = `TXN-STR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    await Transaction.findOneAndUpdate(
      { orderId: order.orderId, paymentMethod: 'stripe' },
      {
        $setOnInsert: {
          transactionId: txnId,
          orderId: order.orderId,
          orderObjectId: order._id,
          userId: order.userId,
          customerEmail: order.userEmail,
          customerName: order.userName,
          storeName: order.storeName || 'GreenBasket Flagship',
          paymentMethod: 'stripe',
          amount: order.total,
          deliveryFee: order.deliveryFee,
          currency: 'bdt',
        },
        $set: {
          status: 'pending',
          stripeSessionId: session.id,
        },
      },
      { upsert: true, new: true }
    );

    order.paymentMethod = 'stripe';
    order.transactionId = txnId;
    order.stripeSessionId = session.id;
    await order.save();

    res.json({ success: true, checkoutUrl: session.url, sessionId: session.id, transactionId: txnId });
  } catch (err) {
    console.error('createStripeCheckoutSession error:', err);
    res.status(500).json({ success: false, message: 'Failed to create Stripe checkout session.' });
  }
}

// GET /api/transactions/stripe/verify?orderId=...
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

    const orderId = typeof req.query.orderId === 'string' ? req.query.orderId.trim() : '';
    if (!orderId) {
      res.status(400).json({ success: false, message: 'orderId is required.' });
      return;
    }

    const order = await Order.findOne({ orderId });
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    const isOwner = order.userId === user.id || order.userEmail === user.email;
    if (!isOwner && user.role !== 'admin') {
      res.status(403).json({ success: false, message: 'Forbidden.' });
      return;
    }

    const txn = await Transaction.findOne({ orderId: order.orderId, paymentMethod: 'stripe' });
    const sessionId = order.stripeSessionId || txn?.stripeSessionId;
    if (!sessionId) {
      res.json({ success: true, status: txn?.status || order.paymentStatus });
      return;
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session.payment_status === 'paid') {
      const paymentIntentId =
        typeof session.payment_intent === 'string' ? session.payment_intent : undefined;

      await Transaction.findOneAndUpdate(
        { orderId: order.orderId, paymentMethod: 'stripe' },
        {
          $set: {
            status: 'paid',
            paidAt: txn?.paidAt || new Date(),
            ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
          },
        }
      );

      await Order.findOneAndUpdate(
        { orderId: order.orderId },
        {
          $set: {
            paymentStatus: 'paid',
            ...(paymentIntentId ? { transactionId: paymentIntentId } : {}),
          },
        }
      );

      res.json({ success: true, status: 'paid' });
      return;
    }

    res.json({ success: true, status: txn?.status || order.paymentStatus });
  } catch (err) {
    console.error('verifyStripeSession error:', err);
    res.status(500).json({ success: false, message: 'Failed to verify Stripe session.' });
  }
}

// POST /api/transactions/stripe/webhook (mounted with express.raw in server.ts)
export async function handleStripeWebhook(req: Request, res: Response): Promise<void> {
  if (!stripe) {
    res.status(500).send('Stripe not configured');
    return;
  }

  const sig = req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '';
  let event: Stripe.Event;

  try {
    event = webhookSecret
      ? stripe.webhooks.constructEvent(req.body as Buffer, String(sig || ''), webhookSecret)
      : (JSON.parse((req.body as Buffer).toString('utf8')) as Stripe.Event);
  } catch (err) {
    console.error('Stripe webhook signature error:', err);
    res.status(400).send('Webhook Error');
    return;
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;
    const orderId = session.metadata?.orderId;
    const paymentIntentId =
      typeof session.payment_intent === 'string' ? session.payment_intent : undefined;

    if (orderId) {
      await Transaction.findOneAndUpdate(
        { $or: [{ stripeSessionId: session.id }, { orderId }] },
        {
          $set: {
            status: 'paid',
            paidAt: new Date(),
            ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
          },
        }
      );

      await Order.findOneAndUpdate(
        { orderId },
        {
          $set: {
            paymentStatus: 'paid',
            ...(paymentIntentId ? { transactionId: paymentIntentId } : {}),
          },
        }
      );
    }
  } else if (event.type === 'checkout.session.expired') {
    const session = event.data.object as Stripe.Checkout.Session;
    const orderId = session.metadata?.orderId;
    if (orderId) {
      await Transaction.findOneAndUpdate(
        { $or: [{ stripeSessionId: session.id }, { orderId }] },
        { $set: { status: 'failed' } }
      );
      await Order.findOneAndUpdate({ orderId }, { $set: { paymentStatus: 'failed' } });
    }
  }

  res.json({ received: true });
}