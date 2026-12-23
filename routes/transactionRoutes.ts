import { Router } from 'express';
import {
  getTransactions,
  getMyTransactions,
  createStripeCheckoutSession,
  verifyStripeSession,
  refundOrderTransaction,
} from '../controllers/transactionController';

const router = Router();

router.get('/', getTransactions);
router.get('/mine', getMyTransactions);
router.post('/stripe/checkout', createStripeCheckoutSession);
router.get('/stripe/verify', verifyStripeSession);
router.post('/:orderId/refund', refundOrderTransaction);

export default router;