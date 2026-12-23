import { Router } from 'express';
import {
  createOrder,
  getMyOrders,
  getManagerOrders,
  getOrdersByUserEmail,
  getOrders,
  getOrderById,
  cancelOrder,
  completeOrderDelivery,
  deleteOrder,
  clearFinishedOrders,
  updateOrderStatus,
} from '../controllers/orderController';

const router = Router();

router.post('/', createOrder);
router.get('/', getOrders);
router.get('/mine', getMyOrders);
router.get('/manager', getManagerOrders);
router.get('/user/:email', getOrdersByUserEmail);
router.delete('/clear-finished', clearFinishedOrders);
router.get('/:id', getOrderById);
router.delete('/:id', deleteOrder);
router.patch('/:id/cancel', cancelOrder);
router.patch('/:id/complete', completeOrderDelivery);
router.patch('/:id/status', updateOrderStatus);

export default router;