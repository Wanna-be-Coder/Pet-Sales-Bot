import { MongoMemoryServer } from "mongodb-memory-server";
import { importCatalog } from "./catalog-import.js";
import { config } from "./config.js";
import { connect, type Collections } from "./db.js";

/**
 * Opens the database. With MONGODB_URI set it uses that server (load the catalog
 * once with `npm run import`). Without it, it starts an in-memory MongoDB and loads
 * the catalog from the CSVs, so orders last only until the process exits.
 */
export async function openDatabase(): Promise<{ c: Collections; close: () => Promise<void>; mode: string }> {
  if (config.mongoUri) {
    const { client, c } = await connect(config.mongoUri);
    let count = await c.products.estimatedDocumentCount();
    // First start against an empty database (e.g. a new Docker volume): load the catalog.
    // Later starts keep the products as they are (stock changes from orders persist);
    // run `npm run import` to reload them from the CSVs.
    if (count === 0) {
      const stats = await importCatalog(c, config.csvDir, config.storeId);
      console.log(`Empty database: imported ${stats.items} orderable items from the CSVs.`);
      count = stats.items;
    }
    const where = config.mongoUri.replace(/\/\/[^@/]*@/, "//***@"); // hide credentials in logs
    return { c, close: () => client.close(), mode: `MongoDB at ${where} (${count} items)` };
  }

  const mongod = await MongoMemoryServer.create();
  const { client, c } = await connect(mongod.getUri());
  const stats = await importCatalog(c, config.csvDir, config.storeId);
  return {
    c,
    close: async () => {
      await client.close();
      await mongod.stop();
    },
    mode: `in-memory MongoDB (${stats.products} products, ${stats.items} orderable items, ${stats.inStock} in stock; orders reset on restart)`,
  };
}
