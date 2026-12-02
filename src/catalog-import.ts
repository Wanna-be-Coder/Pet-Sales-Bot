// Loads one store's catalog from the Supabase CSV export into the products collection.
// Each simple product becomes one item; a product with variants becomes one item per
// active variant. Cost prices (tp_price) are deliberately never read.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import { ensureIndexes, type Collections, type Product } from "./db.js";

type Row = Record<string, string>;

function readCsv(dir: string, file: string): Row[] {
  return parse(readFileSync(join(dir, file)), { columns: true, skip_empty_lines: true, bom: true }) as Row[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Turns the HTML product descriptions into plain text the model (and search) can use. */
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*(br|\/p|\/li|\/h\d|\/div)\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const toCents = (s: string | undefined) => (s && s.trim() ? Math.round(Number(s) * 100) : NaN);

/** Selling price, plus the regular price when a valid sale is running. */
function pricing(base: string, discounted: string, saleStart: string, saleEnd: string, now: Date) {
  const baseCents = toCents(base);
  const saleCents = toCents(discounted);
  const inWindow = (!saleStart || new Date(saleStart) <= now) && (!saleEnd || new Date(saleEnd) >= now);
  if (Number.isFinite(saleCents) && saleCents > 0 && saleCents < baseCents && inWindow) {
    return { priceCents: saleCents, regularPriceCents: baseCents };
  }
  return { priceCents: baseCents };
}

function parseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface ImportStats {
  products: number;
  items: number;
  inStock: number;
  skippedNoPrice: number;
}

export function buildCatalog(dir: string, storeId: string, now = new Date()): { items: Product[]; stats: ImportStats } {
  const products = readCsv(dir, "products_rows.csv").filter((p) => p.store_id === storeId && p.status === "active");
  const ids = new Set(products.map((p) => p.id));
  const variants = readCsv(dir, "product_variants_rows.csv").filter((v) => ids.has(v.product_id) && v.is_active === "true");
  const inventory = readCsv(dir, "product_inventory_rows.csv").filter((r) => ids.has(r.product_id));
  const images = readCsv(dir, "product_images_rows.csv").filter((r) => ids.has(r.product_id));

  const stockOf = new Map<string, number>(); // key: variantId or "p:" + productId
  for (const r of inventory) {
    const available = Math.max(0, Number(r.quantity_available || 0) - Number(r.quantity_reserved || 0));
    stockOf.set(r.variant_id || `p:${r.product_id}`, available);
  }

  const imageOf = new Map<string, string>(); // key: variantId or "p:" + productId
  const sortedImages = [...images].sort(
    (a, b) => Number(b.is_primary === "true") - Number(a.is_primary === "true") || Number(a.sort_order) - Number(b.sort_order),
  );
  for (const img of sortedImages) {
    const key = img.variant_id || `p:${img.product_id}`;
    if (!imageOf.has(key)) imageOf.set(key, img.image_url);
  }

  const variantsOf = new Map<string, Row[]>();
  for (const v of [...variants].sort((a, b) => Number(a.sort_order) - Number(b.sort_order))) {
    variantsOf.set(v.product_id, [...(variantsOf.get(v.product_id) ?? []), v]);
  }

  const items: Product[] = [];
  let skippedNoPrice = 0;
  for (const p of products) {
    const description = htmlToText(p.description || p.short_description || p.meta_description || "");
    const shared = {
      productId: p.id,
      productName: p.name.trim(),
      description,
      shortDescription: htmlToText(p.short_description || "") || undefined,
      categoryIds: parseJson<string[]>(p.category_ids, p.category_id ? [p.category_id] : []),
      active: true,
      featured: p.featured === "true",
      freeDelivery: p.free_delivery === "true",
    };
    const productVariants = variantsOf.get(p.id);

    if (!productVariants?.length) {
      const price = pricing(p.base_price, p.discounted_price, p.sale_starts_at, p.sale_ends_at, now);
      if (!Number.isFinite(price.priceCents) || price.priceCents <= 0) { skippedNoPrice++; continue; }
      items.push({
        ...shared,
        ...price,
        sku: p.sku.trim(),
        name: shared.productName,
        stock: stockOf.get(`p:${p.id}`) ?? 0,
        imageUrl: imageOf.get(`p:${p.id}`),
      });
      continue;
    }

    for (const v of productVariants) {
      const price = pricing(v.base_price, v.discounted_price, v.sale_starts_at, v.sale_ends_at, now);
      if (!Number.isFinite(price.priceCents) || price.priceCents <= 0) { skippedNoPrice++; continue; }
      const attributes: Record<string, string> = {};
      for (const [k, val] of Object.entries(parseJson<Record<string, unknown>>(v.attributes, {}))) attributes[k] = String(val);
      if (v.color) attributes.color = v.color;
      const variantName = v.variant_name.trim();
      items.push({
        ...shared,
        ...price,
        sku: v.sku.trim(),
        variantId: v.id,
        variantName,
        name: `${shared.productName} - ${variantName}`,
        stock: stockOf.get(v.id) ?? 0,
        imageUrl: imageOf.get(v.id) ?? imageOf.get(`p:${p.id}`),
        ...(Object.keys(attributes).length && { attributes }),
      });
    }
  }

  // The agent orders by SKU, so every item needs a unique one. Some products have
  // none and a few share one; give those a stable generated SKU from their ID.
  const counts = new Map<string, number>();
  for (const it of items) if (it.sku) counts.set(it.sku.toUpperCase(), (counts.get(it.sku.toUpperCase()) ?? 0) + 1);
  const used = new Set<string>();
  for (const it of items) {
    if (!it.sku || counts.get(it.sku.toUpperCase())! > 1) {
      it.sku = `${it.variantId ? "V" : "P"}-${(it.variantId ?? it.productId).slice(0, 8).toUpperCase()}`;
    }
    if (used.has(it.sku)) it.sku = `${it.sku}-${(it.variantId ?? it.productId).slice(9, 13).toUpperCase()}`;
    used.add(it.sku);
  }

  return {
    items,
    stats: { products: products.length, items: items.length, inStock: items.filter((i) => i.stock > 0).length, skippedNoPrice },
  };
}

/** Replaces the products collection with the store's catalog. Orders and customers are left alone. */
export async function importCatalog(c: Collections, dir: string, storeId: string): Promise<ImportStats> {
  const { items, stats } = buildCatalog(dir, storeId);
  if (!items.length) throw new Error(`No active products found for store ${storeId} in ${dir}`);
  await c.products.deleteMany({});
  await ensureIndexes(c);
  await c.products.insertMany(items);
  return stats;
}
