import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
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
import aiAssistantRoutes from './routes/aiAssistant.routes';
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

app.set('trust proxy', 1);

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  })
);

// Stripe webhook MUST come before express.json() for signature verification
app.post(
  '/api/transactions/stripe/webhook',
  express.raw({ type: 'application/json' }),
  handleStripeWebhook
);

// Custom auth endpoints (/me, /manager-by-store, /user/:id, /update-profile, /register, /login, /logout)
app.use('/api/auth', express.json({ limit: '5mb' }), authRoutes);

// Single-flight cached Better Auth Node handler
let authHandlerPromise: Promise<ReturnType<typeof toNodeHandler>> | null = null;

function getBetterAuthHandler() {
  if (!authHandlerPromise) {
    authHandlerPromise = getAuth()
      .then((authInstance) => toNodeHandler(authInstance))
      .catch((err) => {
        authHandlerPromise = null;
        throw err;
      });
  }
  return authHandlerPromise;
}

const CUSTOM_AUTH_PATHS = new Set([
  '/me',
  '/manager-by-store',
  '/update-profile',
  '/register',
  '/login',
  '/logout',
]);

// Better Auth fallback for all remaining /api/auth/* routes (sign-in/social, callback/google, session, etc.)
app.use('/api/auth', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const subPath = req.path === '' ? '/' : req.path;
    if (CUSTOM_AUTH_PATHS.has(subPath) || subPath.startsWith('/user/')) {
      return next();
    }

    const handler = await getBetterAuthHandler();
    return await handler(req, res);
  } catch (err) {
    return next(err);
  }
});

app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', service: 'greenbasket-server' });
});

app.use('/api/users', userRoutes);
app.use('/api/products', productRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/ai', aiAssistantRoutes);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ success: false, message: 'Route not found.' });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[server error]', err);
  res.status(500).json({ success: false, message: 'Internal server error.' });
});

async function start(): Promise<void> {
  try {
    await connectDB();
    await getBetterAuthHandler();
    app.listen(PORT, () => {
      console.log(`GreenBasket API running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

start();