import { Router } from 'express';
import {
  createOrder,
  getMyOrders,
  getOrdersByUserEmail,
  getOrders,
  getOrderById,
  cancelOrder,
  updateOrderStatus,
} from '../controllers/orderController';

const router = Router();

router.post('/', createOrder);
router.get('/', getOrders);
router.get('/mine', getMyOrders);
router.get('/user/:email', getOrdersByUserEmail);
router.get('/:id', getOrderById);
router.patch('/:id/cancel', cancelOrder);
router.patch('/:id/status', updateOrderStatus);

export default router;