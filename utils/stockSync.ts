// server/src/utils/stockSync.ts
import mongoose from 'mongoose';
import { Product } from '../models/Product';

export interface OrderStockItem {
  productId?: string;
  qty: number;
}

export async function decrementStockForOrder(items: OrderStockItem[]): Promise<{
  ok: boolean;
  failedProductId?: string;
  message?: string;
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
      // Roll back earlier decrements in this order so partial stock drops don't leak
      for (const prev of applied) {
        await Product.findByIdAndUpdate(prev.productId, { $inc: { stock: prev.qty } });
      }
      return {
        ok: false,
        failedProductId: pid,
        message: 'Insufficient stock for one or more items in your basket.',
      };
    }

    applied.push({ productId: pid, qty });
  }

  return { ok: true };
}

export async function restoreStockForOrder(items: OrderStockItem[]): Promise<void> {
  for (const item of items) {
    const pid = item.productId;
    const qty = Math.max(0, Math.floor(Number(item.qty) || 0));
    if (!pid || qty <= 0 || !mongoose.Types.ObjectId.isValid(pid)) continue;

    await Product.findByIdAndUpdate(pid, { $inc: { stock: qty } });
  }
}