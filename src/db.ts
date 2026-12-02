import { MongoClient, type Collection, type Db, type ObjectId } from "mongodb";
import { config } from "./config.js";

// ---- Document shapes ------------------------------------------------------
// Money is stored as integer poisha (1 taka = 100 poisha) to avoid rounding.

/**
 * One sellable item: a simple product, or one variant of a product
 * (e.g. "Royal Canin Kitten - 2KG"). Variants of the same product share `productId`.
 */
export interface Product {
  _id?: ObjectId;
  /** Unique key the agent orders by: the store's SKU, or a generated one if missing/duplicated. */
  sku: string;
  productId: string;
  variantId?: string;
  productName: string;
  variantName?: string;
  /** productName plus variant, for display. */
  name: string;
  description: string;
  shortDescription?: string;
  categoryIds: string[];
  /** What the customer pays now (the sale price when there is one). */
  priceCents: number;
  /** The regular price, set only when the item is on sale. */
  regularPriceCents?: number;
  stock: number;
  active: boolean;
  featured: boolean;
  freeDelivery: boolean;
  imageUrl?: string;
  attributes?: Record<string, string>;
}

export interface Address {
  /** House, road, area: the full street address as the customer wrote it. */
  line1: string;
  area?: string;
  city: string;
  postalCode?: string;
  country: string;
}

export interface Customer {
  _id?: ObjectId;
  name: string;
  /** Normalised Bangladeshi mobile number, e.g. 01712345678. Unique. */
  phone: string;
  email?: string;
  address: Address;
  createdAt: Date;
  updatedAt: Date;
}

export interface Discount {
  _id?: ObjectId;
  code: string;
  description: string;
  percentOff: number;
  minSubtotalCents?: number;
  active: boolean;
  expiresAt?: Date;
  /** true = the agent may proactively offer it; false = only if the customer brings the code */
  agentMayOffer: boolean;
}

export interface OrderItem {
  sku: string;
  name: string;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
}

export type OrderStatus = "placed" | "confirmed" | "shipped" | "delivered" | "cancelled";

export interface Order {
  _id?: ObjectId;
  orderNumber: string;
  customerId: ObjectId;
  customerName: string;
  phone: string;
  items: OrderItem[];
  subtotalCents: number;
  discount: { code: string; percentOff: number; amountCents: number } | null;
  deliveryFeeCents: number;
  deliveryZone: "inside_dhaka" | "outside_dhaka";
  totalCents: number;
  currency: string;
  paymentMethod: "cash_on_delivery";
  shippingAddress: Address;
  note?: string;
  status: OrderStatus;
  createdAt: Date;
}

export interface Collections {
  products: Collection<Product>;
  customers: Collection<Customer>;
  discounts: Collection<Discount>;
  orders: Collection<Order>;
}

export function collections(db: Db): Collections {
  return {
    products: db.collection<Product>("products"),
    customers: db.collection<Customer>("customers"),
    discounts: db.collection<Discount>("discounts"),
    orders: db.collection<Order>("orders"),
  };
}

export async function ensureIndexes(c: Collections): Promise<void> {
  await Promise.all([
    c.products.createIndex({ sku: 1 }, { unique: true }),
    c.products.createIndex({ productId: 1 }),
    c.customers.createIndex({ phone: 1 }, { unique: true }),
    c.discounts.createIndex({ code: 1 }, { unique: true }),
    c.orders.createIndex({ orderNumber: 1 }, { unique: true }),
  ]);
}

export async function connect(uri: string, dbName = config.mongoDb) {
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(dbName);
  return { client, db, c: collections(db) };
}
