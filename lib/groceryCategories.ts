export const GROCERY_CATEGORIES = [
  { key: 'vegetables', label: 'Vegetables', aliases: ['vegetable', 'veggies', 'greens', 'produce'] },
  { key: 'fruits', label: 'Fruits', aliases: ['fruit', 'fresh fruits', 'orchard'] },
  { key: 'dairy-eggs', label: 'Dairy & Milk', aliases: ['dairy', 'milk', 'eggs', 'cheese', 'yogurt'] },
  { key: 'packaged-foods', label: 'Packaged Foods', aliases: ['packaged', 'packet foods', 'canned', 'instant', 'ready to eat'] },
  { key: 'bakery-bread', label: 'Bakery & Bread', aliases: ['bakery', 'bread', 'loaves', 'pastry'] },
  { key: 'grains-staples', label: 'Grains & Staples', aliases: ['grains', 'rice', 'flour', 'atta', 'lentils', 'pulses', 'pantry'] },
  { key: 'snacks-confectionery', label: 'Snacks & Confectionery', aliases: ['snacks', 'biscuits', 'chips', 'chocolates'] },
  { key: 'beverages', label: 'Beverages', aliases: ['drinks', 'juice', 'tea', 'coffee', 'water'] },
  { key: 'meat-seafood', label: 'Meat & Seafood', aliases: ['meat', 'chicken', 'beef', 'fish', 'seafood'] },
  { key: 'oils-spices', label: 'Oils & Spices', aliases: ['oil', 'oils', 'spices', 'masala', 'condiments'] },
  { key: 'frozen-foods', label: 'Frozen Foods', aliases: ['frozen'] },
  { key: 'household-care', label: 'Household & Care', aliases: ['household', 'cleaning', 'detergent', 'hygiene'] },
] as const;

export type GroceryCategoryKey = (typeof GROCERY_CATEGORIES)[number]['key'];

export const GROCERY_CATEGORY_KEYS = GROCERY_CATEGORIES.map((c) => c.key) as [
  GroceryCategoryKey,
  ...GroceryCategoryKey[],
];

const ALIAS_TO_KEY = new Map<string, GroceryCategoryKey>();
const KEY_TO_LABEL = new Map<string, string>();

for (const cat of GROCERY_CATEGORIES) {
  KEY_TO_LABEL.set(cat.key, cat.label);
  ALIAS_TO_KEY.set(cat.key, cat.key);
  ALIAS_TO_KEY.set(cat.label.toLowerCase(), cat.key);
  for (const alias of cat.aliases) {
    ALIAS_TO_KEY.set(alias.toLowerCase(), cat.key);
  }
}

export function normalizeGroceryCategory(raw?: string | null): GroceryCategoryKey {
  if (!raw) return 'packaged-foods';
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (ALIAS_TO_KEY.has(cleaned)) {
    return ALIAS_TO_KEY.get(cleaned)!;
  }

  const spaced = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (ALIAS_TO_KEY.has(spaced)) {
    return ALIAS_TO_KEY.get(spaced)!;
  }

  // Fallback substring matching so legacy DB rows never silently drop out
  if (cleaned.includes('veg') || cleaned.includes('spinach') || cleaned.includes('leafy')) {
    return 'vegetables';
  }
  if (cleaned.includes('fruit') || cleaned.includes('berry') || cleaned.includes('citrus')) {
    return 'fruits';
  }
  if (cleaned.includes('milk') || cleaned.includes('dairy') || cleaned.includes('egg')) {
    return 'dairy-eggs';
  }
  if (cleaned.includes('pack') || cleaned.includes('noodle') || cleaned.includes('instant')) {
    return 'packaged-foods';
  }
  if (cleaned.includes('bread') || cleaned.includes('bak')) {
    return 'bakery-bread';
  }
  if (cleaned.includes('rice') || cleaned.includes('grain') || cleaned.includes('lentil')) {
    return 'grains-staples';
  }
  if (cleaned.includes('snack') || cleaned.includes('chip') || cleaned.includes('biscuit')) {
    return 'snacks-confectionery';
  }
  if (cleaned.includes('drink') || cleaned.includes('tea') || cleaned.includes('juice')) {
    return 'beverages';
  }
  if (cleaned.includes('meat') || cleaned.includes('fish') || cleaned.includes('chicken')) {
    return 'meat-seafood';
  }
  if (cleaned.includes('oil') || cleaned.includes('spice')) {
    return 'oils-spices';
  }
  if (cleaned.includes('froz')) {
    return 'frozen-foods';
  }

  return 'packaged-foods';
}

export function getGroceryCategoryLabel(raw?: string | null): string {
  const key = normalizeGroceryCategory(raw);
  return KEY_TO_LABEL.get(key) ?? 'Packaged Foods';
}