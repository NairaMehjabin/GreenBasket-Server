import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { toNodeHandler } from 'better-auth/node';
import { connectDB } from './config/db';
import { getAuth } from './config/auth';
import authRoutes from './routes/authRoutes';
import productRoutes from './routes/productRoutes';
import cartRoutes from './routes/cartRoutes';
import orderRoutes from './routes/orderRoutes';
import chatRoutes from './routes/chatRoutes';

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

app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'greenbasket-server' });
});

app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/chat', chatRoutes);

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