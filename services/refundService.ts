import mongoose from 'mongoose';
import Stripe from 'stripe';
import { Order } from '../models/Order';
import { Transaction } from '../models/Transaction';
import { Product } from '../models/Product';

const stripeSecret = process.env.STRIPE_SECRET_KEY || '';
const stripe = stripeSecret ? new Stripe(stripeSecret) : null;

async function restoreOrderStock(items: Array<{ productId?: string; qty?: number }>) {
  for (const item of items || []) {
    const pid = item.productId;
    const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
    if (!pid || qty <= 0 || !mongoose.Types.ObjectId.isValid(pid)) continue;
    await Product.findByIdAndUpdate(pid, { $inc: { stock: qty } });
  }
}

export async function refundOrderPayment(
  orderId: string,
  reason = 'Disapproved by manager'
): Promise<{
  refunded: boolean;
  alreadyRefunded: boolean;
  refundId?: string;
}> {
  const order = /^[a-f\d]{24}$/i.test(orderId)
    ? await Order.findById(orderId)
    : await Order.findOne({ orderId });

  if (!order) {
    throw new Error('Order not found for refund.');
  }

  const txn = await Transaction.findOne({ orderId: order.orderId });

  if (order.paymentStatus === 'refunded' || txn?.status === 'refunded') {
    return {
      refunded: true,
      alreadyRefunded: true,
      refundId: order.refundId || txn?.stripePaymentIntentId,
    };
  }

  if (order.stockDeducted !== false && !order.stockRestored) {
    await restoreOrderStock(order.items || []);
    order.stockRestored = true;
  }

  if (order.paymentMethod !== 'stripe' || order.paymentStatus !== 'paid') {
    if (txn && txn.status === 'pending') {
      txn.status = 'cancelled';
      await txn.save();
    }
    await order.save();
    return { refunded: false, alreadyRefunded: false };
  }

  if (!stripe) {
    throw new Error('Stripe is not configured on the server.');
  }

  let paymentIntentId = txn?.stripePaymentIntentId;
  if (!paymentIntentId && order.stripeSessionId) {
    const session = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
    paymentIntentId =
      typeof session.payment_intent === 'string' ? session.payment_intent : undefined;
  }

  if (!paymentIntentId) {
    throw new Error('Missing Stripe payment intent for refund.');
  }

  const refund = await stripe.refunds.create({
    payment_intent: paymentIntentId,
    reason: 'requested_by_customer',
    metadata: { orderId: order.orderId, reason },
  });

  order.paymentStatus = 'refunded';
  order.refundId = refund.id;
  order.refundedAt = new Date();
  await order.save();

  if (txn) {
    txn.status = 'refunded';
    txn.stripePaymentIntentId = paymentIntentId;
    await txn.save();
  }

  return { refunded: true, alreadyRefunded: false, refundId: refund.id };
}