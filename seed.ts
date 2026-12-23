import crypto from 'node:crypto';
import mongoose from 'mongoose';
import 'dotenv/config';

const MONGODB_URI = process.env.MONGODB_URI;
const DB_NAME = process.env.MONGODB_DB_NAME || 'greenbasket';
const ADMIN_EMAIL = (process.env.SEED_ADMIN_EMAIL || 'admin@gmail.com').toLowerCase().trim();
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || 'Admin123';
const ADMIN_NAME = process.env.SEED_ADMIN_NAME || 'Admin';
const ADMIN_PHOTO =
  process.env.SEED_ADMIN_PHOTO ||
  'https://i.pinimg.com/736x/2c/47/d5/2c47d5dd5b532f83bb55c4cd6f5bd1ef.jpg';

function hashBetterAuthPassword(password: string) {
  const salt = crypto.randomBytes(16).toString('hex');
  const keyLen = 64;
  const derived = crypto.scryptSync(password, salt, keyLen, {
    N: 16384,
    r: 16,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return `${salt}:${derived.toString('hex')}`;
}

async function seedAdmin() {
  if (!MONGODB_URI) {
    throw new Error('Missing MONGODB_URI in environment.');
  }

  await mongoose.connect(MONGODB_URI, { dbName: DB_NAME });
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('Database handle is not available after connecting.');
  }

  const now = new Date();
  const usersCol = db.collection('users');
  const collectionNames = new Set((await db.listCollections().toArray()).map((c) => c.name));
  const hasBetterAuthUser = collectionNames.has('user');
  const hasBetterAuthAccount = collectionNames.has('account');

  const existingAppUser = await usersCol.findOne({ email: ADMIN_EMAIL });
  let authUserId: string | null = existingAppUser?.authUserId || null;

  if (hasBetterAuthUser) {
    const userCol = db.collection('user');
    let authUser = await userCol.findOne({ email: ADMIN_EMAIL });

    if (!authUser) {
      const newId = authUserId || new mongoose.Types.ObjectId().toString();
      const doc = {
        _id: newId,
        id: newId,
        name: ADMIN_NAME,
        email: ADMIN_EMAIL,
        emailVerified: true,
        image: existingAppUser?.photoUrl || ADMIN_PHOTO,
        role: 'admin',
        createdAt: now,
        updatedAt: now,
      };
      await userCol.insertOne(doc as never);
      authUser = doc;

      if (hasBetterAuthAccount) {
        const accountCol = db.collection('account');
        const existingCred = await accountCol.findOne({
          userId: newId,
          providerId: 'credential',
        });
        if (!existingCred) {
          const accountId = new mongoose.Types.ObjectId().toString();
          await accountCol.insertOne({
            _id: accountId,
            id: accountId,
            accountId: newId,
            providerId: 'credential',
            userId: newId,
            password: hashBetterAuthPassword(ADMIN_PASSWORD),
            createdAt: now,
            updatedAt: now,
          });
        }
      }
    } else {
      await userCol.updateOne(
        { _id: authUser._id },
        {
          $set: {
            role: 'admin',
            name: authUser.name || ADMIN_NAME,
            updatedAt: now,
          },
        }
      );
    }

    authUserId = String(authUser._id || authUser.id);
  }

  await usersCol.updateOne(
    { email: ADMIN_EMAIL },
    {
      $set: {
        name: existingAppUser?.name || ADMIN_NAME,
        email: ADMIN_EMAIL,
        role: 'admin',
        isActive: true,
        photoUrl: existingAppUser?.photoUrl || ADMIN_PHOTO,
        storeName: existingAppUser?.storeName ?? '',
        ...(authUserId ? { authUserId } : {}),
        updatedAt: now,
      },
      $setOnInsert: {
        createdAt: now,
      },
    },
    { upsert: true }
  );

  console.log(`Seeded admin account: ${ADMIN_EMAIL} (role: admin) in db "${DB_NAME}".`);
  await mongoose.disconnect();
}

seedAdmin().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});