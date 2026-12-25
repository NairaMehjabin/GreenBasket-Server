import { Request, Response } from 'express';
import mongoose, { Types } from 'mongoose';
import { fromNodeHeaders } from 'better-auth/node';
import { Product } from '../models/Product';
import { User } from '../models/User';
import { normalizeGroceryCategory } from '../lib/groceryCategories';
import { getAuth } from '../config/auth';

interface SessionUser {
  id: string;
  email: string;
  name?: string;
  role?: string;
  storeName?: string;
}

interface LeanUserProfile {
  _id?: Types.ObjectId | string;
  storeName?: string;
}

function getParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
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
      managerId,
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

    const andClauses: Record<string, unknown>[] = [];

    if (category && typeof category === 'string' && category.trim() && category !== 'all') {
      andClauses.push({ category: normalizeGroceryCategory(category) });
    }

    if (storeId && typeof storeId === 'string' && mongoose.Types.ObjectId.isValid(storeId)) {
      andClauses.push({ storeId });
    }

    if (managerId && typeof managerId === 'string' && managerId.trim()) {
      const mid = managerId.trim();
      andClauses.push({
        $or: [{ managerId: mid }, { ownerId: mid }, { storeId: mid }],
      });
    }

    // Exact case-insensitive storeName match (prevents partial/substring leaks)
    const storeQuery =
      (typeof storeName === 'string' && storeName.trim()) ||
      (typeof manager === 'string' && manager.trim()) ||
      '';
    if (storeQuery && storeQuery.toLowerCase() !== 'all') {
      const safeStore = escapeRegex(storeQuery.trim());
      andClauses.push({
        storeName: { $regex: `^${safeStore}$`, $options: 'i' },
      });
    }

    if (featured === 'true') andClauses.push({ isFeatured: true });
    if (discounted === 'true') {
      andClauses.push({ discountPrice: { $ne: null, $gt: 0 } });
    }
    if (inStock === 'true') {
      andClauses.push({ stock: { $gt: 0 } });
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
      andClauses.push({
        $expr: priceConds.length === 1 ? priceConds[0] : { $and: priceConds },
      });
    }

    if (search && typeof search === 'string' && search.trim()) {
      const safeSearch = escapeRegex(search.trim());
      andClauses.push({
        $or: [
          { name: { $regex: safeSearch, $options: 'i' } },
          { description: { $regex: safeSearch, $options: 'i' } },
          { storeName: { $regex: safeSearch, $options: 'i' } },
        ],
      });
    }

    const filter: Record<string, unknown> =
      andClauses.length === 0
        ? {}
        : andClauses.length === 1
          ? andClauses[0]
          : { $and: andClauses };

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
    const id = getParam(req.params.id);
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

    const profile = (await User.findOne({ email: user.email }).lean()) as LeanUserProfile | null;
    const requestedStore = String(body.storeName || '').trim();
    const storeName = isAdmin(user)
      ? requestedStore || profile?.storeName || user.storeName || 'GreenBasket Flagship'
      : profile?.storeName || user.storeName || requestedStore || 'GreenBasket Flagship';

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
        : profile?._id || new mongoose.Types.ObjectId();

    const created = await Product.create({
      slug: slugify(name),
      name,
      description,
      category: normalizeGroceryCategory(String(body.category || 'packaged-foods')),
      unit,
      price,
      discountPrice,
      stock,
      imageUrl,
      images: [imageUrl],
      storeId,
      storeName,
      managerId: profile?._id ? String(profile._id) : user.id,
      ownerId: user.id,
      isFeatured,
    });

    res.status(201).json({ success: true, product: created });
  } catch (err) {
    console.error('createProduct error:', err);
    res.status(500).json({ success: false, message: 'Failed to create product.' });
  }
}

export async function updateProduct(req: Request, res: Response): Promise<void> {
  try {
    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }
    const id = getParam(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: 'Invalid product ID.' });
      return;
    }

    const updated = await Product.findByIdAndUpdate(id, req.body || {}, { new: true }).lean();
    if (!updated) {
      res.status(404).json({ success: false, message: 'Product not found.' });
      return;
    }
    res.json({ success: true, product: updated });
  } catch (err) {
    console.error('updateProduct error:', err);
    res.status(500).json({ success: false, message: 'Failed to update product.' });
  }
}

export async function deleteProduct(req: Request, res: Response): Promise<void> {
  try {
    const user = await getSessionUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }
    const id = getParam(req.params.id);
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: 'Invalid product ID.' });
      return;
    }

    const deleted = await Product.findByIdAndDelete(id).lean();
    if (!deleted) {
      res.status(404).json({ success: false, message: 'Product not found.' });
      return;
    }
    res.json({ success: true, message: 'Product deleted.' });
  } catch (err) {
    console.error('deleteProduct error:', err);
    res.status(500).json({ success: false, message: 'Failed to delete product.' });
  }
}