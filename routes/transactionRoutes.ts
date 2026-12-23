import { Router } from 'express';
import {
  getTransactions,
  createStripeCheckoutSession,
  verifyStripeSession,
} from '../controllers/transactionController';

const router = Router();

router.get('/', getTransactions);
router.post('/stripe/checkout', createStripeCheckoutSession);
router.get('/stripe/verify', verifyStripeSession);

export default router;