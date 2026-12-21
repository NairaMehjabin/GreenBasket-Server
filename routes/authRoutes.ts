import { Router } from "express";
import {
  registerUser,
  loginUser,
  getCurrentSession,
  logoutUser,
} from "../controllers/authController";

const router = Router();

router.post("/register", registerUser);
router.post("/login", loginUser);
router.get("/me", getCurrentSession);
router.post("/logout", logoutUser);

export default router;