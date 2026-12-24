import { Router } from 'express';
import {
  registerUser,
  loginUser,
  getCurrentSession,
  logoutUser,
  getUserProfileById,
  getManagerByStoreName,
  updateUserProfile,
} from '../controllers/authController';

const router = Router();

router.post('/register', registerUser);
router.post('/login', loginUser);
router.get('/me', getCurrentSession);
router.post('/logout', logoutUser);
router.get('/manager-by-store', getManagerByStoreName);
router.get('/user/:id', getUserProfileById);
router.put('/update-profile', updateUserProfile);

export default router;