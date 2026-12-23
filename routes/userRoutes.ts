import { Router } from 'express';
import {
  listUsers,
  updateUserActive,
  updateUserRole,
} from '../controllers/userController';

const router = Router();

router.get('/', listUsers);
router.patch('/:id/active', updateUserActive);
router.patch('/:id/role', updateUserRole);

export default router;