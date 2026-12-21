import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { connectDB } from './config/db';
import productRoutes from './routes/productRoutes';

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
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'greenbasket-server' });
});

app.use('/api/products', productRoutes);

async function start(): Promise<void> {
  try {
    await connectDB();
    app.listen(PORT, () => {
      console.log(`GreenBasket API running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

start();