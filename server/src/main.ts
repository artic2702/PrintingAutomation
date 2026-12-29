import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { openDatabase } from "./db.ts";
import { UserError } from "./errors.ts";
import { detectKind } from "./filetypes.ts";
import { readBody, send, sendError, sendJson } from "./http.ts";
import { formatPages, parsePages } from "./pages.ts";
import { nameAndSize } from "./papers.ts";
import { Shop } from "./shop.ts";
import { answer, openChat, orderReady, previewAnswers, startChat } from "./chat/chat.ts";

const port = Number(process.env.PORT ?? 8090);
const dataDir = process.env.DATA_DIR ?? "/data";
const converterUrl = process.env.CONVERTER_URL ?? "http://converter:8091";
const agentToken = process.env.AGENT_TOKEN ?? "";
if (agentToken.length < 32) throw new Error("AGENT_TOKEN must have at least 32 characters");
const maxUpload = 25 * 1024 * 1024;
const maxQr = 2 * 1024 * 1024;

await mkdir(join(dataDir, "files"), { recursive: true });
const shop = new Shop(openDatabase(join(dataDir, "shop.db")), 1);

type Agent = { seen: number; testMode: boolean; printers: unknown[] };
let agent: Agent | null = null; // kept in memory: the print program repeats it

const filePath = (id: string) => join(dataDir, "files", `${id}.pdf`);
const qrPath = () => join(dataDir, `qr-${shop.id}`);

async function converter(action: string, value: string, body: Buffer): Promise<Response> {
  const response = await fetch(`${converterUrl}/${action}?value=${encodeURIComponent(value)}`, {
    method: "POST", body: new Uint8Array(body), signal: AbortSignal.timeout(240_000),
  });
  if (response.status === 422) throw new UserError(((await response.json()) as { error: string }).error, 422);
  if (!response.ok) throw new Error(`converter ${action}: ${response.status}`);
  return response;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse((await readBody(req, 100_000)).toString());
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch (error) { if (error instanceof UserError) throw error; }
  throw new UserError("The request is not valid");
}

const digest = (value: string) => createHash("sha256").update(value).digest();
function requireAgent(req: IncomingMessage) {
  const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
  if (!timingSafeEqual(digest(given), digest(agentToken))) throw new UserError("Wrong token", 401);
}

/**
 * There is no login yet, because only this computer can connect. This stops
 * other websites open in the same browser from sending requests here.
 */
function requireLocal(req: IncomingMessage) {
  const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
  const origin = req.headers.origin;
  if (!hosts.includes(req.headers.host ?? "") || (origin && !hosts.some((host) => origin === `http://${host}`))) {
    throw new UserError("Not allowed from here", 403);
  }
}

const statics: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/theme.js": ["theme.js", "text/javascript; charset=utf-8"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/fonts/public-sans-latin.woff2": ["fonts/public-sans-latin.woff2", "font/woff2"],
  "/fonts/public-sans-latin-ext.woff2": ["fonts/public-sans-latin-ext.woff2", "font/woff2"],
};

async function handle(req: IncomingMessage, res: ServerResponse) {
  const { pathname, searchParams } = new URL(req.url ?? "/", "http://localhost");
  if (pathname === "/health") return sendJson(res, 200, { ok: true });
  requireLocal(req);
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("content-security-policy", "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  const route = `${req.method} ${pathname}`;
  let match: RegExpExecArray | null;

  if (req.method === "GET" && statics[pathname]) {
    const [file, type] = statics[pathname];
    return send(res, 200, type, await readFile(join(import.meta.dirname, "../public", file)), { "cache-control": "no-cache" });
  }

  if (pathname.startsWith("/api/agent/")) {
    requireAgent(req);
    if (route === "POST /api/agent/claim") {
      const body = await readJson(req);
      agent = { seen: Date.now(), testMode: body.testMode !== false, printers: Array.isArray(body.printers) ? body.printers.slice(0, 100) : [] };
      shop.testMode = agent.testMode;
      return sendJson(res, 200, { job: shop.claimJob(Date.now(), body.knowsPaper === true) });
    }
    if ((match = /^GET \/api\/agent\/jobs\/(\d+)\/file$/.exec(route))) {
      const order = shop.order(shop.sentJob(Number(match[1])).order_id);
      let pdf = await readFile(filePath(shop.file(order.file_id).id));
      const count = shop.file(order.file_id).page_count;
      const colour = new Set(order.colour_pages ? parsePages(order.colour_pages, count) : []);
      const grey = parsePages(order.pages, count).filter((page) => !colour.has(page));
      if (grey.length) pdf = Buffer.from(await (await converter("grey", formatPages(grey), pdf)).arrayBuffer());
      return send(res, 200, "application/pdf", pdf);
    }
    if ((match = /^POST \/api\/agent\/jobs\/(\d+)\/result$/.exec(route))) {
      const { problem } = await readJson(req);
      if (problem !== null && typeof problem !== "string") throw new UserError("The request is not valid");
      shop.finishJob(Number(match[1]), problem === null ? null : problem.slice(0, 500) || "Unknown printer problem");
      return sendJson(res, 200, { ok: true });
    }
    throw new UserError("Not found", 404);
  }

  if (route === "GET /api/overview") {
    const overview = shop.overview();
    // The agent is silent while it prints, so a long print is not a lost connection.
    const patience = overview.orders.some((o) => o.at_printer) ? 5 * 60_000 : 15_000;
    const connected = agent !== null && Date.now() - agent.seen < patience;
    return sendJson(res, 200, {
      ...overview, settings: shop.settings(), papers: shop.papers().map((paper) => ({ ...paper, words: nameAndSize(paper.name, paper.size) })),
      agent: { connected, testMode: agent?.testMode ?? true, printers: agent?.printers ?? [] },
    });
  }
  if (route === "POST /api/files") {
    let name: string;
    try { name = decodeURIComponent(String(req.headers["x-file-name"] ?? "")); } catch { throw new UserError("The file name is not valid"); }
    name = name.replace(/[\p{Cc}\p{Cf}/\\]/gu, "").slice(-150);
    const data = await readBody(req, maxUpload);
    const converted = await converter("convert", detectKind(name, data), data);
    const id = randomUUID(); // only the PDF is kept, never the original
    await writeFile(filePath(id), Buffer.from(await converted.arrayBuffer()));
    const pageCount = Number(converted.headers.get("x-pages"));
    const colour = converted.headers.get("x-colour-pages") ?? "unknown";
    shop.addFile(id, name, pageCount, Date.now(), colour === "unknown" ? null : colour);
    return sendJson(res, 201, { id, name, pageCount, colourPages: colour === "unknown" ? null : colour });
  }
  if ((match = /^GET \/api\/files\/([0-9a-f-]{36})\/pages\/(\d{1,4})$/.exec(route))) {
    const file = shop.file(match[1]!);
    const page = Number(match[2]);
    if (page < 1 || page > file.page_count) throw new UserError("The page does not exist", 404);
    const image = await converter("page", `${page}`, await readFile(filePath(file.id)));
    return send(res, 200, "image/png", Buffer.from(await image.arrayBuffer()), { "cache-control": "private, max-age=3600" });
  }
  if (route === "POST /api/quote") {
    const { file: _, ...quote } = shop.quote(await readJson(req));
    return sendJson(res, 200, quote);
  }
  if (route === "POST /api/orders") return sendJson(res, 201, shop.createOrder(await readJson(req)));
  if (route === "POST /api/chats") return sendJson(res, 201, startChat(shop, await readJson(req)));
  if ((match = /^GET \/api\/chats\/([0-9a-f-]{36})$/.exec(route))) {
    return sendJson(res, 200, openChat(shop, match[1]!, Number(searchParams.get("after")) || 0));
  }
  if ((match = /^POST \/api\/chats\/([0-9a-f-]{36})\/messages$/.exec(route))) {
    return sendJson(res, 200, answer(shop, match[1]!, await readJson(req)));
  }
  if ((match = /^POST \/api\/orders\/(\d{1,15})\/(paid|paper-in|ready|handed-over|print-again|cancel)$/.exec(route))) {
    const id = Number(match[1]);
    const body = await readJson(req);
    if (match[2] === "paid") shop.markPaid(id);
    else if (match[2] === "paper-in") shop.paperIsIn(id, body.printer);
    else if (match[2] === "ready") orderReady(shop, id);
    else if (match[2] === "handed-over") shop.handOver(id, body.paid === true);
    else if (match[2] === "print-again") shop.printAgain(id);
    else shop.cancel(id);
    return sendJson(res, 200, { ok: true });
  }
  if (route === "POST /api/papers") return sendJson(res, 201, shop.savePaper(await readJson(req)));
  if ((match = /^(PUT|DELETE) \/api\/papers\/(\d{1,15})$/.exec(route))) {
    const id = Number(match[2]);
    if (match[1] === "PUT") return sendJson(res, 200, shop.savePaper(await readJson(req), id));
    shop.removePaper(id);
    return sendJson(res, 200, { ok: true });
  }
  if (route === "PUT /api/settings") {
    shop.saveSettings(await readJson(req));
    return sendJson(res, 200, { ok: true });
  }
  if (route === "POST /api/settings/preview") return sendJson(res, 200, previewAnswers(shop.readSettings(await readJson(req))));
  if (route === "PUT /api/qr") {
    const data = await readBody(req, maxQr);
    const type = data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? "image/png"
      : data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? "image/jpeg" : null;
    if (!type) throw new UserError("The QR picture must be a JPG or PNG file", 415);
    await writeFile(qrPath(), data);
    shop.setQrType(type);
    return sendJson(res, 200, { ok: true });
  }
  if (route === "GET /api/qr") {
    const type = shop.settings().qr_type;
    if (!type) throw new UserError("No QR picture yet", 404);
    return send(res, 200, type, await readFile(qrPath()), { "cache-control": "no-cache" });
  }
  throw new UserError("Not found", 404);
}

async function deleteExpired() {
  for (const id of shop.expiredFiles()) {
    await rm(filePath(id), { force: true });
    shop.fileDeleted(id);
  }
  shop.deleteOldWaitingChats();
}
await deleteExpired();
setInterval(() => deleteExpired().catch(console.error), 10 * 60 * 1000);

createServer((req, res) => handle(req, res).catch((error) => sendError(res, error)))
  .listen(port, () => console.log(`Dashboard: http://localhost:${port}`));
