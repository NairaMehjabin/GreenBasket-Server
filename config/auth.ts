import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { MongoClient } from "mongodb";
import mongoose from "mongoose";

type BetterAuthInstance = ReturnType<typeof betterAuth>;

let cachedAuth: BetterAuthInstance | null = null;
let authClient: MongoClient | null = null;

async function getAuthMongoClient(): Promise<MongoClient> {
  if (authClient) return authClient;

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is missing in environment variables");
  }

  const client = new MongoClient(uri);
  await client.connect();
  authClient = client;
  return client;
}

export async function getAuth(): Promise<BetterAuthInstance> {
  if (cachedAuth) return cachedAuth;

  if (!mongoose.connection.db) {
    throw new Error("MongoDB connection is not initialized yet.");
  }

  const client = await getAuthMongoClient();
  const dbName = mongoose.connection.db.databaseName || "greenbasket";
  const db = client.db(dbName);

  const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";
  const allowedOrigins = clientUrl
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  cachedAuth = betterAuth({
    baseURL: process.env.BETTER_AUTH_URL || "http://localhost:5000",
    secret: process.env.BETTER_AUTH_SECRET || "dev-secret-change-me-in-prod",
    database: mongodbAdapter(db as never, {
      client: client as never,
      transaction: false,
    }),
    trustedOrigins: allowedOrigins,
    emailAndPassword: {
      enabled: true,
    },
    socialProviders:
      process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: process.env.GOOGLE_CLIENT_ID,
              clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            },
          }
        : undefined,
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
  });

  return cachedAuth;
}