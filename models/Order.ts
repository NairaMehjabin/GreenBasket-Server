import mongoose, { Schema, Document, Model } from 'mongoose';

export type OrderStatus =
  | 'pending'
  | 'approved'
  | 'disapproved'
  | 'confirmed'
  | 'preparing'
  | 'ready_for_delivery'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

export type ApprovalStatus = 'pending' | 'approved' | 'disapproved';
export type PaymentMethod = 'cod' | 'stripe' | 'sslcommerz';
export type PaymentStatus = 'unpaid' | 'paid' | 'failed' | 'cancelled' | 'refunded';

export interface IOrderItem {
  productId?: string;
  name: string;
  storeName?: string;
  unit?: string;
  price: number;
  qty: number;
  image?: string;
}

export interface IOrder extends Document {
  orderId: string;
  userId: string;
  userEmail: string;
  userName: string;
  customerPhone: string;
  storeName?: string;
  items: IOrderItem[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  approvalStatus: ApprovalStatus;
  rejectionReason?: string;
  refundId?: string;
  refundedAt?: Date;
  transactionId?: string;
  stripeSessionId?: string;
  orderStatus: OrderStatus;
  riderName: string;
  riderProgress: number;
  address: string;
  destination: [number, number];
  origin: [number, number];
  stockDeducted?: boolean;
  stockRestored?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const OrderItemSchema = new Schema<IOrderItem>(
  {
    productId: { type: String },
    name: { type: String, required: true, trim: true },
    storeName: { type: String, trim: true },
    unit: { type: String, trim: true },
    price: { type: Number, required: true, min: 0 },
    qty: { type: Number, required: true, min: 1 },
    image: { type: String },
  },
  { _id: false }
);

const OrderSchema = new Schema<IOrder>(
  {
    orderId: { type: String, required: true, unique: true, index: true },
    userId: { type: String, required: true, index: true },
    userEmail: { type: String, required: true, lowercase: true, trim: true, index: true },
    userName: { type: String, required: true, trim: true },
    customerPhone: { type: String, required: true, trim: true, default: '' },
    storeName: { type: String, trim: true, default: 'GreenBasket Flagship' },
    items: {
      type: [OrderItemSchema],
      validate: [(v: IOrderItem[]) => v.length > 0, 'Order must contain at least one item'],
    },
    subtotal: { type: Number, required: true, min: 0 },
    deliveryFee: { type: Number, required: true, min: 0, default: 2.5 },
    total: { type: Number, required: true, min: 0 },
    paymentMethod: {
      type: String,
      enum: ['cod', 'stripe', 'sslcommerz'],
      default: 'cod',
    },
    paymentStatus: {
      type: String,
      enum: ['unpaid', 'paid', 'failed', 'cancelled', 'refunded'],
      default: 'unpaid',
    },
    approvalStatus: {
      type: String,
      enum: ['pending', 'approved', 'disapproved'],
      default: 'pending',
      index: true,
    },
    rejectionReason: { type: String, trim: true },
    refundId: { type: String },
    refundedAt: { type: Date },
    transactionId: { type: String },
    stripeSessionId: { type: String, index: true },
    orderStatus: {
      type: String,
      enum: [
        'pending',
        'approved',
        'disapproved',
        'confirmed',
        'preparing',
        'ready_for_delivery',
        'out_for_delivery',
        'delivered',
        'cancelled',
      ],
      default: 'pending',
    },
    riderName: { type: String, default: 'Sohel' },
    riderProgress: { type: Number, min: 0, max: 100, default: 5 },
    address: { type: String, required: true, trim: true },
    destination: {
      type: [Number],
      required: true,
      validate: [(v: number[]) => v.length === 2, 'Destination must be [lat, lng]'],
    },
    origin: {
      type: [Number],
      default: [24.3636, 88.6084],
    },
    stockDeducted: { type: Boolean, default: true },
    stockRestored: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export const Order: Model<IOrder> =
  mongoose.models.Order || mongoose.model<IOrder>('Order', OrderSchema);