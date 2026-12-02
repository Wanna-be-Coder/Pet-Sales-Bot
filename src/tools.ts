import { randomBytes } from "node:crypto";
import type { FunctionDeclaration } from "@google/genai";
import type { ObjectId } from "mongodb";
import { z } from "zod";
import { config } from "./config.js";
import { detectDeliveryZone, ZONE_LABEL, type DeliveryZone, type ZoneDetection } from "./delivery.js";
import type { Address, Collections, Discount, Order, OrderItem, Product } from "./db.js";

/**
 * Per-conversation state. Tools close over it, so the model can only place
 * orders for the customer it collected details from in *this* conversation.
 */
export interface SessionState {
  customer?: {
    id: ObjectId;
    name: string;
    phone: string;
    address: Address;
    deliveryZone: DeliveryZone;
  };
  orderNumbers: string[];
}

/** Thrown for problems the model should see and recover from (bad SKU, out of stock...). */
export class ToolError extends Error {}

// ---- Data the chat UI renders as cards (never shown to the model) ----------

export interface ProductCard {
  sku: string;
  name: string;
  variant?: string;
  price: string;
  regularPrice?: string;
  inStock: boolean;
  imageUrl?: string;
}

export interface QuoteView {
  lines: { sku: string; name: string; quantity: number; unitPrice: string; lineTotal: string }[];
  subtotal: string;
  discount: { code: string; percentOff: number; amount: string } | null;
  deliveryFee: string | null;
  /** "Inside Dhaka" / "Outside Dhaka", once the delivery address is known. */
  deliveryZone: string | null;
  total: string;
}

export type UiPayload =
  | { type: "products"; products: ProductCard[] }
  | { type: "quote"; quote: QuoteView }
  | { type: "order"; orderNumber: string; quote: QuoteView; shipTo: Address; customerName: string; phone: string };

interface ToolResult {
  /** What the model sees. */
  data: unknown;
  /** Optional card for the chat UI. */
  ui?: UiPayload;
}

interface ToolDef<S extends z.ZodObject> {
  name: string;
  label: string;
  description: string;
  schema: S;
  run: (input: z.infer<S>) => Promise<ToolResult>;
}

function defineTool<S extends z.ZodObject>(def: ToolDef<S>) {
  return def;
}

// ---- Shared helpers --------------------------------------------------------

export const money = (cents: number) =>
  `৳${(cents / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const BANGLA_DIGITS = "০১২৩৪৫৬৭৮৯";

/** Accepts 01712345678, +8801712345678, "017-1234 5678", or Bangla digits. Returns 01XXXXXXXXX or null. */
export function normalizePhone(raw: string): string | null {
  let digits = raw.replace(/[০-৯]/g, (d) => String(BANGLA_DIGITS.indexOf(d))).replace(/[^\d]/g, "");
  if (digits.startsWith("880")) digits = digits.slice(2);
  return /^01[3-9]\d{8}$/.test(digits) ? digits : null;
}


const lineItems = z
  .array(
    z.object({
      sku: z.string().min(1).max(64),
      quantity: z.number().int().min(1).max(50),
    }),
  )
  .min(1)
  .max(25);

const addressSchema = z.object({
  line1: z.string().min(3).max(300).describe("House/flat, road and area, as the customer wrote it"),
  area: z.string().max(100).optional().describe("Area or thana, e.g. Mirpur, Dhanmondi"),
  city: z.string().min(2).max(100).describe("City or district, e.g. Dhaka, Chattogram"),
  postalCode: z.string().max(10).optional(),
});

function optionView(p: Product) {
  return {
    sku: p.sku,
    ...(p.variantName && { variant: p.variantName }),
    price: money(p.priceCents),
    ...(p.regularPriceCents && { regularPrice: money(p.regularPriceCents) }),
    inStock: p.stock > 0,
    stock: p.stock,
  };
}

function card(p: Product): ProductCard {
  return {
    sku: p.sku,
    name: p.productName,
    ...(p.variantName && { variant: p.variantName }),
    price: money(p.priceCents),
    ...(p.regularPriceCents && { regularPrice: money(p.regularPriceCents) }),
    inStock: p.stock > 0,
    ...(p.imageUrl && { imageUrl: p.imageUrl }),
  };
}

const snippet = (p: Product, max = 140) => {
  const text = (p.shortDescription || p.description).replace(/\s+/g, " ");
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

interface Quote {
  lines: OrderItem[];
  subtotalCents: number;
  discount: { code: string; percentOff: number; amountCents: number } | null;
  /** null when the delivery zone isn't known yet */
  deliveryFeeCents: number | null;
  deliveryZone: DeliveryZone | null;
  totalCents: number;
}

/**
 * Prices a cart from the database. All money math happens here, never in the
 * model: prices, stock and discount rules are always re-read from MongoDB.
 */
async function priceCart(
  c: Collections,
  items: { sku: string; quantity: number }[],
  discountCode: string | undefined,
  zone: DeliveryZone | undefined,
): Promise<Quote> {
  // Merge duplicate SKUs so stock checks see the real total quantity.
  const wanted = new Map<string, number>();
  for (const { sku, quantity } of items) wanted.set(sku, (wanted.get(sku) ?? 0) + quantity);

  const products = await c.products.find({ sku: { $in: [...wanted.keys()] }, active: true }).toArray();
  const bySku = new Map(products.map((p) => [p.sku, p]));

  const problems: string[] = [];
  const lines: OrderItem[] = [];
  for (const [sku, quantity] of wanted) {
    const p = bySku.get(sku);
    if (!p) {
      problems.push(`${sku}: no such product (use search_products to find the right SKU)`);
    } else if (p.stock < quantity) {
      problems.push(p.stock === 0 ? `${sku} (${p.name}): out of stock` : `${sku} (${p.name}): only ${p.stock} in stock, ${quantity} requested`);
    } else {
      lines.push({ sku, name: p.name, unitPriceCents: p.priceCents, quantity, lineTotalCents: p.priceCents * quantity });
    }
  }
  if (problems.length) throw new ToolError(problems.join("; "));

  const subtotalCents = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);

  let discount: Quote["discount"] = null;
  if (discountCode) {
    const d = await findValidDiscount(c, discountCode, subtotalCents);
    const percentOff = Math.min(d.percentOff, config.maxDiscountPercent);
    discount = { code: d.code, percentOff, amountCents: Math.round((subtotalCents * percentOff) / 100) };
  }

  const allFreeDelivery = lines.every((l) => bySku.get(l.sku)!.freeDelivery);
  const deliveryFeeCents = allFreeDelivery
    ? 0
    : zone
      ? (zone === "inside_dhaka" ? config.deliveryFeeInsideDhaka : config.deliveryFeeOutsideDhaka) * 100
      : null;

  return {
    lines,
    subtotalCents,
    discount,
    deliveryFeeCents,
    deliveryZone: zone ?? null,
    totalCents: subtotalCents - (discount?.amountCents ?? 0) + (deliveryFeeCents ?? 0),
  };
}

async function findValidDiscount(c: Collections, code: string, subtotalCents: number): Promise<Discount> {
  const d = await c.discounts.findOne({ code: code.trim().toUpperCase() });
  if (!d || !d.active) throw new ToolError(`Discount code "${code}" is not valid.`);
  if (d.expiresAt && d.expiresAt.getTime() < Date.now()) throw new ToolError(`Discount code "${code}" has expired.`);
  if (d.minSubtotalCents && subtotalCents < d.minSubtotalCents) {
    throw new ToolError(`Discount code "${code}" requires a subtotal of at least ${money(d.minSubtotalCents)}.`);
  }
  return d;
}

function quoteView(q: Quote): QuoteView {
  return {
    lines: q.lines.map((l) => ({ sku: l.sku, name: l.name, quantity: l.quantity, unitPrice: money(l.unitPriceCents), lineTotal: money(l.lineTotalCents) })),
    subtotal: money(q.subtotalCents),
    discount: q.discount && { code: q.discount.code, percentOff: q.discount.percentOff, amount: money(q.discount.amountCents) },
    deliveryFee: q.deliveryFeeCents === null ? null : money(q.deliveryFeeCents),
    deliveryZone: q.deliveryZone && ZONE_LABEL[q.deliveryZone],
    total: money(q.totalCents),
  };
}

function quoteForModel(q: Quote) {
  return {
    ...quoteView(q),
    totalCents: q.totalCents,
    ...(q.deliveryFeeCents === null && {
      note: `Total excludes delivery: ${money(config.deliveryFeeInsideDhaka * 100)} inside Dhaka city, ${money(config.deliveryFeeOutsideDhaka * 100)} outside. Pass the city and area to include it.`,
    }),
  };
}

/** Customer-facing explanation of a zone decision, e.g. "Inside Dhaka (Mirpur)". */
const zoneSummary = (d: ZoneDetection) => `${ZONE_LABEL[d.zone]} (based on "${d.matched}")`;

const UNKNOWN_PLACE =
  "Couldn't tell whether this address is inside or outside Dhaka city. Ask the customer which city or district it's in " +
  "(and the area, if it's Dhaka), then try again with that in `city` and `area`.";

export const TOOL_LABELS: Record<string, string> = {};

// ---- Tools -----------------------------------------------------------------

export function createTools(c: Collections, session: SessionState) {
  const tools = [
    defineTool({
      name: "search_products",
      label: "Searching the shop",
      description:
        "Search the catalog by words in the product name or description (English or Bangla). Use it whenever the customer " +
        "describes what they want, before recommending anything. Results are grouped by product; each option is an " +
        "orderable SKU (e.g. a pack size or flavour). Use short keyword queries like 'kitten dry food' or 'cat litter'.",
      schema: z.object({
        query: z.string().max(200).optional().describe("Keywords, e.g. 'adult cat food tuna'. Omit to browse featured products."),
        maxPriceTaka: z.number().min(0).optional().describe("Only options priced at or below this, in taka"),
        inStockOnly: z.boolean().optional().describe("Only options that are in stock. Defaults to true."),
        limit: z.number().int().min(1).max(15).optional().describe("Max products, default 8"),
      }),
      run: async ({ query, maxPriceTaka, inStockOnly = true, limit = 8 }) => {
        const filter: Record<string, unknown> = { active: true };
        if (maxPriceTaka !== undefined) filter.priceCents = { $lte: Math.round(maxPriceTaka * 100) };
        if (inStockOnly) filter.stock = { $gt: 0 };

        const words = (query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
        let ranked: Product[];
        let partialMatch = false;
        if (words.length) {
          const rxs = words.map((w) => new RegExp(escapeRegex(w), "i"));
          filter.$or = rxs.flatMap((rx) => [{ name: rx }, { description: rx }]);
          const candidates = await c.products.find(filter).limit(500).toArray();
          // Rank: most query words matched, then words found in the name, then in stock.
          const scored = candidates.map((p) => {
            let matched = 0, inName = 0;
            for (const rx of rxs) {
              const n = rx.test(p.name), d = rx.test(p.description);
              if (n || d) matched++;
              if (n) inName++;
            }
            return { p, matched, inName };
          });
          const best = Math.max(0, ...scored.map((s) => s.matched));
          partialMatch = best > 0 && best < words.length;
          ranked = scored
            .filter((s) => s.matched === best && best > 0)
            .sort((a, b) => b.inName - a.inName || Number(b.p.stock > 0) - Number(a.p.stock > 0) || a.p.name.localeCompare(b.p.name))
            .map((s) => s.p);
        } else {
          ranked = await c.products.find(filter).sort({ featured: -1, name: 1 }).limit(200).toArray();
        }

        const groups = new Map<string, Product[]>();
        for (const p of ranked) {
          if (!groups.has(p.productId) && groups.size >= limit) continue;
          groups.set(p.productId, [...(groups.get(p.productId) ?? []), p]);
        }
        const products = [...groups.values()].map((opts) => ({
          product: opts[0].productName,
          about: snippet(opts[0]),
          options: opts.map(optionView),
        }));
        return {
          data: {
            count: products.length,
            ...(partialMatch && { note: "No product matched every word; these match some of them." }),
            products,
          },
        };
      },
    }),

    defineTool({
      name: "get_product",
      label: "Looking up product details",
      description: "Full details for one SKU: description, every option (sizes/flavours) of the same product, price and stock.",
      schema: z.object({ sku: z.string().min(1).max(64) }),
      run: async ({ sku }) => {
        const p = await c.products.findOne({ sku, active: true });
        if (!p) throw new ToolError(`No product with SKU ${sku}. Use search_products to find it.`);
        const siblings = await c.products.find({ productId: p.productId, active: true }).toArray();
        return {
          data: {
            product: p.productName,
            description: p.description.slice(0, 2500),
            freeDelivery: p.freeDelivery,
            attributes: p.attributes ?? {},
            options: siblings.map(optionView),
          },
        };
      },
    }),

    defineTool({
      name: "show_products",
      label: "Showing products",
      description:
        "Display product cards (photo, price, add-to-order button) in the chat for the SKUs you are recommending. " +
        "Use it whenever you suggest specific products, with 1-6 SKUs, in the order you mention them. " +
        "The cards already show name, photo and price, so your text only needs a short reason for each.",
      schema: z.object({ skus: z.array(z.string().min(1).max(64)).min(1).max(6) }),
      run: async ({ skus }) => {
        const found = await c.products.find({ sku: { $in: skus }, active: true }).toArray();
        const bySku = new Map(found.map((p) => [p.sku, p]));
        const shown = skus.flatMap((s) => bySku.get(s) ?? []);
        const missing = skus.filter((s) => !bySku.has(s));
        if (!shown.length) throw new ToolError(`None of these SKUs exist: ${missing.join(", ")}`);
        return {
          data: { shown: shown.map((p) => p.sku), ...(missing.length && { unknownSkus: missing }) },
          ui: { type: "products", products: shown.map(card) },
        };
      },
    }),

    defineTool({
      name: "check_stock",
      label: "Checking stock",
      description: "Check whether specific quantities of one or more SKUs are available right now.",
      schema: z.object({ items: lineItems }),
      run: async ({ items }) => {
        const products = await c.products.find({ sku: { $in: items.map((i) => i.sku) }, active: true }).toArray();
        const bySku = new Map(products.map((p) => [p.sku, p]));
        return {
          data: items.map(({ sku, quantity }) => {
            const p = bySku.get(sku);
            return p
              ? { sku, name: p.name, requested: quantity, inStock: p.stock, available: p.stock >= quantity }
              : { sku, error: "no such product" };
          }),
        };
      },
    }),

    defineTool({
      name: "list_offerable_discounts",
      label: "Checking offers",
      description:
        "List the promo codes you may offer proactively. You may only offer codes from this list (or a code the " +
        "customer gives you). Never invent discounts. Sale prices already shown on products need no code.",
      schema: z.object({}),
      run: async () => {
        const now = new Date();
        const ds = await c.discounts
          .find({ active: true, agentMayOffer: true, $or: [{ expiresAt: { $exists: false } }, { expiresAt: { $gt: now } }] })
          .toArray();
        return {
          data: ds.map((d) => ({
            code: d.code,
            description: d.description,
            percentOff: Math.min(d.percentOff, config.maxDiscountPercent),
            minSubtotal: d.minSubtotalCents ? money(d.minSubtotalCents) : null,
          })),
        };
      },
    }),

    defineTool({
      name: "quote",
      label: "Pricing your order",
      description:
        "Price a cart exactly as the order would be charged, including delivery when the city is known (from saved " +
        "customer details or the `city` argument). The customer sees the result as an order summary card. Always quote " +
        "before asking for confirmation, and use this total - never compute prices yourself.",
      schema: z.object({
        items: lineItems,
        discountCode: z.string().max(40).optional(),
        city: z.string().max(100).optional().describe("Delivery city or district, if customer details aren't saved yet"),
        area: z.string().max(100).optional().describe("Delivery area, e.g. Mirpur or Savar, if customer details aren't saved yet"),
      }),
      run: async ({ items, discountCode, city, area }) => {
        // Saved details win; otherwise try the city/area the model passed.
        let zone = session.customer?.deliveryZone;
        let note: string | undefined;
        if (!zone && (city || area)) {
          const d = detectDeliveryZone({ city, area });
          if (d) zone = d.zone;
          else note = UNKNOWN_PLACE;
        }
        const q = await priceCart(c, items, discountCode, zone);
        return { data: { ...quoteForModel(q), ...(note && { note }) }, ui: { type: "quote", quote: quoteView(q) } };
      },
    }),

    defineTool({
      name: "save_customer_details",
      label: "Saving your details",
      description:
        "Record the customer's name, mobile number, optional email, and delivery address. Call it once you have every " +
        "required field from the customer; ask for anything missing rather than guessing.",
      schema: z.object({
        name: z.string().min(1).max(120),
        phone: z.string().min(6).max(30).describe("Bangladeshi mobile number as the customer typed it"),
        email: z.email().max(200).optional(),
        address: addressSchema,
      }),
      run: async ({ name, phone, email, address }) => {
        const normalizedPhone = normalizePhone(phone);
        if (!normalizedPhone) {
          throw new ToolError(`"${phone}" is not a valid Bangladeshi mobile number (11 digits starting with 01). Ask the customer to check it.`);
        }
        const fullAddress: Address = { ...address, country: "Bangladesh" };
        const detected = detectDeliveryZone(address);
        if (!detected) throw new ToolError(UNKNOWN_PLACE);
        const now = new Date();
        // $setOnInsert only: someone typing an existing customer's number can't
        // overwrite that customer's stored profile. The delivery address used
        // for this order is the one given in this conversation.
        const doc = await c.customers.findOneAndUpdate(
          { phone: normalizedPhone },
          {
            $setOnInsert: { name, phone: normalizedPhone, address: fullAddress, createdAt: now, ...(email && { email: email.toLowerCase() }) },
            $set: { updatedAt: now },
          },
          { upsert: true, returnDocument: "after" },
        );
        if (!doc) throw new Error("customer upsert returned no document");
        session.customer = { id: doc._id, name, phone: normalizedPhone, address: fullAddress, deliveryZone: detected.zone };
        return {
          data: {
            saved: true,
            name,
            phone: normalizedPhone,
            shipTo: fullAddress,
            deliveryZone: zoneSummary(detected),
            deliveryFee: money((detected.zone === "inside_dhaka" ? config.deliveryFeeInsideDhaka : config.deliveryFeeOutsideDhaka) * 100),
          },
        };
      },
    }),

    defineTool({
      name: "create_order",
      label: "Placing your order",
      description:
        "Place the order (cash on delivery). Only call this after (1) save_customer_details succeeded, (2) you quoted the " +
        "cart with delivery included, and (3) the customer explicitly said yes to that total in their latest message. " +
        "Reserves stock and creates the order.",
      schema: z.object({
        items: lineItems,
        discountCode: z.string().max(40).optional(),
        note: z.string().max(300).optional().describe("Delivery instructions from the customer, if any"),
        customerConfirmed: z.literal(true).describe("Must be true: the customer explicitly confirmed this exact order"),
      }),
      run: async ({ items, discountCode, note }) => {
        const customer = session.customer;
        if (!customer) throw new ToolError("No customer details yet. Collect them and call save_customer_details first.");

        const q = await priceCart(c, items, discountCode, customer.deliveryZone);

        // Reserve stock atomically per SKU; roll back if any SKU sold out meanwhile.
        // (On a replica set / Atlas you could wrap this in a transaction instead.)
        const reserved: OrderItem[] = [];
        const release = () => Promise.all(reserved.map((r) => c.products.updateOne({ sku: r.sku }, { $inc: { stock: r.quantity } })));
        for (const line of q.lines) {
          const res = await c.products.updateOne(
            { sku: line.sku, active: true, stock: { $gte: line.quantity } },
            { $inc: { stock: -line.quantity } },
          );
          if (res.modifiedCount !== 1) {
            await release();
            throw new ToolError(`${line.name} just sold out or dropped below ${line.quantity}. Re-check stock and re-quote.`);
          }
          reserved.push(line);
        }

        const orderNumber = `ORD-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex").toUpperCase()}`;
        const order: Order = {
          orderNumber,
          customerId: customer.id,
          customerName: customer.name,
          phone: customer.phone,
          items: q.lines,
          subtotalCents: q.subtotalCents,
          discount: q.discount,
          deliveryFeeCents: q.deliveryFeeCents ?? 0,
          deliveryZone: customer.deliveryZone,
          totalCents: q.totalCents,
          currency: config.currency,
          paymentMethod: "cash_on_delivery",
          shippingAddress: customer.address,
          ...(note && { note }),
          status: "placed",
          createdAt: new Date(),
        };
        try {
          await c.orders.insertOne(order);
        } catch (err) {
          await release();
          throw err;
        }
        session.orderNumbers.push(orderNumber);
        const view = quoteView(q);
        return {
          data: { orderNumber, status: "placed", paymentMethod: "cash on delivery", ...quoteForModel(q), shipTo: customer.address },
          ui: { type: "order", orderNumber, quote: view, shipTo: customer.address, customerName: customer.name, phone: customer.phone },
        };
      },
    }),

    defineTool({
      name: "get_order_status",
      label: "Looking up your order",
      description:
        "Look up an existing order's status. Requires both the order number and the mobile number it was placed with.",
      schema: z.object({
        orderNumber: z.string().min(5).max(40),
        phone: z.string().min(6).max(30),
      }),
      run: async ({ orderNumber, phone }) => {
        const normalizedPhone = normalizePhone(phone);
        const order = normalizedPhone
          ? await c.orders.findOne({ orderNumber: orderNumber.trim().toUpperCase(), phone: normalizedPhone })
          : null;
        if (!order) throw new ToolError("No order matches that order number and mobile number. Ask the customer to double-check both.");
        return {
          data: {
            orderNumber: order.orderNumber,
            status: order.status,
            placedAt: order.createdAt.toISOString().slice(0, 10),
            items: order.items.map((i) => `${i.quantity} x ${i.name}`),
            total: money(order.totalCents),
            paymentMethod: "cash on delivery",
          },
        };
      },
    }),
  ];

  for (const t of tools) TOOL_LABELS[t.name] = t.label;
  const byName = new Map(tools.map((t) => [t.name, t]));

  const definitions: FunctionDeclaration[] = tools.map((t) => {
    const { $schema, ...schema } = z.toJSONSchema(t.schema) as Record<string, unknown>;
    return { name: t.name, description: t.description, parametersJsonSchema: schema };
  });

  /** Runs a tool call from the model: the tool_result content, whether it's an error, and any UI card. */
  async function execute(name: string, input: unknown): Promise<{ content: string; isError: boolean; ui?: UiPayload }> {
    const tool = byName.get(name);
    if (!tool) return { content: `Unknown tool: ${name}`, isError: true };
    const parsed = tool.schema.safeParse(input);
    if (!parsed.success) return { content: `Invalid input: ${z.prettifyError(parsed.error)}`, isError: true };
    try {
      const result = await (tool.run as (i: unknown) => Promise<ToolResult>)(parsed.data);
      return { content: JSON.stringify(result.data), isError: false, ui: result.ui };
    } catch (err) {
      if (err instanceof ToolError) return { content: err.message, isError: true };
      console.error(`[tool ${name}] failed:`, err);
      return { content: "Internal error while running this tool. Apologize and offer to try again.", isError: true };
    }
  }

  return { definitions, execute };
}
