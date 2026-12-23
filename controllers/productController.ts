import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { fromNodeHeaders } from 'better-auth/node';
import { Product } from '../models/Product';
import { normalizeGroceryCategory } from '../lib/groceryCategories';
import { getAuth } from '../config/auth';

interface SessionUser {
  id: string;
  email: string;
  name?: string;
  role?: string;
  storeName?: string;
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStoreName(raw: Record<string, unknown>): string {
  const candidates = [raw.storeName, raw.assignedStore, raw.assignedStoreName, raw.store];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

async function getSessionUser(req: Request): Promise<SessionUser | null> {
  try {
    const auth = await getAuth();
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session?.user) return null;
    const raw = session.user as unknown as Record<string, unknown>;
    return {
      id: String(raw.id || ''),
      email: String(raw.email || '').toLowerCase(),
      name: typeof raw.name === 'string' ? raw.name : 'Member',
      role: typeof raw.role === 'string' ? raw.role.toLowerCase() : 'customer',
      storeName: extractStoreName(raw) || undefined,
    };
  } catch (err) {
    console.error('getSessionUser error:', err);
    return null;
  }
}

function isAdmin(user: SessionUser): boolean {
  return user.role === 'admin';
}

function isManager(user: SessionUser): boolean {
  return user.role === 'manager' || user.role === 'store_manager';
}

function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${base || 'grocery'}-${suffix}`;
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

    // Store name is the ringleader; `manager` is only a fallback if `storeName` is omitted
    const storeQuery =
      (typeof storeName === 'string' && storeName.trim()) ||
      (typeof manager === 'string' && manager.trim()) ||
      '';
    if (storeQuery && storeQuery.toLowerCase() !== 'all') {
      const safeStore = escapeRegex(storeQuery);
      filter.storeName = { $regex: safeStore,$options: 'i' };
    }

    if (featured === 'true') filter.isFeatured = true;
    if (discounted === 'true') {
      filter.discountPrice = { $ne: null,$gt: 0 };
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
              { $gt: ['$discountPrice', 0] }, {$lt: ['$discountPrice', '$price'] },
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
      filter.$or = [
        { name: { $regex: safeSearch,$options: 'i' } },
        { description: { $regex: safeSearch,$options: 'i' } },
        { storeName: { $regex: safeSearch,$options: 'i' } },
      ];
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

// POST /api/products (Store Manager / Admin)
export async function createProduct(req: Request, res: Response): Promise<void> {
  try {
    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }
    if (!isAdmin(user) && !isManager(user)) {
      res.status(403).json({ success: false, message: 'Store manager or admin access required.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const name = String(body.name || '').trim();
    const description = String(body.description || '').trim();
    const unit = String(body.unit || '1 kg').trim() || '1 kg';
    const imageUrl = String(body.imageUrl || body.image || '').trim();
    const price = Number(body.price);
    const stock = Math.max(0, Math.floor(Number(body.stock ?? 0)));
    const rawDiscount = body.discountPrice;
    const discountPrice =
      rawDiscount === '' || rawDiscount === null || rawDiscount === undefined
        ? null
        : Math.max(0, Number(rawDiscount));
    const isFeatured = Boolean(body.isFeatured);

    const requestedStore = String(body.storeName || '').trim();
    const storeName = isAdmin(user)
      ? requestedStore || user.storeName || 'GreenBasket Flagship'
      : user.storeName || requestedStore || 'GreenBasket Flagship';

    if (!name || !imageUrl || !Number.isFinite(price) || price < 0) {
      res.status(400).json({
        success: false,
        message: 'Name, image URL, and valid price are required.',
      });
      return;
    }

    const storeId =
      typeof body.storeId === 'string' && mongoose.Types.ObjectId.isValid(body.storeId)
        ? new mongoose.Types.ObjectId(body.storeId)
        : new mongoose.Types.ObjectId();

    const product = await Product.create({
      name,
      slug: slugify(name),
      description,
      category: normalizeGroceryCategory(String(body.category || 'packaged-foods')),
      storeId,
      storeName,
      managerName: user.name || 'Store Manager',
      unit,
      price,
      discountPrice:
        discountPrice !== null && Number.isFinite(discountPrice) && discountPrice > 0
          ? discountPrice
          : null,
      stock,
      imageUrl,
      isFeatured,
    });

    res.status(201).json({ success: true, product });
  } catch (err) {
    console.error('createProduct error:', err);
    res.status(500).json({ success: false, message: 'Failed to create product.' });
  }
}

// PATCH /api/products/:id (Store Manager scoped to assigned store / Admin)
export async function updateProduct(req: Request, res: Response): Promise<void> {
  try {
    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }
    if (!isAdmin(user) && !isManager(user)) {
      res.status(403).json({ success: false, message: 'Store manager or admin access required.' });
      return;
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: 'Invalid product ID.' });
      return;
    }

    const existing = await Product.findById(id);
    if (!existing) {
      res.status(404).json({ success: false, message: 'Product not found.' });
      return;
    }

    if (
      !isAdmin(user) &&
      user.storeName &&
      existing.storeName.toLowerCase() !== user.storeName.toLowerCase()
    ) {
      res.status(403).json({ success: false, message: 'Cannot edit products outside your store.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.name === 'string' && body.name.trim()) existing.name = body.name.trim();
    if (typeof body.description === 'string') existing.description = body.description.trim();
    if (typeof body.unit === 'string' && body.unit.trim()) existing.unit = body.unit.trim();
    if (typeof body.category === 'string' && body.category.trim()) {
      existing.category = normalizeGroceryCategory(body.category);
    }
    if (typeof body.imageUrl === 'string' && body.imageUrl.trim()) {
      existing.imageUrl = body.imageUrl.trim();
    }
    if (body.price !== undefined && Number.isFinite(Number(body.price))) {
      existing.price = Math.max(0, Number(body.price));
    }
    if (body.stock !== undefined && Number.isFinite(Number(body.stock))) {
      existing.stock = Math.max(0, Math.floor(Number(body.stock)));
    }
    if (body.discountPrice !== undefined) {
      const d = Number(body.discountPrice);
      existing.discountPrice =
        body.discountPrice === '' || body.discountPrice === null || !Number.isFinite(d) || d <= 0
          ? null
          : d;
    }
    if (typeof body.isFeatured === 'boolean') {
      existing.isFeatured = body.isFeatured;
    }

    await existing.save();
    res.json({ success: true, product: existing });
  } catch (err) {
    console.error('updateProduct error:', err);
    res.status(500).json({ success: false, message: 'Failed to update product.' });
  }
}

// DELETE /api/products/:id (Store Manager scoped to assigned store / Admin)
export async function deleteProduct(req: Request, res: Response): Promise<void> {
  try {
    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }
    if (!isAdmin(user) && !isManager(user)) {
      res.status(403).json({ success: false, message: 'Store manager or admin access required.' });
      return;
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: 'Invalid product ID.' });
      return;
    }

    const existing = await Product.findById(id);
    if (!existing) {
      res.status(404).json({ success: false, message: 'Product not found.' });
      return;
    }

    if (
      !isAdmin(user) &&
      user.storeName &&
      existing.storeName.toLowerCase() !== user.storeName.toLowerCase()
    ) {
      res.status(403).json({ success: false, message: 'Cannot delete products outside your store.' });
      return;
    }

    await Product.deleteOne({ _id: existing._id });
    res.json({ success: true, deletedId: id });
  } catch (err) {
    console.error('deleteProduct error:', err);
    res.status(500).json({ success: false, message: 'Failed to delete product.' });
  }
}