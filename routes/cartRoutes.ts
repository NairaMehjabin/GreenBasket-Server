import { Router } from 'express';
import { getCart, addCartItem, clearCart } from '../controllers/cartController';

const router = Router();

router.get('/', getCart);
router.post('/items', addCartItem);
router.delete('/', clearCart);

export default router;