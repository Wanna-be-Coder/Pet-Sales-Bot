import "dotenv/config";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
}

export const config = {
  /** Leave unset to run on an in-memory MongoDB that is loaded from the CSVs at startup. */
  mongoUri: process.env.MONGODB_URI || undefined,
  mongoDb: process.env.MONGODB_DB ?? "store",
  /** Which store in the CSV export this assistant sells for (default: the pet store). */
  storeId: process.env.STORE_ID ?? "dd6f5e3d-cda5-47bd-a094-943d5e75cc30",
  storeName: process.env.STORE_NAME ?? "Pet Shop",
  csvDir: process.env.CSV_DIR ?? ".",
  currency: "BDT",
  /** Delivery charges in taka. Placeholders: set your real rates in .env. */
  deliveryFeeInsideDhaka: num("DELIVERY_FEE_INSIDE_DHAKA", 60),
  deliveryFeeOutsideDhaka: num("DELIVERY_FEE_OUTSIDE_DHAKA", 120),
  maxDiscountPercent: Math.min(Math.max(num("MAX_DISCOUNT_PERCENT", 20), 0), 100),
  port: num("PORT", 3001),
  geminiApiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || undefined,
  /** Any Gemini model that supports function calling. */
  model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
};
