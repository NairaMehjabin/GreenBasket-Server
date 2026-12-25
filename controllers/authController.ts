import { Request, Response } from "express";
import { fromNodeHeaders } from "better-auth/node";
import mongoose, { Types } from "mongoose";
import { getAuth } from "../config/auth";
import { User, UserRole } from "../models/User";

interface LeanUserProfile {
  _id?: Types.ObjectId | string;
  authUserId?: string;
  name?: string;
  email?: string;
  photoUrl?: string;
  role?: UserRole | string;
  storeName?: string;
  isActive?: boolean;
}

interface WebResponseLike {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

interface AuthSignUpPayload {
  user?: { id?: string };
  message?: string;
}

function isWebResponseLike(value: unknown): value is WebResponseLike {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<WebResponseLike>;
  return (
    typeof candidate.headers?.get === "function" &&
    typeof candidate.json === "function" &&
    typeof candidate.ok === "boolean" &&
    typeof candidate.status === "number"
  );
}

function normalizeRole(input?: string): UserRole {
  const val = (input || "").toLowerCase();
  if (val === "admin") return "admin";
  if (val === "manager" || val === "store_manager" || val === "vendor") {
    return "manager";
  }
  return "customer";
}

function cleanPhotoValue(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const trimmed = input.trim();
  if (!trimmed || trimmed.includes("ui-avatars.com")) return "";
  return trimmed;
}

async function getAuthApi() {
  const authInstance = await getAuth();
  if (!authInstance?.api) {
    throw new Error("Better Auth API failed to initialize.");
  }
  return authInstance.api;
}

async function getBetterAuthUserPhoto(email: string, authUserId?: string): Promise<string> {
  const db = mongoose.connection.db;
  if (!db) return "";

  const normalizedEmail = email.toLowerCase().trim();
  const clauses: Record<string, unknown>[] = [{ email: normalizedEmail }];
  if (authUserId) {
    clauses.push({ id: authUserId });
    if (mongoose.Types.ObjectId.isValid(authUserId)) {
      clauses.push({ _id: new mongoose.Types.ObjectId(authUserId) });
    }
  }

  const authDoc = await db
    .collection("user")
    .findOne({ $or: clauses }, { projection: { image: 1, photoUrl: 1 } });

  const raw =
    (typeof authDoc?.image === "string" && authDoc.image.trim()) ||
    (typeof authDoc?.photoUrl === "string" && authDoc.photoUrl.trim()) ||
    "";

  return raw.includes("ui-avatars.com") ? "" : raw;
}

async function resolvePhotoUrl(
  profilePhoto?: string,
  email?: string,
  authUserId?: string,
  sessionImage?: string
): Promise<string> {
  const direct = cleanPhotoValue(profilePhoto);
  if (direct) return direct;

  const fromSession = cleanPhotoValue(sessionImage);
  if (fromSession) return fromSession;

  if (email) {
    return getBetterAuthUserPhoto(email, authUserId);
  }
  return "";
}

async function isAccountBlocked(email: string): Promise<boolean> {
  const normalized = email.toLowerCase().trim();
  const profile = (await User.findOne({ email: normalized }).lean()) as LeanUserProfile | null;
  if (profile && profile.isActive === false) return true;

  const db = mongoose.connection.db;
  if (db) {
    const authDoc = await db.collection("user").findOne({ email: normalized });
    if (authDoc?.banned === true) return true;
  }
  return false;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function registerUser(req: Request, res: Response) {
  try {
    const { name, email, password, role, storeName, photoUrl, image } = req.body || {};
    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "Name, email, and password are required.",
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const resolvedRole = normalizeRole(role);
    const resolvedPhoto = cleanPhotoValue(photoUrl ?? image) || "";
    const api = await getAuthApi();

    type SignUpInput = Parameters<typeof api.signUpEmail>[0];
    const signUpInput = {
      body: {
        name: String(name).trim(),
        email: normalizedEmail,
        password: String(password),
        ...(resolvedPhoto ? { image: resolvedPhoto } : {}),
        role: resolvedRole,
        storeName: resolvedRole === "manager" ? String(storeName || "").trim() : "",
      },
      headers: fromNodeHeaders(req.headers),
      asResponse: true,
    } as SignUpInput;

    const signUpResult: unknown = await api.signUpEmail(signUpInput);

    let signUpPayload: AuthSignUpPayload | null = null;
    if (isWebResponseLike(signUpResult)) {
      const setCookie = signUpResult.headers.get("set-cookie");
      if (setCookie) {
        res.setHeader("Set-Cookie", setCookie);
      }
      signUpPayload = (await signUpResult.json().catch(() => null)) as AuthSignUpPayload | null;
      if (!signUpResult.ok) {
        console.error("BETTER_AUTH_SIGNUP_FAILED:", signUpResult.status, signUpPayload);
        return res.status(signUpResult.status || 400).json({
          success: false,
          message: signUpPayload?.message || "Failed to create user",
        });
      }
    } else {
      signUpPayload = signUpResult as AuthSignUpPayload | null;
      if (!signUpPayload?.user) {
        console.error("BETTER_AUTH_SIGNUP_FAILED:", signUpPayload);
        return res.status(400).json({
          success: false,
          message: signUpPayload?.message || "Failed to create user",
        });
      }
    }

    const authUserId = signUpPayload?.user?.id || "";
    const trimmedName = String(name).trim();
    const trimmedStore = resolvedRole === "manager" ? String(storeName || "").trim() : "";

    const profile = await User.findOneAndUpdate(
      { email: normalizedEmail },
      {
        $setOnInsert: {
          email: normalizedEmail,
          role: resolvedRole,
          isActive: true,
        },
        $set: {
          ...(authUserId ? { authUserId } : {}),
          name: trimmedName,
          ...(resolvedPhoto ? { photoUrl: resolvedPhoto } : {}),
          ...(trimmedStore ? { storeName: trimmedStore } : {}),
        },
      },
      { upsert: true, new: true }
    );

    const db = mongoose.connection.db;
    if (db && resolvedPhoto) {
      await db
        .collection("user")
        .updateOne({ email: normalizedEmail }, { $set: { image: resolvedPhoto, updatedAt: new Date() } });
    }

    return res.status(201).json({
      success: true,
      message: "Registered successfully.",
      user: {
        ...profile.toObject(),
        photoUrl: profile.photoUrl || resolvedPhoto,
        image: profile.photoUrl || resolvedPhoto,
      },
    });
  } catch (err: unknown) {
    const anyErr = err as { status?: number; statusCode?: number; body?: { message?: string } };
    console.error("REGISTER_CATCH:", err);
    const message =
      anyErr?.body?.message ||
      (err instanceof Error ? err.message : "Registration failed.");
    return res.status(anyErr?.status || anyErr?.statusCode || 400).json({
      success: false,
      message,
    });
  }
}

export async function loginUser(req: Request, res: Response) {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "Email and password are required.",
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    if (await isAccountBlocked(normalizedEmail)) {
      return res.status(403).json({
        success: false,
        message: "Account is blocked or deactivated.",
      });
    }

    const api = await getAuthApi();

    const signInRes = await api.signInEmail({
      body: {
        email: normalizedEmail,
        password: String(password),
      },
      headers: fromNodeHeaders(req.headers),
      asResponse: true,
    });

    const setCookie = signInRes.headers.get("set-cookie");
    if (setCookie) {
      res.setHeader("Set-Cookie", setCookie);
    }

    const payload = await signInRes.json().catch(() => null);
    if (!signInRes.ok) {
      return res.status(signInRes.status).json({
        success: false,
        message: payload?.message || "Invalid credentials.",
      });
    }

    const profile = (await User.findOne({ email: normalizedEmail }).lean()) as LeanUserProfile | null;
    const photoUrl = await resolvePhotoUrl(
      profile?.photoUrl,
      normalizedEmail,
      profile?.authUserId || payload?.user?.id,
      payload?.user?.image ?? undefined
    );

    return res.status(200).json({
      success: true,
      user: {
        id: profile?._id || payload?.user?.id,
        name: profile?.name || payload?.user?.name,
        email: profile?.email || payload?.user?.email,
        photoUrl,
        image: photoUrl,
        role: profile?.role || "customer",
        storeName: profile?.storeName || "",
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Login failed.";
    return res.status(401).json({ success: false, message });
  }
}

export async function getCurrentSession(req: Request, res: Response) {
  try {
    const api = await getAuthApi();
    const session = await api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (!session?.user) {
      return res.status(401).json({ success: false, user: null });
    }

    const email = session.user.email.toLowerCase();
    if (await isAccountBlocked(email)) {
      return res.status(403).json({ success: false, user: null, message: "Account is blocked." });
    }

    const profile = (await User.findOne({ email }).lean()) as LeanUserProfile | null;
    const photoUrl = await resolvePhotoUrl(
      profile?.photoUrl,
      email,
      profile?.authUserId || session.user.id,
      session.user.image ?? undefined
    );

    return res.status(200).json({
      success: true,
      session: session.session,
      user: {
        id: profile?._id || session.user.id,
        name: profile?.name || session.user.name,
        email: session.user.email,
        photoUrl,
        image: photoUrl,
        role: profile?.role || "customer",
        storeName: profile?.storeName || "",
        isActive: profile?.isActive ?? true,
      },
    });
  } catch {
    return res.status(401).json({ success: false, user: null });
  }
}

export async function logoutUser(req: Request, res: Response) {
  try {
    const api = await getAuthApi();
    const signOutRes = await api.signOut({
      headers: fromNodeHeaders(req.headers),
      asResponse: true,
    });
    const setCookie = signOutRes.headers.get("set-cookie");
    if (setCookie) res.setHeader("Set-Cookie", setCookie);
    return res.status(200).json({ success: true, message: "Signed out." });
  } catch {
    return res.status(200).json({ success: true, message: "Signed out." });
  }
}

export async function getUserProfileById(req: Request, res: Response) {
  try {
    const rawId = decodeURIComponent(String(req.params.id || "")).trim();
    if (!rawId) {
      return res.status(400).json({ success: false, message: "Invalid user identifier." });
    }

    const idFilter = mongoose.Types.ObjectId.isValid(rawId)
      ? { $or: [{ _id: rawId }, { authUserId: rawId }] }
      : { authUserId: rawId };

    let profile = (await User.findOne(idFilter).lean()) as LeanUserProfile | null;

    if (!profile) {
      const safeStore = escapeRegex(rawId);
      profile = (await User.findOne({
        storeName: { $regex: `^${safeStore}$`, $options: "i" },
      })
        .sort({ role: -1 })
        .lean()) as LeanUserProfile | null;
    }

    if (!profile) {
      return res.status(404).json({ success: false, message: "User not found." });
    }

    const photoUrl = await resolvePhotoUrl(
      profile.photoUrl,
      profile.email,
      profile.authUserId
    );

    return res.status(200).json({
      success: true,
      user: {
        id: String(profile._id),
        authUserId: profile.authUserId || "",
        name: profile.name,
        email: profile.email,
        photoUrl,
        image: photoUrl,
        role: profile.role,
        storeName: profile.storeName || "",
        isActive: profile.isActive,
      },
    });
  } catch {
    return res.status(400).json({ success: false, message: "Invalid user identifier." });
  }
}

export async function getManagerByStoreName(req: Request, res: Response) {
  try {
    const storeName = String(req.query.storeName || "").trim();
    if (!storeName) {
      return res.status(400).json({ success: false, message: "storeName is required." });
    }

    const safe = escapeRegex(storeName);
    const manager = (await User.findOne({
      storeName: { $regex: `^${safe}$`, $options: "i" },
    })
      .sort({ role: -1 })
      .lean()) as LeanUserProfile | null;

    if (!manager) {
      return res.status(404).json({ success: false, message: "Store profile not found." });
    }

    const photoUrl = await resolvePhotoUrl(
      manager.photoUrl,
      manager.email,
      manager.authUserId
    );

    return res.status(200).json({
      success: true,
      user: {
        id: String(manager._id),
        authUserId: manager.authUserId || "",
        name: manager.name,
        photoUrl,
        image: photoUrl,
        storeName: manager.storeName || storeName,
        role: manager.role,
      },
    });
  } catch {
    return res.status(500).json({ success: false, message: "Failed to lookup store profile." });
  }
}

export async function updateUserProfile(req: Request, res: Response) {
  try {
    const api = await getAuthApi();
    const session = await api.getSession({
      headers: fromNodeHeaders(req.headers),
    });

    if (!session?.user?.email) {
      return res.status(401).json({ success: false, message: "Unauthorized." });
    }

    const { name, storeName, photoUrl, image } = req.body || {};
    const nextPhotoUrl = cleanPhotoValue(photoUrl !== undefined ? photoUrl : image);

    const updates: Record<string, unknown> = {};
    const authUpdates: Record<string, unknown> = { updatedAt: new Date() };

    if (typeof name === "string" && name.trim()) {
      updates.name = name.trim();
      authUpdates.name = name.trim();
    }
    if (typeof storeName === "string") {
      updates.storeName = storeName.trim();
    }
    if (nextPhotoUrl !== undefined) {
      updates.photoUrl = nextPhotoUrl;
      authUpdates.image = nextPhotoUrl;
    }

    const email = session.user.email.toLowerCase();
    const updated = (await User.findOneAndUpdate(
      { email },
      {
        $setOnInsert: { email, role: "customer", isActive: true },
        $set: { ...updates, authUserId: session.user.id },
      },
      { upsert: true, new: true }
    ).lean()) as LeanUserProfile | null;

    const db = mongoose.connection.db;
    if (db && Object.keys(authUpdates).length > 1) {
      await db.collection("user").updateOne({ email }, { $set: authUpdates });
    }

    const resolvedPhoto = await resolvePhotoUrl(
      updated?.photoUrl,
      email,
      session.user.id,
      nextPhotoUrl
    );

    return res.status(200).json({
      success: true,
      user: {
        id: String(updated?._id || session.user.id),
        authUserId: updated?.authUserId || session.user.id,
        name: updated?.name || session.user.name,
        email,
        photoUrl: resolvedPhoto,
        image: resolvedPhoto,
        role: updated?.role || "customer",
        storeName: updated?.storeName || "",
        isActive: updated?.isActive ?? true,
      },
    });
  } catch (err) {
    console.error("UPDATE_PROFILE_ERROR:", err);
    return res.status(500).json({ success: false, message: "Failed to update profile." });
  }
}