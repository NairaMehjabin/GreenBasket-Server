import mongoose, { Schema, Document, Types } from 'mongoose';
import {
  GROCERY_CATEGORY_KEYS,
  type GroceryCategoryKey,
  normalizeGroceryCategory,
} from '../lib/groceryCategories.ts';

export interface IProduct extends Document {
  name: string;
  slug: string;
  description: string;
  category: GroceryCategoryKey;
  storeId: Types.ObjectId;
  storeName: string;
  managerName?: string;
  unit: string;
  price: number;
  discountPrice?: number | null;
  stock: number;
  imageUrl: string;
  isFeatured: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const ProductSchema = new Schema<IProduct>(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { type: String, default: '' },
    category: {
      type: String,
      enum: GROCERY_CATEGORY_KEYS,
      required: true,
      default: 'packaged-foods',
      index: true,
    },
    storeId: { type: Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
    storeName: { type: String, required: true, trim: true },
    managerName: { type: String, trim: true, default: '' },
    unit: { type: String, required: true, default: '1 kg' },
    price: { type: Number, required: true, min: 0 },
    discountPrice: { type: Number, min: 0, default: null },
    stock: { type: Number, required: true, default: 0, min: 0, index: true },
    imageUrl: { type: String, required: true },
    isFeatured: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);

ProductSchema.pre('validate', function (next) {
  if (this.category) {
    this.category = normalizeGroceryCategory(this.category);
  }
  next();
});

export const Product =
  mongoose.models.Product || mongoose.model<IProduct>('Product', ProductSchema);