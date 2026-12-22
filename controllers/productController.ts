import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { Product } from '../models/Product';
import { normalizeGroceryCategory } from '../lib/groceryCategories';

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function getProducts(req: Request, res: Response): Promise<void> {
  try {
    const {
      category,
      storeId,
      storeName,
      manager,
      featured,
      discounted,
      inStock,
      minPrice,
      maxPrice,
      search,
      sort = 'newest',
      page = '1',
      limit = '12',
    } = req.query;

    const filter: Record<string, unknown> = {};

    if (category && typeof category === 'string' && category.trim() && category !== 'all') {
      filter.category = normalizeGroceryCategory(category);
    }

    if (storeId && typeof storeId === 'string' && mongoose.Types.ObjectId.isValid(storeId)) {
      filter.storeId = storeId;
    }

    const managerQuery =
      (typeof manager === 'string' && manager.trim()) ||
      (typeof storeName === 'string' && storeName.trim()) ||
      '';
    if (managerQuery && managerQuery.toLowerCase() !== 'all') {
      const safeManager = escapeRegex(managerQuery);
      filter.$or = [
        { managerName: { $regex: safeManager, $options: 'i' } },
        { storeName: { $regex: safeManager, $options: 'i' } },
      ];
    }

    if (featured === 'true') filter.isFeatured = true;
    if (discounted === 'true') {
      filter.discountPrice = { $ne: null, $gt: 0 };
    }
    if (inStock === 'true') {
      filter.stock = { $gt: 0 };
    }

    const min = minPrice !== undefined && minPrice !== '' ? Number(minPrice) : null;
    const max = maxPrice !== undefined && maxPrice !== '' ? Number(maxPrice) : null;
    if ((min !== null && Number.isFinite(min)) || (max !== null && Number.isFinite(max))) {
      const effectivePriceExpr = {
        $cond: [
          {
            $and: [
              { $ne: ['$discountPrice', null] },
              { $gt: ['$discountPrice', 0] },
              { $lt: ['$discountPrice', '$price'] },
            ],
          },
          '$discountPrice',
          '$price',
        ],
      };

      const priceConds: Record<string, unknown>[] = [];
      if (min !== null && Number.isFinite(min)) {
        priceConds.push({ $gte: [effectivePriceExpr, min] });
      }
      if (max !== null && Number.isFinite(max)) {
        priceConds.push({ $lte: [effectivePriceExpr, max] });
      }
      filter.$expr = priceConds.length === 1 ? priceConds[0] : { $and: priceConds };
    }

    if (search && typeof search === 'string' && search.trim()) {
      const safeSearch = escapeRegex(search.trim());
      const searchConds: Record<string, unknown>[] = [
        { name: { $regex: safeSearch, $options: 'i' } },
        { description: { $regex: safeSearch, $options: 'i' } },
        { storeName: { $regex: safeSearch, $options: 'i' } },
        { managerName: { $regex: safeSearch, $options: 'i' } },
      ];
      if (Array.isArray(filter.$or)) {
        filter.$and = [{ $or: filter.$or as Record<string, unknown>[] }, { $or: searchConds }];
        delete filter.$or;
      } else {
        filter.$or = searchConds;
      }
    }

    const sortMap: Record<string, Record<string, 1 | -1>> = {
      newest: { createdAt: -1 },
      oldest: { createdAt: 1 },
      price_asc: { price: 1 },
      price_desc: { price: -1 },
      name_asc: { name: 1 },
      name_desc: { name: -1 },
    };

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(200, Math.max(1, Number(limit) || 12));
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