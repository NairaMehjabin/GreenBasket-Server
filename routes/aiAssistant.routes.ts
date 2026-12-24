import { Router, type Request, type Response } from 'express';
import { Product } from '../models/Product'; // adjust to your actual model export/path

const router = Router();

const SYSTEM_PROMPT = `
You are GreenBasket's AI Grocery Shopping Assistant for customers in Bangladesh.
Help with:
- Meal-based and weekly shopping lists
- Product recommendations grounded ONLY in the provided catalogue snapshot
- Substitutions when an item is low/out of stock
- Explaining units, weights, and quantities (e.g., kg, g, L, dozen, pack)
- General grocery & storage questions

Rules:
- Be concise, warm, and practical.
- When recommending items from the catalogue, match their exact names/IDs from the snapshot.
- If no catalogue item matches, say so clearly and suggest what to search on /shop.
- Never invent prices or stock counts.
`.trim();

interface AssistantHistoryItem {
  role?: unknown;
  content?: unknown;
}

interface AssistantRequestBody {
  message?: unknown;
  history?: unknown;
}

interface CatalogDoc {
  _id: unknown;
  name?: string;
  category?: string;
  unit?: string;
  price?: number;
  discountPrice?: number | null;
  stock?: number;
  storeName?: string;
  image?: string;
}

interface GeminiPart {
  text?: string;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
    };
  }>;
}

function extractReplyText(payload: GeminiResponse): string {
  const parts = payload.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .join('')
    .trim();
}

router.post('/assistant', async (req: Request, res: Response) => {
  try {
    const apiKey =
      process.env.GEMINI_ASSISTANT_API_KEY || process.env.GEMINI_API_KEY;
    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

    if (!apiKey) {
      res.status(500).json({
        success: false,
        message: 'AI assistant is not configured on the server.',
      });
      return;
    }

    const body = (req.body ?? {}) as AssistantRequestBody;
    if (typeof body.message !== 'string' || !body.message.trim()) {
      res.status(400).json({
        success: false,
        message: 'Please enter a grocery question.',
      });
      return;
    }

    const catalog = (await Product.find({})
      .select('name category unit price discountPrice stock storeName image')
      .limit(40)
      .lean()) as CatalogDoc[];

    const compactCatalog = catalog.map((p) => {
      const basePrice = Number(p.price) || 0;
      const discount =
        typeof p.discountPrice === 'number' &&
        p.discountPrice > 0 &&
        p.discountPrice < basePrice
          ? p.discountPrice
          : basePrice;

      return {
        id: String(p._id),
        name: p.name ?? 'Grocery Item',
        category: p.category || 'grocery',
        unit: p.unit || 'unit',
        price: discount,
        inStock: Number(p.stock ?? 0) > 0,
        stock: Number(p.stock ?? 0),
        storeName: p.storeName || 'GreenBasket Flagship',
      };
    });

    const rawHistory = Array.isArray(body.history)
      ? (body.history as AssistantHistoryItem[])
      : [];

    const safeHistory = rawHistory
      .slice(-8)
      .filter(
        (m): m is { role: 'user' | 'assistant'; content: string } =>
          Boolean(m) &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string'
      )
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content.slice(0, 1200) }],
      }));

    const contents = [
      {
        role: 'user',
        parts: [
          {
            text: `CATALOGUE_SNAPSHOT_JSON:\n${JSON.stringify(compactCatalog)}`,
          },
        ],
      },
      {
        role: 'model',
        parts: [{ text: 'Understood. I will ground recommendations in this catalogue.' }],
      },
      ...safeHistory,
      {
        role: 'user',
        parts: [{ text: body.message.trim().slice(0, 1200) }],
      },
    ];

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;

    const geminiRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        generationConfig: {
          temperature: 0.5,
          maxOutputTokens: 700,
        },
      }),
    });

    if (geminiRes.status === 429) {
      res.status(429).json({
        success: false,
        message: 'AI assistant usage limit reached. Please try again in a moment.',
      });
      return;
    }

    if (!geminiRes.ok) {
      const errText = await geminiRes.text().catch(() => '');
      console.error('Gemini assistant error:', geminiRes.status, errText);
      res.status(502).json({
        success: false,
        message: 'Unable to reach the AI assistant right now.',
      });
      return;
    }

    const geminiData = (await geminiRes.json()) as GeminiResponse;
    const reply =
      extractReplyText(geminiData) ||
      'I could not generate a recommendation for that request.';

    const replyLower = reply.toLowerCase();
    const mentioned = catalog.filter((p) => {
      const idMatch = replyLower.includes(String(p._id).toLowerCase());
      const nameMatch =
        typeof p.name === 'string' &&
        p.name.trim().length > 0 &&
        replyLower.includes(p.name.trim().toLowerCase());
      return idMatch || nameMatch;
    });

    const recommendations = mentioned.slice(0, 4).map((p) => ({
      _id: String(p._id),
      name: p.name ?? 'Grocery Item',
      unit: p.unit || 'unit',
      price: Number(p.price) || 0,
      discountPrice: p.discountPrice ?? null,
      stock: Number(p.stock ?? 0),
      storeName: p.storeName || 'GreenBasket Flagship',
      image: p.image || '/assets/logo.png',
    }));

    res.json({
      success: true,
      reply,
      recommendations,
    });
  } catch (err) {
    console.error('AI assistant route failed:', err);
    res.status(500).json({
      success: false,
      message: 'Server error while processing assistant request.',
    });
  }
});

export default router;