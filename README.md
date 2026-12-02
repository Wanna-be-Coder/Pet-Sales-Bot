# Pet Shop Support Chat

A friendly customer support chat for an online pet shop in Bangladesh. Customers can ask questions, get product recommendations, and place cash-on-delivery orders. It's a React chat widget backed by a Gemini agent that only quotes prices and stock from the catalog.

## Quick start

```bash
npm install && npm --prefix web install
cp .env.example .env     # add GEMINI_API_KEY (free at aistudio.google.com/apikey)
npm run dev              # API on :3001 + chat app on http://localhost:5173
```

On startup the server loads the pet store's catalog from the CSVs into an in-memory MongoDB, so no database setup is needed. Orders are lost when it restarts.

| Command | What it does |
|---|---|
| `npm run dev` | API server (auto-reload) and the Vite chat app |
| `npm run build` then `npm start` | Production: one server on :3001 serves the API and the built app |
| `npm run chat` | Chat with the agent in the terminal |
| `npm test` | Imports the real CSVs into a throwaway MongoDB and checks every tool (no API key needed) |
| `npm run import` | Loads the catalog into the MongoDB at `MONGODB_URI` (only for a persistent database) |
| `npm run typecheck` | Type-checks the server and the web app |

## Docker

```bash
cp .env.example .env      # set GEMINI_API_KEY
docker compose up -d --build
```

This runs the app on port 3001 with a MongoDB container whose data lives in a volume, so orders survive restarts. The catalog is loaded from the CSVs the first time the database is empty. Behind a reverse proxy, set `APP_BIND=127.0.0.1`, `TRUST_PROXY=true`, and, so the proxy can reach the app as `pawfect-chat:3001`, `PROXY_NETWORK=<its docker network>` with `PROXY_NETWORK_EXTERNAL=true`. Each visitor can send `RATE_LIMIT_MESSAGES` chat messages per `RATE_LIMIT_WINDOW_MINUTES` (default 30 per 10 minutes).

## How it works

```
React chat (web/) ──POST /api/chat──> server.ts ──> SalesAgent ──> Gemini (GEMINI_MODEL)
      ^                                                 │ function calls
      └──── SSE: text deltas, tool activity, cards <── tools.ts ──> MongoDB (products, customers, orders)
```

- **`src/catalog-import.ts`** turns the CSV export into orderable items. It keeps only the configured store's active products, makes one item per active variant (pack size or flavour), uses the sale price while a sale is running, uses available minus reserved stock, picks the primary image, and converts the HTML descriptions to plain text. **`tp_price` (cost) is never read.** Items with a missing or duplicated SKU get a stable generated one (`P-xxxxxxxx` / `V-xxxxxxxx`).
- **`src/agent.ts`** holds the persona and the tool loop. It replies in the customer's language (Bangla, English, or Banglish) and streams text as it's written.
- **`src/tools.ts`** has the 9 tools. Each one validates its input with Zod before touching the database. Some tools also return a UI card that goes to the browser but not to the model.
- **`src/server.ts`** is a plain Node HTTP server. It keeps one agent per browser session (forgotten after 2 idle hours) and returns streamed responses (Server-Sent Events).
- **`web/`** is Vite + React. It has message bubbles, product cards with an "Add to order" button, an order summary card, an order-confirmation card, suggestion chips, and a typing indicator showing what the agent is doing. It supports light and dark mode and works on phones.

| Tool | Purpose |
|---|---|
| `search_products` | Keyword search (English/Bangla) over names and descriptions, grouped by product with each option's SKU, price and stock |
| `get_product` | Full description and all options of a product |
| `show_products` | Shows product cards in the chat |
| `check_stock` | Availability for given quantities |
| `list_offerable_discounts` | Promo codes the agent may offer (the `discounts` collection, empty by default) |
| `quote` | Exact cart pricing including the delivery charge (shown as a summary card) |
| `save_customer_details` | Name, Bangladeshi mobile number (validated and normalized), optional email, delivery address |
| `create_order` | Reserves stock and creates a cash-on-delivery order with status `placed` |
| `get_order_status` | Order lookup; needs both the order number and the mobile number used for the order |

## Guardrails (enforced in code)

- **The code does all the pricing.** Prices, delivery charges and totals are calculated from the database. The model can't change them.
- **Orders need confirmation and customer details.** `create_order` refuses to run without customer details saved in *this* conversation and `customerConfirmed: true`. The prompt tells the agent to set that only after the customer agrees to the quoted total.
- **Stock is reserved atomically**, and reservations are rolled back if any item sells out mid-order.
- **Profiles can't be hijacked.** Entering someone else's phone number doesn't overwrite their stored profile.
- **Order lookups need the matching phone number**, and no tool lists other customers' data.
- **Promo codes must exist, be active, and meet their minimum spend.** `MAX_DISCOUNT_PERCENT` caps every discount.
- **The model never sees cost prices.**

## Things to set or decide

- **Delivery charges** (`DELIVERY_FEE_INSIDE_DHAKA` / `_OUTSIDE_DHAKA`) are placeholders. `src/delivery.ts` detects the zone from the whole address: Dhaka city areas are inside, and other districts plus suburbs (Savar, Keraniganj, Gazipur, Narayanganj…) are outside. Move names between its lists to change that.
- **Store name:** set `STORE_NAME`.
- **Policies:** the agent doesn't know delivery times or the return policy, so it says the team will confirm. Add those facts to the system prompt in `src/agent.ts` to let it answer.
- **Categories:** the CSVs have category IDs but no names, so search uses product names and descriptions. Adding a categories CSV would allow browsing by category.
- **Persistence:** set `MONGODB_URI` and run `npm run import` to keep orders. Chat history is still in memory.
- **Other stores:** set `STORE_ID` to another store from the export (for example `9d107c55-…` for the spice shop) and adjust the persona in `src/agent.ts`.
