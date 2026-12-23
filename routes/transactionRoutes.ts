import { Router } from 'express';
import {
  getTransactions,
  getMyTransactions,
  getManagerTransactions,
  createStripeCheckoutSession,
  verifyStripeSession,
} from '../controllers/transactionController';

const router = Router();

router.get('/', getTransactions);
router.get('/mine', getMyTransactions);
router.get('/manager', getManagerTransactions);
router.post('/stripe/checkout', createStripeCheckoutSession);
router.get('/stripe/verify', verifyStripeSession);

export default router;