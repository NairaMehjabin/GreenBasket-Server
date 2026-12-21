import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { Product } from '../models/Product';

export async function getProducts(req: Request, res: Response): Promise<void> {
  try {
    const {
      category,
      storeId,
      featured,
      discounted,
      search,
      sort = 'newest',
      page = '1',
      limit = '12',
    } = req.query;

    const filter: Record<string, unknown> = {};
    if (category && typeof category === 'string' && category !== 'all') {
      filter.category = category;
    }
    if (storeId && typeof storeId === 'string' && mongoose.Types.ObjectId.isValid(storeId)) {
      filter.storeId = storeId;
    }
    if (featured === 'true') filter.isFeatured = true;
    if (discounted === 'true') filter.discountPrice = { $ne: null };
    if (search && typeof search === 'string' && search.trim()) {
      filter.name = { $regex: search.trim(), $options: 'i' };
    }

    const sortMap: Record<string, Record<string, 1 | -1>> = {
      newest: { createdAt: -1 },
      price_asc: { price: 1 },
      price_desc: { price: -1 },
    };

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(50, Math.max(1, Number(limit) || 12));
    const skip = (pageNum - 1) * limitNum;

    const [products, total] = await Promise.all([
      Product.find(filter)
        .sort(sortMap[String(sort)] || { createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Product.countDocuments(filter),
    ]);

    res.json({
      products,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
    });
  } catch (err) {
    console.error('getProducts error:', err);
    res.status(500).json({ message: 'Failed to fetch products' });
  }
}

export async function getProductById(req: Request, res: Response): Promise<void> {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ message: 'Invalid product ID' });
      return;
    }

    const product = await Product.findById(id).lean();
    if (!product) {
      res.status(404).json({ message: 'Product not found' });
      return;
    }

    res.json({ product });
  } catch (err) {
    console.error('getProductById error:', err);
    res.status(500).json({ message: 'Failed to fetch product' });
  }
}