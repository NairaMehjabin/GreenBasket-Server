import { betterAuth, type BetterAuthOptions } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { MongoClient } from "mongodb";
import mongoose from "mongoose";

const DEFAULT_DB_NAME = "greenbasket";
const DEFAULT_CLIENT_URL = "http://localhost:3000";
const DEFAULT_AUTH_URL = "http://localhost:5000";

let cachedAuth: ReturnType<typeof betterAuth> | null = null;
let clientPromise: Promise<MongoClient> | null = null;
let warnedPartialGoogleConfig = false;

function getMongoClient(): Promise<MongoClient> {
  if (clientPromise) return clientPromise;

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is missing in environment variables");
  }

  const client = new MongoClient(uri);
  clientPromise = client.connect().catch((err) => {
    clientPromise = null;
    throw err;
  });

  return clientPromise;
}

function getGoogleSocialProvider() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();

  if (clientId && clientSecret) {
    return {
      google: { clientId, clientSecret },
    };
  }

  if ((clientId || clientSecret) && !warnedPartialGoogleConfig) {
    warnedPartialGoogleConfig = true;
    console.warn(
      "[auth] Incomplete Google OAuth config: set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET."
    );
  }

  return undefined;
}

function parseTrustedOrigins(): string[] {
  const origins = (process.env.CLIENT_URL || DEFAULT_CLIENT_URL)
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  const authUrl = (process.env.BETTER_AUTH_URL || DEFAULT_AUTH_URL).trim();
  if (authUrl && !origins.includes(authUrl)) {
    origins.push(authUrl);
  }

  return origins;
}

export async function getAuth() {
  if (cachedAuth) return cachedAuth;

  const mongoDb = mongoose.connection.db;
  if (!mongoDb) {
    throw new Error("MongoDB connection is not initialized yet.");
  }

  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret || secret === "replace-with-a-long-random-hex-secret-at-least-32-chars") {
    throw new Error("BETTER_AUTH_SECRET must be set to a strong random secret.");
  }

  const client = await getMongoClient();
  const db = client.db(mongoDb.databaseName || DEFAULT_DB_NAME);
  const socialProviders = getGoogleSocialProvider();

  const authOptions: BetterAuthOptions = {
    baseURL: (process.env.BETTER_AUTH_URL || DEFAULT_AUTH_URL).replace(/\/+$/, ""),
    basePath: "/api/auth",
    secret,
    database: mongodbAdapter(db as never, {
      client: client as never,
      transaction: false,
    }),
    trustedOrigins: parseTrustedOrigins(),
    emailAndPassword: {
      enabled: true,
    },
    ...(socialProviders ? { socialProviders } : {}),
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "customer",
          input: true,
        },
        storeName: {
          type: "string",
          required: false,
          defaultValue: "",
          input: true,
        },
      },
    },
  };

  cachedAuth = betterAuth(authOptions);
  return cachedAuth;
}