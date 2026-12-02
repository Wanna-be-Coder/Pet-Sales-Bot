// Imports the real CSVs into a throwaway in-memory MongoDB and exercises every tool.
// No API key needed.
import assert from "node:assert/strict";
import { MongoMemoryServer } from "mongodb-memory-server";
import { htmlToText, importCatalog } from "../src/catalog-import.js";
import { config } from "../src/config.js";
import { connect, type Product } from "../src/db.js";
import { detectDeliveryZone } from "../src/delivery.js";
import { createTools, normalizePhone, type SessionState } from "../src/tools.js";

const mongod = await MongoMemoryServer.create();
const { client, c } = await connect(mongod.getUri(), "test");
let passed = 0;

async function check(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

try {
  const stats = await importCatalog(c, config.csvDir, config.storeId);
  const session: SessionState = { orderNumbers: [] };
  const { definitions, execute } = createTools(c, session);
  const call = async (name: string, input: unknown) => {
    const r = await execute(name, input);
    return { ...r, data: r.isError ? undefined : JSON.parse(r.content) };
  };

  // Fixtures picked from the data, so the tests survive catalog updates.
  const inStock = (await c.products.find({ stock: { $gte: 5 }, freeDelivery: false }).sort({ sku: 1 }).limit(2).toArray()) as Product[];
  const [itemA, itemB] = inStock;
  const soldOut = (await c.products.findOne({ stock: 0 }))!;
  const variantItem = (await c.products.findOne({ variantId: { $exists: true }, stock: { $gt: 0 } }))!;
  assert.ok(itemA && itemB && soldOut && variantItem, "catalog is missing fixture data");

  await check("import: only the configured store's active products, cost price never stored", async () => {
    assert.ok(stats.items > 300, `expected the pet catalog, got ${stats.items} items`);
    assert.equal(await c.products.countDocuments({ tp_price: { $exists: true } } as any), 0);
    const skus = await c.products.distinct("sku");
    assert.equal(skus.length, stats.items, "SKUs must be unique");
    assert.equal(await c.products.countDocuments({ description: /<\w+[^>]*>/ }), 0, "descriptions should be plain text");
  });

  await check("htmlToText strips tags and decodes entities", () => {
    assert.equal(htmlToText("<p>Tuna &amp; chicken</p><ul><li>70g</li></ul>&nbsp;"), "Tuna & chicken\n- 70g");
  });

  await check("normalizePhone accepts local, +880 and Bangla-digit numbers", () => {
    assert.equal(normalizePhone("01712-345 678"), "01712345678");
    assert.equal(normalizePhone("+8801712345678"), "01712345678");
    assert.equal(normalizePhone("০১৭১২৩৪৫৬৭৮"), "01712345678");
    assert.equal(normalizePhone("12345"), null);
    assert.equal(normalizePhone("01212345678"), null);
  });

  await check("delivery zone detection", () => {
    const zone = (a: { city?: string; area?: string; line1?: string }) => detectDeliveryZone(a)?.zone ?? null;
    const IN = "inside_dhaka", OUT = "outside_dhaka";
    // Inside Dhaka city
    assert.equal(zone({ city: "Dhaka" }), IN);
    assert.equal(zone({ city: "ঢাকা" }), IN);
    assert.equal(zone({ city: "dhaka" }), IN);
    assert.equal(zone({ city: "Mirpur" }), IN);
    assert.equal(zone({ city: "Uttara Sector 7" }), IN);
    assert.equal(zone({ area: "Dhanmondi", city: "Dhaka" }), IN);
    assert.equal(zone({ line1: "House 5, Road 11, Banani" }), IN);
    assert.equal(zone({ area: "মিরপুর ১০", city: "ঢাকা" }), IN);
    assert.equal(zone({ city: "Mohammadpur, Dhaka-1207" }), IN);
    // Suburbs count as outside, even when the customer writes "Dhaka"
    assert.equal(zone({ area: "Savar", city: "Dhaka" }), OUT);
    assert.equal(zone({ city: "Dhaka", line1: "Hemayetpur bus stand, Savar" }), OUT);
    assert.equal(zone({ city: "Gazipur" }), OUT);
    assert.equal(zone({ city: "Narayanganj" }), OUT);
    assert.equal(zone({ area: "Keraniganj", city: "Dhaka" }), OUT);
    // Other districts, including ones sharing an area name with Dhaka
    assert.equal(zone({ city: "Chattogram" }), OUT);
    assert.equal(zone({ city: "Chittagong" }), OUT);
    assert.equal(zone({ city: "চট্টগ্রাম" }), OUT);
    assert.equal(zone({ area: "Mirpur", city: "Kushtia" }), OUT);
    assert.equal(zone({ city: "Cox's Bazar" }), OUT);
    // Whole words only: "Bandarban" is not a Dhaka area, "Dhakai" is not Dhaka
    assert.equal(zone({ city: "Bandarban" }), OUT);
    assert.equal(zone({ city: "Dhakai Para" }), null);
    // Unknown places aren't guessed
    assert.equal(zone({ city: "Somewhere" }), null);
    assert.deepEqual(detectDeliveryZone({ area: "Mirpur 10", city: "Dhaka" }), { zone: IN, matched: "dhaka", field: "city" });
  });

  await check("tool definitions are valid JSON Schema objects", () => {
    assert.equal(definitions.length, 9);
    for (const d of definitions) assert.equal((d.parametersJsonSchema as { type?: string }).type, "object");
  });

  await check("search groups variants under their product and ranks name matches", async () => {
    const r = await call("search_products", { query: "kitten" });
    assert.ok(r.data.count > 0);
    for (const p of r.data.products) for (const o of p.options) assert.equal(o.inStock, true);
    const v = await call("search_products", { query: variantItem.productName.split(/\s+/).slice(0, 3).join(" ") });
    const group = v.data.products.find((p: any) => p.product === variantItem.productName);
    assert.ok(group, "variant product should be found by its name");
    assert.ok(group.options.some((o: any) => o.sku === variantItem.sku && o.variant === variantItem.variantName));
  });

  await check("search hides out-of-stock unless asked, and falls back to partial matches", async () => {
    const q = soldOut.productName;
    const hidden = await call("search_products", { query: q });
    assert.ok(!JSON.stringify(hidden.data).includes(`"${soldOut.sku}"`));
    const shown = await call("search_products", { query: q, inStockOnly: false, limit: 15 });
    assert.ok(JSON.stringify(shown.data).includes(`"${soldOut.sku}"`));
    const partial = await call("search_products", { query: "kitten zzzunicornzzz" });
    assert.ok(partial.data.count > 0 && partial.data.note);
  });

  await check("search treats regex characters literally and filters by taka price", async () => {
    assert.equal((await call("search_products", { query: ".*" })).data.count, 0);
    const cheap = await call("search_products", { maxPriceTaka: 100, limit: 15 });
    for (const p of cheap.data.products) for (const o of p.options) assert.ok(Number(o.price.replace(/[৳,]/g, "")) <= 100);
  });

  await check("get_product lists sibling options; unknown SKU errors", async () => {
    const r = await call("get_product", { sku: variantItem.sku });
    assert.ok(r.data.options.length >= 1);
    assert.equal(typeof r.data.description, "string");
    assert.equal((await call("get_product", { sku: "NOPE" })).isError, true);
  });

  await check("show_products returns UI cards with images and flags unknown SKUs", async () => {
    const r = await call("show_products", { skus: [itemA.sku, "NOPE"] });
    assert.deepEqual(r.data.shown, [itemA.sku]);
    assert.deepEqual(r.data.unknownSkus, ["NOPE"]);
    assert.equal(r.ui?.type, "products");
    assert.ok(r.ui?.type === "products" && r.ui.products[0].imageUrl?.startsWith("https://"));
  });

  await check("check_stock", async () => {
    const r = await call("check_stock", { items: [{ sku: soldOut.sku, quantity: 1 }, { sku: itemA.sku, quantity: 1 }] });
    assert.equal(r.data[0].available, false);
    assert.equal(r.data[1].available, true);
  });

  await check("quote: totals in code, delivery by city, out-of-stock rejected", async () => {
    const items = [{ sku: itemA.sku, quantity: 2 }, { sku: itemB.sku, quantity: 1 }];
    const subtotal = itemA.priceCents * 2 + itemB.priceCents;
    const noCity = await call("quote", { items });
    assert.equal(noCity.data.totalCents, subtotal);
    assert.equal(noCity.data.deliveryFee, null);
    assert.match(noCity.data.note, /excludes delivery/);
    const dhaka = await call("quote", { items, city: "Dhaka" });
    assert.equal(dhaka.data.totalCents, subtotal + config.deliveryFeeInsideDhaka * 100);
    const ctg = await call("quote", { items, city: "Chattogram" });
    assert.equal(ctg.data.totalCents, subtotal + config.deliveryFeeOutsideDhaka * 100);
    assert.equal(ctg.data.deliveryZone, "Outside Dhaka");
    const savar = await call("quote", { items, city: "Dhaka", area: "Savar" });
    assert.equal(savar.data.totalCents, subtotal + config.deliveryFeeOutsideDhaka * 100);
    const mirpur = await call("quote", { items, city: "Mirpur" });
    assert.equal(mirpur.data.deliveryZone, "Inside Dhaka");
    const unknown = await call("quote", { items, city: "Somewhere" });
    assert.equal(unknown.data.deliveryFee, null);
    assert.match(unknown.data.note, /inside or outside Dhaka/);
    assert.match((await call("quote", { items: [{ sku: soldOut.sku, quantity: 1 }] })).content, /out of stock/);
    assert.match((await call("quote", { items, discountCode: "FREE100" })).content, /not valid/);
  });

  await check("discount codes: only offerable ones listed, MAX_DISCOUNT_PERCENT enforced", async () => {
    assert.deepEqual((await call("list_offerable_discounts", {})).data, []);
    await c.discounts.insertMany([
      { code: "WELCOME10", description: "10% off", percentOff: 10, active: true, agentMayOffer: true },
      { code: "VIP50", description: "VIP", percentOff: 50, active: true, agentMayOffer: false },
    ]);
    assert.deepEqual((await call("list_offerable_discounts", {})).data.map((d: any) => d.code), ["WELCOME10"]);
    const q = await call("quote", { items: [{ sku: itemA.sku, quantity: 1 }], discountCode: "vip50" });
    assert.equal(q.data.discount.percentOff, config.maxDiscountPercent);
  });

  await check("duplicate SKUs are merged for stock checks", async () => {
    const r = await call("quote", { items: [{ sku: itemA.sku, quantity: itemA.stock }, { sku: itemA.sku, quantity: 1 }] });
    assert.match(r.content, new RegExp(`only ${itemA.stock} in stock`));
  });

  await check("invalid input is rejected by the schema", async () => {
    assert.equal((await call("quote", { items: [{ sku: itemA.sku, quantity: -1 }] })).isError, true);
    assert.equal((await call("create_order", { items: [{ sku: itemA.sku, quantity: 1 }], customerConfirmed: false })).isError, true);
  });

  await check("create_order requires customer details first", async () => {
    const r = await call("create_order", { items: [{ sku: itemA.sku, quantity: 1 }], customerConfirmed: true });
    assert.match(r.content, /save_customer_details/);
  });

  const address = { line1: "House 12, Road 5, Block C", area: "Mirpur", city: "Dhaka" };

  await check("save_customer_details validates phone and never overwrites an existing profile", async () => {
    assert.match((await call("save_customer_details", { name: "Rahim", phone: "0123456", address })).content, /not a valid/);
    const vague = await call("save_customer_details", { name: "Rahim", phone: "01712345678", address: { line1: "House 1", city: "Somewhere" } });
    assert.match(vague.content, /inside or outside Dhaka/);
    assert.equal(await c.customers.countDocuments(), 0);
    await call("save_customer_details", { name: "Rahim", phone: "01712345678", address });
    await call("save_customer_details", { name: "Mallory", phone: "+880 1712-345678", address: { ...address, line1: "Somewhere else" } });
    const doc = await c.customers.findOne({ phone: "01712345678" });
    assert.equal(doc?.name, "Rahim");
    assert.equal(doc?.address.line1, address.line1);
    assert.equal(await c.customers.countDocuments(), 1);
    // ...but this conversation's order ships to the address given in it.
    assert.equal(session.customer?.address.line1, "Somewhere else");
    await call("save_customer_details", { name: "Rahim", phone: "01712345678", address });
  });

  let orderNumber = "";
  await check("create_order reserves stock and stores a cash-on-delivery order with delivery fee", async () => {
    const before = itemA.stock;
    const r = await call("create_order", { items: [{ sku: itemA.sku, quantity: 2 }], note: "Call before coming", customerConfirmed: true });
    assert.equal(r.isError, false, r.content);
    orderNumber = r.data.orderNumber;
    assert.match(orderNumber, /^ORD-\d{8}-[0-9A-F]{6}$/);
    assert.equal(r.data.totalCents, itemA.priceCents * 2 + config.deliveryFeeInsideDhaka * 100);
    assert.equal((await c.products.findOne({ sku: itemA.sku }))?.stock, before - 2);
    const order = await c.orders.findOne({ orderNumber });
    assert.equal(order?.status, "placed");
    assert.equal(order?.deliveryZone, "inside_dhaka");
    assert.equal(order?.paymentMethod, "cash_on_delivery");
    assert.equal(order?.phone, "01712345678");
    assert.equal(r.ui?.type, "order");
  });

  await check("get_order_status needs the matching phone number", async () => {
    const ok = await call("get_order_status", { orderNumber: orderNumber.toLowerCase(), phone: "01712 345678" });
    assert.equal(ok.data.status, "placed");
    assert.equal((await call("get_order_status", { orderNumber, phone: "01812345678" })).isError, true);
  });

  await check("failed reservation rolls back earlier SKUs", async () => {
    const before = (await c.products.findOne({ sku: itemB.sku }))!.stock;
    const realUpdateOne = c.products.updateOne.bind(c.products);
    let sabotaged = false;
    (c.products as any).updateOne = async (filter: any, update: any) => {
      if (!sabotaged && filter.sku === itemA.sku) { sabotaged = true; await realUpdateOne({ sku: itemA.sku }, { $set: { stock: 0 } }); }
      return realUpdateOne(filter, update);
    };
    const r = await call("create_order", { items: [{ sku: itemB.sku, quantity: 1 }, { sku: itemA.sku, quantity: 1 }], customerConfirmed: true });
    (c.products as any).updateOne = realUpdateOne;
    assert.equal(r.isError, true);
    assert.match(r.content, /sold out/);
    assert.equal((await c.products.findOne({ sku: itemB.sku }))!.stock, before);
    assert.equal(await c.orders.countDocuments(), 1);
  });

  console.log(`\n${passed} checks passed.`);
} finally {
  await client.close();
  await mongod.stop();
}
