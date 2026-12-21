import 'dotenv/config';
import mongoose from 'mongoose';
import { connectDB } from './config/db';
import { Product } from './models/Product';

const DEFAULT_STORE_ID = new mongoose.Types.ObjectId('65f000000000000000000001');
const DEFAULT_STORE_NAME = 'GreenBasket Flagship';

const SEED_PRODUCTS = [
  {
    name: 'Pink Lady Apples',
    slug: 'pink-lady-apples',
    description: 'Crisp, tart-sweet orchard apples with a blush-pink skin, great for snacking and baking.',
    category: 'Fruit',
    storeId: DEFAULT_STORE_ID,
    storeName: DEFAULT_STORE_NAME,
    unit: '1 kg',
    price: 380,
    discountPrice: 320,
    stock: 45,
    imageUrl: 'https://i.pinimg.com/736x/28/54/58/285458fbd04f13f20c7496a2112245c8.jpg',
    isFeatured: true,
  },
  {
    name: 'Cherries',
    slug: 'cherries',
    description: 'Juicy, dark-red seasonal cherries packed with natural sweetness.',
    category: 'Fruit',
    storeId: DEFAULT_STORE_ID,
    storeName: DEFAULT_STORE_NAME,
    unit: '500 g',
    price: 650,
    discountPrice: null,
    stock: 20,
    imageUrl: 'https://i.pinimg.com/736x/39/91/68/39916865afaccb7c19877fd0be5823ae.jpg',
    isFeatured: true,
  },
  {
    name: 'Strawberry Swirl Heart Loaf',
    slug: 'strawberry-swirl-heart-loaf',
    description: 'Tender bakery loaf ribboned with sweet strawberry jam in a heart-shaped crumb.',
    category: 'Bread',
    storeId: DEFAULT_STORE_ID,
    storeName: DEFAULT_STORE_NAME,
    unit: '1 loaf',
    price: 290,
    discountPrice: 245,
    stock: 18,
    imageUrl: 'https://i.pinimg.com/736x/97/1a/eb/971aebebaa108aa12ab9bc6e2e4400c2.jpg',
    isFeatured: true,
  },
  {
    name: 'Soft Milk Bread',
    slug: 'soft-milk-bread',
    description: 'Pillowy, lightly enriched everyday milk bread for toast and sandwiches.',
    category: 'Bread',
    storeId: DEFAULT_STORE_ID,
    storeName: DEFAULT_STORE_NAME,
    unit: '1 loaf',
    price: 180,
    discountPrice: null,
    stock: 32,
    imageUrl: 'https://i.pinimg.com/736x/36/e9/4e/36e94eaa32725c7e31ca201f23c299cd.jpg',
    isFeatured: false,
  },
  {
    name: 'Strawberry Juice',
    slug: 'strawberry-juice',
    description: 'Chilled berry drink blended for a bright, refreshing pour.',
    category: 'Drink',
    storeId: DEFAULT_STORE_ID,
    storeName: DEFAULT_STORE_NAME,
    unit: '500 ml',
    price: 160,
    discountPrice: 135,
    stock: 5,
    imageUrl: 'https://i.pinimg.com/1200x/32/95/97/329597b681e13a6b7d499acb0c9f1653.jpg',
    isFeatured: true,
  },
  {
    name: 'Milk',
    slug: 'milk',
    description: 'Fresh pasteurized dairy milk for morning coffee, cereal, and cooking.',
    category: 'Drink',
    storeId: DEFAULT_STORE_ID,
    storeName: DEFAULT_STORE_NAME,
    unit: '1 L',
    price: 110,
    discountPrice: null,
    stock: 60,
    imageUrl: 'https://i.pinimg.com/736x/ee/d1/21/eed121a6e976465d77f93a0b4115e866.jpg',
    isFeatured: false,
  },
];

async function seed(): Promise<void> {
  try {
    await connectDB();

    for (const item of SEED_PRODUCTS) {
      await Product.updateOne(
        { slug: item.slug },
        { $set: item },
        { upsert: true }
      );
    }

    console.log(`Seeded ${SEED_PRODUCTS.length} GreenBasket products.`);
  } catch (err) {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

seed();