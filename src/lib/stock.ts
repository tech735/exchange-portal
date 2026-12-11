import { format } from 'date-fns';
import type { ProductCatalog, StockLocationSettings, StockReminder } from '@/types/database';
import type { LocationStock, ShopifyLocation } from '@/services/shopify';

/** A variant at or below this many units at the home store is flagged red. */
export const LOW_STOCK_LIMIT = 5;
/** Products with no Shopify product type. */
export const NO_CATEGORY = 'Uncategorised';

// Rough road distance from Faridabad (the D2C store), used only for the default
// restock order until an admin sets one. Longer names first so "greater noida"
// wins over "noida".
const KM_FROM_FARIDABAD: [string, number][] = [
  ['faridabad', 0], ['greater noida', 45], ['noida', 30], ['new delhi', 30], ['delhi', 30],
  ['gurugram', 35], ['gurgaon', 35], ['ggn', 35], ['ghaziabad', 40], ['sonipat', 75],
  ['jaipur', 250], ['chandigarh', 270], ['lucknow', 520], ['ahmedabad', 900],
  ['mumbai', 1400], ['pune', 1450], ['kolkata', 1500], ['hyderabad', 1550],
  ['bengaluru', 2150], ['bangalore', 2150], ['blr', 2150], ['chennai', 2200],
];

function kmFromFaridabad(loc: ShopifyLocation): number {
  const text = `${loc.name} ${loc.city ?? ''}`.toLowerCase();
  return KM_FROM_FARIDABAD.find(([k]) => text.includes(k))?.[1] ?? Number.MAX_SAFE_INTEGER;
}

export interface StoreLayout {
  home: ShopifyLocation | null;
  /** Other stores to restock from, nearest first (saved order, then distance). */
  others: ShopifyLocation[];
  /** Every other store in order, including hidden ones (for the settings dialog). */
  allOthers: ShopifyLocation[];
}

export function storeLayout(data: LocationStock | null, settings: StockLocationSettings): StoreLayout {
  if (!data) return { home: null, others: [], allOthers: [] };
  const byId = new Map(data.locations.map((l) => [l.id, l]));
  const home = byId.get(settings.home_id ?? '') ?? byId.get(data.default_home_id ?? '') ?? null;
  const rest = data.locations.filter((l) => l.id !== home?.id);
  const saved = settings.order.map((id) => byId.get(id)).filter((l): l is ShopifyLocation => !!l && l.id !== home?.id);
  const unsaved = rest.filter((l) => !settings.order.includes(l.id))
    .sort((a, b) => kmFromFaridabad(a) - kmFromFaridabad(b) || a.name.localeCompare(b.name));
  const allOthers = [...saved, ...unsaved];
  return { home, others: allOthers.filter((l) => !settings.hidden.includes(l.id)), allOthers };
}

export type StockState = 'out' | 'low' | 'marked' | 'ok';
/**
 * What to do about a flagged size:
 * transfer   – another store has it (suggest the nearest)
 * reorder    – low at home and no other store has any
 * everywhere – zero in every store
 * unchecked  – other stores not loaded
 */
export type RestockPlan = 'ok' | 'transfer' | 'reorder' | 'everywhere' | 'unchecked';

export interface StoreQty { id: string; name: string; stock: number }

export interface StockRow {
  sku: string;
  /** Shopify product type, or NO_CATEGORY. */
  category: string;
  productId: string;
  productName: string;
  productImage: string | null;
  variant: string;
  /** Position in Shopify's variant list, so sizes keep their store order. */
  position: number;
  /** Stock at the home store. */
  stock: number;
  /** Other stores, nearest first. Empty when other stores aren't loaded. */
  stores: StoreQty[];
  /** Nearest other store with stock, for a flagged size. */
  source: StoreQty | null;
  plan: RestockPlan;
  image: string | null;
  /** Open restock mark for this variant, if any. */
  reminder: StockReminder | null;
  state: StockState;
  /** Red mark: low/out at the home store, or marked by hand. */
  needsRestock: boolean;
  /** Open mark whose reminder date is today or earlier. */
  due: boolean;
}

export interface StockArticle {
  id: string;
  name: string;
  image: string | null;
  rows: StockRow[];
  total: number;
  flagged: number;
}

export interface StockCategory {
  name: string;
  articles: StockArticle[];
  flagged: number;
}

/**
 * One row per Shopify variant that has a SKU (stock is keyed by variant SKU).
 * With `live`, home stock and other stores come from the per-location data;
 * otherwise home stock is the synced Online store figure.
 */
export function buildStockRows(
  products: ProductCatalog[],
  reminders: StockReminder[],
  live?: { data: LocationStock; layout: StoreLayout } | null,
): StockRow[] {
  const open = new Map(reminders.filter((r) => !r.done_at).map((r) => [r.variant_sku, r]));
  const today = format(new Date(), 'yyyy-MM-dd');
  const homeId = live?.layout.home?.id;
  const rows: StockRow[] = [];
  for (const p of products) {
    p.variant_skus.forEach((sku, i) => {
      if (!sku) return;
      const at = live?.data.stock[sku] ?? {};
      const stock = live && homeId ? Number(at[homeId] ?? 0) : Number(p.variant_inventory[sku] ?? 0);
      const stores: StoreQty[] = live ? live.layout.others.map((l) => ({ id: l.id, name: l.name, stock: Number(at[l.id] ?? 0) })) : [];
      const reminder = open.get(sku) ?? null;
      const state: StockState = stock <= 0 ? 'out' : stock <= LOW_STOCK_LIMIT ? 'low' : reminder ? 'marked' : 'ok';
      const needsRestock = state !== 'ok';
      const source = needsRestock ? stores.find((s) => s.stock > 0) ?? null : null;
      // "Everywhere" counts every active store, including ones hidden from the list.
      const totalAll = live ? Object.values(at).reduce((s, n) => s + Math.max(Number(n), 0), 0) : stock;
      const plan: RestockPlan = !needsRestock ? 'ok'
        : !live ? 'unchecked'
          : totalAll <= 0 ? 'everywhere'
            : source ? 'transfer' : 'reorder';
      rows.push({
        sku,
        category: p.category?.trim() || NO_CATEGORY,
        productId: p.id,
        productName: p.product_name,
        productImage: p.image_url ?? null,
        variant: p.variants[i] ?? '',
        position: i,
        stock,
        stores,
        source,
        plan,
        image: p.variant_images?.[sku] ?? p.image_url ?? null,
        reminder,
        state,
        needsRestock,
        due: !!reminder?.remind_on && reminder.remind_on <= today,
      });
    });
  }
  return rows;
}

/**
 * Category → article → sizes. Categories are A–Z (Uncategorised last). With
 * `urgentFirst`, articles with a due reminder or the lowest stock come first;
 * otherwise A–Z. Sizes keep Shopify's order.
 */
export function groupStockRows(rows: StockRow[], urgentFirst: boolean): StockCategory[] {
  const cats = new Map<string, Map<string, StockRow[]>>();
  for (const r of rows) {
    const arts = cats.get(r.category) ?? cats.set(r.category, new Map()).get(r.category)!;
    (arts.get(r.productId) ?? arts.set(r.productId, []).get(r.productId)!).push(r);
  }
  const urgency = (a: StockArticle) => [a.rows.some((r) => r.due) ? 0 : 1, Math.min(...a.rows.map((r) => r.stock))];
  return [...cats.entries()]
    .map(([name, arts]) => {
      const articles = [...arts.values()].map((list): StockArticle => {
        const sorted = [...list].sort((a, b) => a.position - b.position);
        return {
          id: sorted[0].productId,
          name: sorted[0].productName,
          image: sorted[0].productImage ?? sorted[0].image,
          rows: sorted,
          total: sorted.reduce((s, r) => s + Math.max(r.stock, 0), 0),
          flagged: sorted.filter((r) => r.needsRestock).length,
        };
      }).sort((a, b) => {
        if (urgentFirst) {
          const [ad, as] = urgency(a), [bd, bs] = urgency(b);
          if (ad !== bd) return ad - bd;
          if (as !== bs) return as - bs;
        }
        return a.name.localeCompare(b.name);
      });
      return { name, articles, flagged: articles.reduce((s, a) => s + a.flagged, 0) };
    })
    .sort((a, b) => (a.name === NO_CATEGORY ? 1 : b.name === NO_CATEGORY ? -1 : a.name.localeCompare(b.name)));
}
