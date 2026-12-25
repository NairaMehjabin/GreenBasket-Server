import 'dotenv/config';
import mongoose, { Types } from 'mongoose';
import { connectDB } from './config/db';
import { Product } from './models/Product';
import { normalizeGroceryCategory } from './lib/groceryCategories';

interface SeedProductInput {
  name: string;
  slug: string;
  description: string;
  category: string;
  storeName: string;
  managerName?: string;
  unit: string;
  price: number;
  discountPrice?: number | null;
  stock: number;
  imageUrl: string;
  isFeatured: boolean;
}

const DEFAULT_STORE_NAME = 'GreenBasket Rajshahi';

const NEW_PRODUCTS: SeedProductInput[] = [
  {
    name: 'Baby Pak Choi',
    slug: 'baby-pak-choi-greenbasket',
    description: 'Tender, crisp baby pak choi harvested for stir-fries, broths, and quick greens bowls.',
    category: 'vegetables',
    storeName: DEFAULT_STORE_NAME,
    managerName: 'Store Manager',
    unit: '500 g',
    price: 120,
    discountPrice: 95,
    stock: 42,
    imageUrl: 'https://i.pinimg.com/736x/c1/63/41/c16341a3499d04208a57b3cd79f6d1c2.jpg',
    isFeatured: true,
  },
  {
    name: 'Frozen Peeled Shrimp',
    slug: 'frozen-peeled-shrimp-greenbasket',
    description: 'Flash-frozen cleaned shrimp ready for curries, noodles, garlic butter pans, and rice.',
    category: 'frozen-foods',
    storeName: DEFAULT_STORE_NAME,
    managerName: 'Store Manager',
    unit: '500 g pack',
    price: 680,
    discountPrice: 610,
    stock: 25,
    imageUrl: 'https://i.pinimg.com/736x/af/77/bc/af77bc4f7b260c8057a76a69dd9d8e4d.jpg',
    isFeatured: true,
  },
  {
    name: 'Cold-Pressed Olive Oil',
    slug: 'cold-pressed-olive-oil-greenbasket',
    description: 'Smooth everyday olive oil suited for dressings, roasting vegetables, and pan searing.',
    category: 'oils-spices',
    storeName: DEFAULT_STORE_NAME,
    managerName: 'Store Manager',
    unit: '500 ml',
    price: 950,
    discountPrice: null,
    stock: 30,
    imageUrl: 'https://i.pinimg.com/1200x/cd/80/3e/cd803e113b7cea381646afaaf95f534a.jpg',
    isFeatured: false,
  },
  {
    name: 'Whole Grain Brown Rice',
    slug: 'whole-grain-brown-rice-greenbasket',
    description: 'Nutty unpolished brown rice for meal-prep bowls, pilafs, and hearty side dishes.',
    category: 'grains-staples',
    storeName: DEFAULT_STORE_NAME,
    managerName: 'Store Manager',
    unit: '1 kg',
    price: 210,
    discountPrice: 185,
    stock: 55,
    imageUrl: 'https://i.pinimg.com/1200x/3a/7a/3e/3a7a3ef2f05401d9f1b567c0f0abf206.jpg',
    isFeatured: true,
  },
  {
    name: 'Fresh Culinary Mushrooms',
    slug: 'fresh-culinary-mushrooms-greenbasket',
    description: 'Earthy, firm mushrooms ideal for sautes, creamy pastas, soups, and flatbread toppings.',
    category: 'vegetables',
    storeName: DEFAULT_STORE_NAME,
    managerName: 'Store Manager',
    unit: '250 g punnet',
    price: 190,
    discountPrice: 165,
    stock: 18,
    imageUrl: 'https://i.pinimg.com/736x/3b/e1/4e/3be14e3c85af1ed04aa0494b0e734cef.jpg',
    isFeatured: false,
  },
];

async function resolveStoreId(storeName: string): Promise<Types.ObjectId> {
  const overrideId = process.env.SEED_STORE_ID?.trim();
  if (overrideId && Types.ObjectId.isValid(overrideId)) {
    return new Types.ObjectId(overrideId);
  }

  const db = mongoose.connection.db;
  if (db) {
    const existingStore = await db.collection('stores').findOne({
      name: { $regex: new RegExp(`^${storeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
    });
    if (existingStore?._id) {
      return new Types.ObjectId(String(existingStore._id));
    }

    const existingProduct = await Product.findOne({ storeName }).select('storeId').lean();
    if (existingProduct?.storeId) {
      return new Types.ObjectId(String(existingProduct.storeId));
    }
  }

  return new Types.ObjectId();
}

async function seedProducts(): Promise<void> {
  try {
    await connectDB();

    const storeId = await resolveStoreId(DEFAULT_STORE_NAME);

    for (const item of NEW_PRODUCTS) {
      const normalizedCategory = normalizeGroceryCategory(item.category);

      await Product.findOneAndUpdate(
        { slug: item.slug },
        {
          $set: {
            name: item.name,
            slug: item.slug,
            description: item.description,
            category: normalizedCategory,
            storeId,
            storeName: item.storeName,
            managerName: item.managerName ?? '',
            unit: item.unit,
            price: item.price,
            discountPrice: item.discountPrice ?? null,
            stock: item.stock,
            imageUrl: item.imageUrl,
            isFeatured: item.isFeatured,
          },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    }

    console.log(`Seeded ${NEW_PRODUCTS.length} GreenBasket products successfully.`);
  } catch (err) {
    console.error('Product seed failed:', err);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

seedProducts();