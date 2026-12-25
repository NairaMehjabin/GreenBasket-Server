import { Request, Response } from 'express';
import mongoose, { Types } from 'mongoose';
import { Product } from '../models/Product';

// Lightweight in-memory/session-keyed cart store until you add a Cart Mongoose model.
// Keyed by userId/email/cookie fallback; swap for MongoDB Cart collection for multi-instance deploys.
interface CartItemEntry {
  productId: string;
  name: string;
  storeName?: string;
  unit?: string;
  price: number;
  image: string;
  qty: number;
}

interface LeanProduct {
  _id: Types.ObjectId | string;
  name: string;
  storeName?: string;
  unit?: string;
  price: number;
  discountPrice?: number | null;
  stock: number;
  imageUrl?: string;
}

const carts = new Map<string, CartItemEntry[]>();

function getCartKey(req: Request): string {
  const headerUser = req.header('x-user-id') || req.header('x-user-email');
  const bodyUser = req.body as { userEmail?: string; userId?: string } | undefined;
  return (
    headerUser ||
    bodyUser?.userId ||
    bodyUser?.userEmail ||
    req.ip ||
    'guest'
  );
}

export async function getCart(req: Request, res: Response): Promise<void> {
  const key = getCartKey(req);
  const items = carts.get(key) || [];
  res.json({ success: true, items });
}

export async function addCartItem(req: Request, res: Response): Promise<void> {
  try {
    const { productId, quantity = 1, qty, item } = req.body as {
      productId?: string;
      quantity?: number;
      qty?: number;
      item?: Partial<CartItemEntry>;
    };

    const addQty = Math.max(1, Number(quantity ?? qty ?? 1) || 1);
    const pid = productId || item?.productId;

    if (!pid || !mongoose.Types.ObjectId.isValid(pid)) {
      res.status(400).json({ success: false, message: 'Valid productId is required' });
      return;
    }

    const product = (await Product.findById(pid).lean()) as LeanProduct | null;
    if (!product) {
      res.status(404).json({ success: false, message: 'Product not found' });
      return;
    }

    if (product.stock <= 0) {
      res.status(409).json({ success: false, message: 'Product is out of stock' });
      return;
    }

    const effectivePrice =
      typeof product.discountPrice === 'number' &&
      product.discountPrice > 0 &&
      product.discountPrice < product.price
        ? product.discountPrice
        : product.price;

    const key = getCartKey(req);
    const current = [...(carts.get(key) || [])];
    const idx = current.findIndex((entry) => entry.productId === String(product._id));

    if (idx > -1) {
      current[idx] = {
        ...current[idx],
        qty: Math.min(product.stock, current[idx].qty + addQty),
      };
    } else {
      current.push({
        productId: String(product._id),
        name: product.name,
        storeName: product.storeName,
        unit: product.unit,
        price: effectivePrice,
        image: product.imageUrl || '/assets/spinach.png',
        qty: Math.min(product.stock, addQty),
      });
    }

    carts.set(key, current);
    res.status(201).json({ success: true, items: current });
  } catch (err) {
    console.error('addCartItem error:', err);
    res.status(500).json({ success: false, message: 'Failed to add item to cart' });
  }
}

export async function clearCart(req: Request, res: Response): Promise<void> {
  const key = getCartKey(req);
  carts.delete(key);
  res.json({ success: true, items: [] });
}