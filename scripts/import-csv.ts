// Loads the store's catalog from the CSVs into the MongoDB at MONGODB_URI.
// Replaces the products collection; customers, orders and discounts are kept.
// (Not needed in in-memory mode: the server imports the CSVs itself at startup.)
import { importCatalog } from "../src/catalog-import.js";
import { config } from "../src/config.js";
import { connect } from "../src/db.js";

if (!config.mongoUri) {
  console.error("Set MONGODB_URI in .env first. Without it the server runs in-memory and imports the CSVs on startup.");
  process.exit(1);
}
const { client, db, c } = await connect(config.mongoUri);
try {
  const s = await importCatalog(c, config.csvDir, config.storeId);
  console.log(`Imported ${s.items} orderable items (${s.products} products, ${s.inStock} in stock) into "${db.databaseName}".`);
  if (s.skippedNoPrice) console.log(`Skipped ${s.skippedNoPrice} items with no price.`);
} finally {
  await client.close();
}
