import { Request, Response } from 'express';
import mongoose, { Types } from 'mongoose';
import { fromNodeHeaders } from 'better-auth/node';
import { getAuth } from '../config/auth';
import { User, UserRole } from '../models/User';

interface LeanUserProfile {
  _id?: Types.ObjectId | string;
  authUserId?: string;
  name?: string;
  email?: string;
  photoUrl?: string;
  role?: UserRole | string;
  storeName?: string;
  isActive?: boolean;
  createdAt?: Date;
}

function getParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function normalizeRole(input?: unknown): UserRole {
  const val = String(input || 'customer').toLowerCase().trim();
  if (val === 'admin') return 'admin';
  if (val === 'manager' || val === 'store_manager' || val === 'vendor') {
    return 'manager';
  }
  return 'customer';
}

async function getAdminContext(req: Request, res: Response): Promise<{ email: string } | null> {
  const authInstance = await getAuth();
  const session = await authInstance.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });

  if (!session?.user?.email) {
    res.status(401).json({ success: false, message: 'Unauthorized.' });
    return null;
  }

  const email = session.user.email.toLowerCase().trim();
  const profile = (await User.findOne({ email }).lean()) as LeanUserProfile | null;
  const authRole = (session.user as unknown as { role?: string }).role;
  const effectiveRole = normalizeRole(profile?.role || authRole);

  if (effectiveRole !== 'admin') {
    res.status(403).json({ success: false, message: 'Admin access required.' });
    return null;
  }

  return { email };
}

export async function listUsers(req: Request, res: Response) {
  try {
    const adminCtx = await getAdminContext(req, res);
    if (!adminCtx) return;

    const db = mongoose.connection.db;
    const authDocs = db ? await db.collection('user').find({}).toArray() : [];
    const profileDocs = (await User.find({}).lean()) as LeanUserProfile[];

    const merged = new Map<
      string,
      {
        _id: string;
        authUserId?: string;
        name: string;
        email: string;
        photoUrl: string;
        role: UserRole;
        storeName: string;
        isActive: boolean;
        source: 'auth' | 'users';
        createdAt?: Date;
      }
    >();

    for (const doc of authDocs) {
      const email = String(doc.email || '').toLowerCase().trim();
      if (!email) continue;
      merged.set(email, {
        _id: String(doc._id),
        authUserId: String(doc._id),
        name: String(doc.name || 'Member'),
        email,
        photoUrl: String(doc.image || ''),
        role: normalizeRole(doc.role),
        storeName: String(doc.storeName || ''),
        isActive: doc.banned === true ? false : true,
        source: 'auth',
        createdAt: doc.createdAt ? new Date(doc.createdAt) : undefined,
      });
    }

    for (const doc of profileDocs) {
      const email = String(doc.email || '').toLowerCase().trim();
      if (!email) continue;
      const existing = merged.get(email);
      merged.set(email, {
        _id: String(doc._id),
        authUserId: doc.authUserId || existing?.authUserId,
        name: doc.name || existing?.name || 'Member',
        email,
        photoUrl: doc.photoUrl || existing?.photoUrl || '',
        role: normalizeRole(doc.role || existing?.role),
        storeName: doc.storeName ?? existing?.storeName ?? '',
        isActive: doc.isActive ?? existing?.isActive ?? true,
        source: 'users',
        createdAt: doc.createdAt || existing?.createdAt,
      });
    }

    const users = Array.from(merged.values()).sort((a, b) => {
      const ta = a.createdAt ? a.createdAt.getTime() : 0;
      const tb = b.createdAt ? b.createdAt.getTime() : 0;
      return tb - ta;
    });

    return res.status(200).json({ success: true, users });
  } catch (err) {
    console.error('LIST_USERS_ERROR:', err);
    return res.status(500).json({ success: false, message: 'Failed to load users.' });
  }
}

async function resolveTargetUser(id: string, fallbackEmail?: string) {
  let profile = mongoose.Types.ObjectId.isValid(id)
    ? await User.findOne({ $or: [{ _id: id }, { authUserId: id }] })
    : await User.findOne({ authUserId: id });

  const email = (profile?.email || fallbackEmail || '').toLowerCase().trim();

  const db = mongoose.connection.db;
  const authDoc = db
    ? await db.collection('user').findOne(
        mongoose.Types.ObjectId.isValid(id)
          ? { $or: [{ _id: new mongoose.Types.ObjectId(id) }, ...(email ? [{ email }] : [])] }
          : email
            ? { email }
            : { _id: id as unknown as mongoose.Types.ObjectId }
      )
    : null;

  const resolvedEmail = email || String(authDoc?.email || '').toLowerCase().trim();
  if (!profile && resolvedEmail) {
    profile = await User.findOneAndUpdate(
      { email: resolvedEmail },
      {
        $setOnInsert: {
          authUserId: authDoc ? String(authDoc._id) : id,
          name: String(authDoc?.name || 'Member'),
          email: resolvedEmail,
          photoUrl: String(authDoc?.image || ''),
          role: normalizeRole(authDoc?.role),
          storeName: String(authDoc?.storeName || ''),
          isActive: true,
        },
      },
      { upsert: true, new: true }
    );
  }

  return { profile, authDoc, resolvedEmail };
}

export async function updateUserActive(req: Request, res: Response) {
  try {
    const adminCtx = await getAdminContext(req, res);
    if (!adminCtx) return;

    const id = getParam(req.params.id);
    const { isActive, email } = req.body || {};
    if (typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'isActive must be boolean.' });
    }

    const { profile, authDoc, resolvedEmail } = await resolveTargetUser(id, email);
    if (!profile && !resolvedEmail) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const targetRole = normalizeRole(profile?.role || authDoc?.role);
    if (!isActive && (targetRole === 'admin' || resolvedEmail === adminCtx.email)) {
      return res.status(403).json({
        success: false,
        message: 'Admin accounts cannot be blocked.',
      });
    }

    if (profile) {
      profile.isActive = isActive;
      await profile.save();
    }

    const db = mongoose.connection.db;
    if (db && resolvedEmail) {
      await db.collection('user').updateOne(
        { email: resolvedEmail },
        { $set: { banned: !isActive, updatedAt: new Date() } }
      );
    }

    return res.status(200).json({
      success: true,
      user: {
        _id: profile ? String(profile._id) : id,
        email: resolvedEmail,
        isActive,
      },
    });
  } catch (err) {
    console.error('UPDATE_USER_ACTIVE_ERROR:', err);
    return res.status(500).json({ success: false, message: 'Failed to update status.' });
  }
}

export async function updateUserRole(req: Request, res: Response) {
  try {
    const adminCtx = await getAdminContext(req, res);
    if (!adminCtx) return;

    const id = getParam(req.params.id);
    const { role, storeName, email } = req.body || {};
    const nextRole = normalizeRole(role);

    const { profile, authDoc, resolvedEmail } = await resolveTargetUser(id, email);
    if (!profile && !resolvedEmail) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const currentRole = normalizeRole(profile?.role || authDoc?.role);
    if (currentRole === 'admin' && nextRole !== 'admin') {
      if (resolvedEmail === adminCtx.email) {
        return res.status(403).json({
          success: false,
          message: 'You cannot demote your own admin account.',
        });
      }

      const adminCount = await User.countDocuments({ role: 'admin' });
      if (adminCount <= 1) {
        return res.status(403).json({
          success: false,
          message: 'At least one admin account must remain.',
        });
      }
    }

    const nextStoreName =
      nextRole === 'manager'
        ? typeof storeName === 'string'
          ? storeName.trim()
          : profile?.storeName || ''
        : '';

    if (profile) {
      profile.role = nextRole;
      profile.storeName = nextStoreName;
      await profile.save();
    }

    const db = mongoose.connection.db;
    if (db && resolvedEmail) {
      await db.collection('user').updateOne(
        { email: resolvedEmail },
        { $set: { role: nextRole, storeName: nextStoreName, updatedAt: new Date() } }
      );
    }

    return res.status(200).json({
      success: true,
      user: {
        _id: profile ? String(profile._id) : id,
        email: resolvedEmail,
        role: nextRole,
        storeName: nextStoreName,
      },
    });
  } catch (err) {
    console.error('UPDATE_USER_ROLE_ERROR:', err);
    return res.status(500).json({ success: false, message: 'Failed to update role.' });
  }
}