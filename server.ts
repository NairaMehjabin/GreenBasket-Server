import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { toNodeHandler } from 'better-auth/node';
import { connectDB } from './config/db';
import { getAuth } from './config/auth';
import authRoutes from './routes/authRoutes';
import userRoutes from './routes/userRoutes';
import productRoutes from './routes/productRoutes';
import cartRoutes from './routes/cartRoutes';
import orderRoutes from './routes/orderRoutes';
import transactionRoutes from './routes/transactionRoutes';
import chatRoutes from './routes/chatRoutes';
import adminRoutes from './routes/adminRoutes';
import { handleStripeWebhook } from './controllers/transactionController';

const clientUrl = process.env.CLIENT_URL;
if (!clientUrl) {
  throw new Error('CLIENT_URL is missing in environment variables');
}

const allowedOrigins = clientUrl
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const app = express();
const PORT = Number(process.env.PORT) || 5000;

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  })
);

// Better Auth catch-all MUST come before express.json()
app.all('/api/auth/*splat', async (req, res) => {
  const authInstance = await getAuth();
  const handler = toNodeHandler(authInstance);
  return handler(req, res);
});

// Stripe webhook MUST come before express.json() for signature verification
app.post(
  '/api/transactions/stripe/webhook',
  express.raw({ type: 'application/json' }),
  handleStripeWebhook
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'greenbasket-server' });
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/products', productRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/admin', adminRoutes);

app.use((_req, res) => {
  res.status(404).json({ success: false, message: 'Route not found.' });
});

async function start(): Promise<void> {
  try {
    await connectDB();
    await getAuth(); // Warm up adapter once DB is ready
    app.listen(PORT, () => {
      console.log(`GreenBasket API running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

start();