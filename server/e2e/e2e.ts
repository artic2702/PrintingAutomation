// Checks the whole system on this computer. Start everything with start.ps1
// first, in test mode. It uses no paper, but it adds test orders.
// Run: node server/e2e/e2e.ts FOLDER   (with notes.pdf of 12 pages, assignment.docx, photo.jpg)
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const base = "http://localhost:8090";
const samples = process.argv[2]!;
const output = join(import.meta.dirname, "../../test-output");

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<any> {
  const response = await fetch(base + path, { method, headers, body: Buffer.isBuffer(body) ? new Uint8Array(body) : body === undefined ? null : JSON.stringify(body) });
  const result: any = await response.json();
  return response.ok ? result : { status: response.status, ...result };
}
const upload = (name: string, data = readFileSync(join(samples, name))) => call("POST", "/api/files", data, { "x-file-name": name });
const find = async (id: number) => (await call("GET", "/api/overview")).orders.find((o: any) => o.id === id);
async function waitFor(id: number, state: string) {
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) {
    const order = await find(id);
    if (order.state === state) return order;
    if (order.state === "hold" && state !== "hold") throw new Error(`order ${id} on hold: ${order.problem}`);
  }
  throw new Error(`order ${id} did not become ${state}`);
}
const savedFiles = (id: number) => existsSync(output)
  ? readdirSync(output).filter((d) => d.startsWith(`order-${id}-print-`)).flatMap((d) => readdirSync(join(output, d)).map((f) => join(d, f))) : [];

const start = await call("GET", "/api/overview");
assert.ok(start.agent.connected && start.agent.testMode, "the print program must run in test mode");
const old = start.settings;
const settings = {
  name: old.name, bwPrice: 2, colourPrice: 10, trustedLimit: 100,
  bwPrinter: "OneNote (Desktop)", bwTwoSided: false, colourPrinter: "Microsoft Print to PDF", colourTwoSided: false,
};
await call("PUT", "/api/settings", settings);
try {
  for (const [name, pages, extra, rupees, parts] of [
    ["notes.pdf", 12, { pages: "1-10", colourPages: "3,7-8" }, 44, 5],
    ["assignment.docx", 1, { copies: 2 }, 4, 1],
    ["photo.jpg", 1, { colourPages: "1" }, 10, 1],
  ] as const) {
    const file = await upload(name);
    assert.equal(file.pageCount, pages, JSON.stringify(file));
    const preview = await fetch(`${base}/api/files/${file.id}/pages/1`);
    assert.equal(preview.headers.get("content-type"), "image/png");
    const order = await call("POST", "/api/orders", { fileId: file.id, customer: `Test ${name}`, copies: 1, ...extra });
    assert.equal(order.total, rupees * 100);
    assert.equal(order.state, "waiting");
    assert.deepEqual(savedFiles(order.id), [], "nothing may print before payment");
    await call("POST", `/api/orders/${order.id}/paid`, {});
    await waitFor(order.id, "ready");
    assert.equal(savedFiles(order.id).length, parts);
    await call("POST", `/api/orders/${order.id}/handed-over`, {});
    assert.equal((await find(order.id)).state, "completed");
    console.log(`ok  ${name}: uploaded, previewed, priced Rs ${rupees}, paid, printed to ${parts} file(s), completed (order ${order.id})`);
  }

  const trusted = await call("POST", "/api/orders", { fileId: (await upload("photo.jpg")).id, customer: "Test trusted", copies: 10, colourPages: "1", trusted: true });
  assert.equal(trusted.total, 10000);
  assert.equal(trusted.state, "printing");
  await waitFor(trusted.id, "ready");
  assert.equal((await call("POST", `/api/orders/${trusted.id}/handed-over`, {})).status, 409);
  await call("POST", `/api/orders/${trusted.id}/handed-over`, { paid: true });
  console.log("ok  trusted student at exactly Rs 100: printed first, cannot be handed over unpaid");

  const over = await call("POST", "/api/orders", { fileId: (await upload("photo.jpg")).id, customer: "Test over limit", copies: 11, colourPages: "1", trusted: true });
  assert.equal(over.state, "waiting");
  await call("POST", `/api/orders/${over.id}/cancel`, {});
  console.log("ok  trusted student at Rs 110: must pay first");

  await call("PUT", "/api/settings", { ...settings, bwPrinter: "Broken printer" });
  const broken = await call("POST", "/api/orders", { fileId: (await upload("assignment.docx")).id, customer: "Test broken printer", copies: 1 });
  await call("POST", `/api/orders/${broken.id}/paid`, {});
  console.log("ok  missing printer, on hold:", (await waitFor(broken.id, "hold")).problem);
  await call("PUT", "/api/settings", settings);
  await call("POST", `/api/orders/${broken.id}/print-again`, {});
  await waitFor(broken.id, "ready");
  console.log("ok  printed again after the printer was fixed");

  for (const [name, data] of [["virus.pdf", Buffer.from("MZ")], ["a.exe", Buffer.from("MZ")], ["big.pdf", Buffer.alloc(26 * 1024 * 1024)]] as const) {
    const refused = await upload(name, data);
    assert.ok(refused.status >= 400 && refused.status < 500, JSON.stringify(refused));
    console.log(`ok  ${name} refused: ${refused.error}`);
  }
  assert.equal((await call("POST", "/api/agent/claim", {})).status, 401);
  assert.equal((await call("POST", `/api/orders/${broken.id}/cancel`, {}, { origin: "http://evil.example" })).status, 403);
  console.log("ok  wrong token and other websites are refused");
} finally {
  await call("PUT", "/api/settings", {
    name: old.name, bwPrice: old.bw_price / 100, colourPrice: old.colour_price / 100, trustedLimit: old.trusted_limit / 100,
    bwPrinter: old.bw_printer, bwTwoSided: !!old.bw_two_sided, colourPrinter: old.colour_printer, colourTwoSided: !!old.colour_two_sided,
  });
}
