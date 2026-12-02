// HTTP API for the chat widget. POST /api/chat streams the reply as Server-Sent Events.
// In production it also serves the built React app from web/dist.
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import { ApiError } from "@google/genai";
import { SalesAgent, type AgentEvent } from "./agent.js";
import { config } from "./config.js";
import { openDatabase } from "./database.js";

const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_MESSAGE_CHARS = 2000;

// ---- Per-visitor rate limit (protects the Gemini quota on a public deployment) ----
const rateWindowMs = config.rateLimitWindowMinutes * 60 * 1000;
const hits = new Map<string, number[]>();

function clientIp(req: IncomingMessage): string {
  if (config.trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? "unknown";
}

/** Records a message from this IP; returns seconds to wait if it's over the limit, else 0. */
function rateLimited(ip: string): number {
  if (config.rateLimitMessages <= 0) return 0;
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => t > now - rateWindowMs);
  if (recent.length >= config.rateLimitMessages) {
    hits.set(ip, recent);
    return Math.ceil((recent[0] + rateWindowMs - now) / 1000);
  }
  recent.push(now);
  hits.set(ip, recent);
  return 0;
}

setInterval(() => {
  const cutoff = Date.now() - rateWindowMs;
  for (const [ip, times] of hits) if (!times.some((t) => t > cutoff)) hits.delete(ip);
}, 5 * 60 * 1000).unref();
const WEB_DIST = join(process.cwd(), "web", "dist");

const { c, close, mode } = await openDatabase();

interface Session {
  agent: SalesAgent;
  lastUsed: number;
  busy: boolean;
}
const sessions = new Map<string, Session>();

// Forget idle conversations.
setInterval(() => {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, s] of sessions) if (s.lastUsed < cutoff && !s.busy) sessions.delete(id);
}, 10 * 60 * 1000).unref();

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<any> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 20_000) throw new Error("body too large");
  }
  return JSON.parse(raw || "{}");
}

function friendlyError(err: unknown): string {
  if (!config.geminiApiKey) {
    console.error("No GEMINI_API_KEY in .env. Add it and restart the server.");
    return "The assistant isn't configured yet (missing API key). Please try again later.";
  }
  if (err instanceof ApiError) {
    console.error(`Gemini API error ${err.status}: ${err.message}`);
    if (err.status === 401 || err.status === 403 || (err.status === 400 && /API key/i.test(err.message))) {
      console.error("Gemini authentication failed. Set GEMINI_API_KEY in .env, then restart the server.");
      return "The assistant isn't configured yet. Please try again later.";
    }
    if (err.status === 429) return "We're getting a lot of messages right now. Please try again in a moment.";
    return "Sorry, something went wrong on our side. Please try again.";
  }
  console.error(err);
  return "Sorry, something went wrong on our side. Please try again.";
}

async function handleChat(req: IncomingMessage, res: ServerResponse) {
  let body: { sessionId?: unknown; message?: unknown };
  try {
    body = await readJson(req);
  } catch {
    return json(res, 400, { error: "Invalid JSON" });
  }
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) return json(res, 400, { error: "message is required" });
  const wait = rateLimited(clientIp(req));
  if (wait) {
    res.setHeader("retry-after", String(wait));
    const minutes = Math.ceil(wait / 60);
    return json(res, 429, { error: `You're sending messages very quickly. Please try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` });
  }
  if (message.length > MAX_MESSAGE_CHARS) return json(res, 400, { error: `Messages are limited to ${MAX_MESSAGE_CHARS} characters` });

  const sessionId =
    typeof body.sessionId === "string" && /^[\w-]{8,64}$/.test(body.sessionId) ? body.sessionId : randomUUID();
  let session = sessions.get(sessionId);
  if (!session) {
    session = { agent: new SalesAgent(c), lastUsed: Date.now(), busy: false };
    sessions.set(sessionId, session);
  }
  if (session.busy) return json(res, 409, { error: "Still answering your previous message" });
  session.busy = true;
  session.lastUsed = Date.now();

  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    // Stops nginx and similar proxies from buffering the stream.
    "x-accel-buffering": "no",
  });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send("session", { sessionId });

  try {
    await session.agent.send(message, (e: AgentEvent) => send(e.type, e));
    send("done", {});
  } catch (err) {
    send("error", { message: friendlyError(err) });
  } finally {
    session.busy = false;
    session.lastUsed = Date.now();
    res.end();
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  if (!existsSync(WEB_DIST)) {
    res.writeHead(404, { "content-type": "text/plain" });
    return res.end("API server. In development, open the Vite app (npm run dev). For production, run npm run build first.");
  }
  const urlPath = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  let file = normalize(join(WEB_DIST, urlPath));
  if (!file.startsWith(WEB_DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(WEB_DIST, "index.html");
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
}

const server = createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (req.method === "POST" && path === "/api/chat") return void handleChat(req, res);
  if (req.method === "GET" && path === "/api/health") return json(res, 200, { ok: true, store: config.storeName });
  if (req.method === "GET") return serveStatic(req, res);
  json(res, 404, { error: "Not found" });
});

server.listen(config.port, () => {
  console.log(`${config.storeName} assistant API on http://localhost:${config.port}`);
  console.log(`Database: ${mode}`);
  console.log(`Model: ${config.model}`);
  if (!config.geminiApiKey) console.warn("No GEMINI_API_KEY set: chats will fail. Add the key to .env and restart.");
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    server.close();
    await close();
    process.exit(0);
  });
}
