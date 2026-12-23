import mongoose, { Schema, Document, Model } from 'mongoose';

export type TransactionMethod = 'stripe' | 'cod';
export type TransactionStatus = 'pending' | 'paid' | 'failed' | 'cancelled' | 'refunded';

export interface ITransaction extends Document {
  transactionId: string;
  orderId: string;
  orderObjectId?: mongoose.Types.ObjectId;
  userId: string;
  customerEmail: string;
  customerName: string;
  storeName: string;
  paymentMethod: TransactionMethod;
  amount: number;
  deliveryFee: number;
  currency: string;
  status: TransactionStatus;
  stripeSessionId?: string;
  stripePaymentIntentId?: string;
  paidAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const TransactionSchema = new Schema<ITransaction>(
  {
    transactionId: { type: String, required: true, unique: true, index: true },
    orderId: { type: String, required: true, index: true },
    orderObjectId: { type: Schema.Types.ObjectId, ref: 'Order' },
    userId: { type: String, required: true, index: true },
    customerEmail: { type: String, required: true, lowercase: true, trim: true, index: true },
    customerName: { type: String, required: true, trim: true },
    storeName: { type: String, trim: true, default: 'GreenBasket Flagship' },
    paymentMethod: { type: String, enum: ['stripe', 'cod'], required: true, index: true },
    amount: { type: Number, required: true, min: 0 },
    deliveryFee: { type: Number, required: true, min: 0, default: 0 },
    currency: { type: String, default: 'bdt', lowercase: true },
    status: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'cancelled', 'refunded'],
      default: 'pending',
      index: true,
    },
    stripeSessionId: { type: String, index: true },
    stripePaymentIntentId: { type: String },
    paidAt: { type: Date },
  },
  { timestamps: true }
);

export const Transaction: Model<ITransaction> =
  mongoose.models.Transaction || mongoose.model<ITransaction>('Transaction', TransactionSchema);