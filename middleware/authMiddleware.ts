import type { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { fromNodeHeaders } from 'better-auth/node';
import { getAuth } from '../config/auth';

export interface AuthedUser {
  id: string;
  name: string;
  email: string;
  role: 'customer' | 'manager' | 'admin';
  storeName?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthedUser;
    }
  }
}

function normalizeRole(raw: unknown): 'customer' | 'manager' | 'admin' {
  const r = String(raw || 'customer').toLowerCase().trim();
  if (r === 'admin') return 'admin';
  if (r === 'manager' || r === 'store_manager' || r === 'store manager') return 'manager';
  return 'customer';
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authInstance = await getAuth();
    const session = await authInstance.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (!session?.user?.email) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const email = String(session.user.email).toLowerCase().trim();
    const db = mongoose.connection.db;
    const rawUser = db
      ? await db.collection('user').findOne({ email })
      : null;

    if (rawUser && rawUser.banned === true) {
      res.status(403).json({ success: false, message: 'Account is suspended.' });
      return;
    }

    const userObj = (rawUser || session.user) as Record<string, unknown>;
    req.user = {
      id: String(userObj._id || userObj.id || session.user.id),
      name: String(userObj.name || session.user.name || 'User'),
      email,
      role: normalizeRole(userObj.role),
      storeName: typeof userObj.storeName === 'string' ? userObj.storeName : '',
    };

    next();
  } catch (err) {
    console.error('requireAuth error:', err);
    res.status(401).json({ success: false, message: 'Invalid or expired session.' });
  }
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ success: false, message: 'Admin access required.' });
    return;
  }
  next();
}