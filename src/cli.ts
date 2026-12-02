import { ApiError } from "@google/genai";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { SalesAgent } from "./agent.js";
import { config } from "./config.js";
import { openDatabase } from "./database.js";

const { c, close, mode } = await openDatabase();
const agent = new SalesAgent(c);
const rl = createInterface({ input: stdin, output: stdout });

console.log(`${config.storeName} assistant (${mode}). Type "exit" to quit.\n`);

try {
  while (true) {
    const text = (await rl.question("You: ")).trim();
    if (!text) continue;
    if (text.toLowerCase() === "exit") break;
    stdout.write("\nAssistant: ");
    try {
      await agent.send(text, (e) => {
        if (e.type === "text") stdout.write(e.delta);
        else if (e.type === "tool") stdout.write(`\n  (${e.label}...)\n`);
        else if (e.type === "ui" && e.ui.type === "products") {
          for (const p of e.ui.products) stdout.write(`  [card] ${p.sku}  ${p.name}${p.variant ? ` (${p.variant})` : ""}  ${p.price}\n`);
        }
      });
      stdout.write("\n\n");
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403 || /API key/i.test(err.message))) {
        console.error("Gemini authentication failed. Set GEMINI_API_KEY in .env.");
        break;
      } else if (err instanceof ApiError && err.status === 429) {
        console.error("Rate limited by the API. Wait a moment and try again.\n");
      } else if (err instanceof ApiError) {
        console.error(`API error ${err.status}: ${err.message}\n`);
      } else {
        throw err;
      }
    }
  }
} finally {
  rl.close();
  await close();
}
