import mongoose, { Document, Schema } from "mongoose";

export type UserRole = "customer" | "manager" | "admin";

export interface IUser extends Document {
  authUserId?: string;
  name: string;
  email: string;
  photoUrl?: string;
  role: UserRole;
  storeName?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    authUserId: { type: String, index: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    photoUrl: { type: String, default: "" },
    role: {
      type: String,
      enum: ["customer", "manager", "admin"],
      default: "customer",
    },
    storeName: { type: String, trim: true, default: "" },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const User = mongoose.models.User || mongoose.model<IUser>("User", UserSchema);