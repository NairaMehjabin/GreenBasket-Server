import { Request, Response } from "express";
import { fromNodeHeaders } from "better-auth/node";
import mongoose from "mongoose";
import { getAuth } from "../config/auth";
import { User, UserRole } from "../models/User";

function normalizeRole(input?: string): UserRole {
  const val = (input || "").toLowerCase();
  if (val === "admin") return "admin";
  if (val === "manager" || val === "store_manager" || val === "vendor") {
    return "manager";
  }
  return "customer";
}

async function getAuthApi() {
  const authInstance = await getAuth();
  if (!authInstance?.api) {
    throw new Error("Better Auth API failed to initialize.");
  }
  return authInstance.api;
}

async function isAccountBlocked(email: string): Promise<boolean> {
  const normalized = email.toLowerCase().trim();
  const profile = await User.findOne({ email: normalized }).lean();
  if (profile && profile.isActive === false) return true;

  const db = mongoose.connection.db;
  if (db) {
    const authDoc = await db.collection("user").findOne({ email: normalized });
    if (authDoc?.banned === true) return true;
  }
  return false;
}

export async function registerUser(req: Request, res: Response) {
  try {
    const { name, email, password, role, storeName, photoUrl } = req.body || {};
    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "Name, email, and password are required.",
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const resolvedRole = normalizeRole(role);
    const api = await getAuthApi();

    const signUpRes = await api.signUpEmail({
      body: {
        name: String(name).trim(),
        email: normalizedEmail,
        password: String(password),
        ...(photoUrl ? { image: String(photoUrl).trim() } : {}),
        role: resolvedRole,
        storeName: resolvedRole === "manager" ? String(storeName || "").trim() : "",
      },
      headers: fromNodeHeaders(req.headers),
      asResponse: true,
    });

    const setCookie = signUpRes.headers.get("set-cookie");
    if (setCookie) {
      res.setHeader("Set-Cookie", setCookie);
    }

    const signUpPayload = await signUpRes.json().catch(() => null);
    if (!signUpRes.ok) {
      console.error("BETTER_AUTH_SIGNUP_FAILED:", signUpRes.status, signUpPayload);
      return res.status(signUpRes.status || 400).json({
        success: false,
        message: signUpPayload?.message || "Failed to create user",
      });
    }

    const authUserId = signUpPayload?.user?.id || "";

    const profile = await User.findOneAndUpdate(
      { email: normalizedEmail },
      {
        $setOnInsert: {
          authUserId,
          name: String(name).trim(),
          email: normalizedEmail,
          photoUrl: photoUrl ? String(photoUrl).trim() : "",
          role: resolvedRole,
          storeName:
            resolvedRole === "manager" ? String(storeName || "").trim() : "",
          isActive: true,
        },
      },
      { upsert: true, new: true }
    );

    return res.status(201).json({
      success: true,
      message: "Registered successfully.",
      user: profile,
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

    const profile = await User.findOne({ email: normalizedEmail });

    return res.status(200).json({
      success: true,
      user: {
        id: profile?._id || payload?.user?.id,
        name: profile?.name || payload?.user?.name,
        email: profile?.email || payload?.user?.email,
        photoUrl: profile?.photoUrl || payload?.user?.image || "",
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

    const profile = await User.findOne({ email });

    return res.status(200).json({
      success: true,
      session: session.session,
      user: {
        id: profile?._id || session.user.id,
        name: profile?.name || session.user.name,
        email: session.user.email,
        photoUrl: profile?.photoUrl || session.user.image || "",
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
    const { id } = req.params;
    const query = mongoose.Types.ObjectId.isValid(id)
      ? { $or: [{ _id: id }, { authUserId: id }] }
      : { authUserId: id };

    const profile = await User.findOne(query).lean();
    if (!profile) {
      return res.status(404).json({ success: false, message: "User not found." });
    }

    return res.status(200).json({
      success: true,
      user: {
        id: String(profile._id),
        authUserId: profile.authUserId || "",
        name: profile.name,
        email: profile.email,
        photoUrl: profile.photoUrl || "",
        role: profile.role,
        storeName: profile.storeName || "",
        isActive: profile.isActive,
      },
    });
  } catch {
    return res.status(400).json({ success: false, message: "Invalid user identifier." });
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

    const { name, photoUrl, image } = req.body || {};
    const nextPhotoUrl =
      typeof photoUrl === "string"
        ? photoUrl.trim()
        : typeof image === "string"
          ? image.trim()
          : undefined;

    const updates: Record<string, unknown> = {};
    const authUpdates: Record<string, unknown> = { updatedAt: new Date() };

    if (typeof name === "string" && name.trim()) {
      updates.name = name.trim();
      authUpdates.name = name.trim();
    }
    if (nextPhotoUrl !== undefined) {
      updates.photoUrl = nextPhotoUrl;
      authUpdates.image = nextPhotoUrl;
    }

    const email = session.user.email.toLowerCase();
    const updated = await User.findOneAndUpdate(
      { email },
      { $set: updates },
      { new: true }
    ).lean();

    if (!updated) {
      return res.status(404).json({ success: false, message: "Profile not found." });
    }

    const db = mongoose.connection.db;
    if (db && Object.keys(authUpdates).length > 1) {
      await db.collection("user").updateOne({ email }, { $set: authUpdates });
    }

    return res.status(200).json({
      success: true,
      user: {
        id: String(updated._id),
        authUserId: updated.authUserId || session.user.id,
        name: updated.name,
        email: updated.email,
        photoUrl: updated.photoUrl || "",
        role: updated.role,
        storeName: updated.storeName || "",
        isActive: updated.isActive,
      },
    });
  } catch (err) {
    console.error("UPDATE_PROFILE_ERROR:", err);
    return res.status(500).json({ success: false, message: "Failed to update profile." });
  }
}