// Checks the whole system on this computer. Start everything with start.ps1
// first, in test mode. It uses no paper, but it adds test orders.
// Run: node server/e2e/e2e.ts FOLDER
// The folder needs notes.pdf (12 pages), assignment.docx, photo.jpg, and "Lab record.pdf":
// 10 pages with something grey on each, and red as well on pages 3, 7 and 8. "Colour cover.pdf" is
// the same, with red on page 1 too.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const base = process.env.E2E_URL ?? "http://localhost:8090";
const samples = process.argv[2]!;
const output = process.env.E2E_OUTPUT ?? join(import.meta.dirname, "../../test-output");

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
    assert.equal((await call("POST", `/api/orders/${order.id}/handed-over`, {})).status, 409); // the prints are not checked yet
    await call("POST", `/api/orders/${order.id}/ready`, {});
    assert.equal((await call("POST", `/api/orders/${order.id}/ready`, {})).status, 409);
    await call("POST", `/api/orders/${order.id}/handed-over`, {});
    assert.equal((await find(order.id)).state, "completed");
    console.log(`ok  ${name}: uploaded, previewed, priced Rs ${rupees}, paid, printed to ${parts} file(s), completed (order ${order.id})`);
  }

  // From a student's taps to pages: each printed part must be all colour or all grey. "type:" is typed.
  const chatOrder = async (text: string, steps: (string | RegExp)[], parts: [string, number, boolean][], name = "Lab record.pdf", found = "3,7-8") => {
    const file = await upload(name);
    assert.equal(file.colourPages, found);
    const chat = await call("POST", "/api/chats", { fileId: file.id, customer: "Test chat", text });
    assert.ok(chat.replies, JSON.stringify(chat));
    let reply = chat.replies[0];
    for (const step of steps) {
      if (step instanceof RegExp) { assert.match(reply.text, step); continue; }
      const button = [...reply.buttons, ...(reply.list?.rows ?? [])].find((b: any) => b.title === step);
      assert.ok(button || step.startsWith("type:"), `no "${step}" in: ${JSON.stringify(reply)}`);
      reply = (await call("POST", `/api/chats/${chat.id}/messages`, button ? { button: button.id } : { text: step.slice(5) })).replies[0];
    }
    const id = Number(/order #(\d+)/i.exec(reply.text)![1]);
    assert.equal((await find(id)).state, "waiting");
    assert.deepEqual(savedFiles(id), []);
    await call("POST", `/api/orders/${id}/paid`, {});
    await waitFor(id, "ready");
    const said = async () => (await call("GET", `/api/chats/${chat.id}`)).messages.filter((m: any) => m.sender === "shop" && /ready/.test(m.body.text)).map((m: any) => m.body.text);
    assert.deepEqual(await said(), []);
    const status = (await call("POST", `/api/chats/${chat.id}/messages`, { text: "kab milega" })).replies[0].text;
    assert.match(status, /being prepared/);
    await call("POST", `/api/orders/${id}/ready`, {});
    assert.equal((await call("POST", `/api/orders/${id}/ready`, {})).status, 409);
    assert.deepEqual(await said(), [`Your order #${id} is ready. Please collect it from ${old.name}.`]);
    const saved = savedFiles(id).sort();
    assert.equal(saved.length, parts.length);
    for (const [i, path] of saved.entries()) {
      const [name, pages, colour] = parts[i]!;
      const seen = await upload("part.pdf", readFileSync(join(output, path)));
      assert.deepEqual([seen.pageCount, seen.colourPages], [pages, colour ? (pages === 1 ? "1" : `1-${pages}`) : ""], `${name} of order ${id}`);
    }
    await call("POST", `/api/orders/${id}/handed-over`, {});
    console.log(`ok  chat ${JSON.stringify(text)} ${steps.filter((s) => typeof s === "string").join(" > ")}: ${parts.map((p) => p[0]).join(", ")} (order ${id})`);
  };
  const pay = ["1 copy", "Yes, correct"];
  await chatOrder("print me the pdf coloured 20 pages", [/has 10 pages\.\nPages 3 and 7-8 have colour\.\nAll black and white: ₹20\nAll colour: ₹100/, "Customize",
    "type:print me the pdf coloured 20 pages", /only 10 pages, not 20/, "type:3 and 7 to 8 colour, dont print 4-6 and 10", /What about pages 1-2 and 9/, "Black and white", ...pay, "Pay at counter"],
    [["1-2 grey", 2, false], ["3 and 7-8 colour", 3, true], ["9 grey", 1, false]]);
  await chatOrder("", ["Customize", "Colour pages only", "1 copy", /Total: ₹44/, "Yes, correct", "UPI QR"],
    [["1-2 grey", 2, false], ["3 colour", 1, true], ["4-6 grey", 3, false], ["7-8 colour", 2, true], ["9-10 grey", 2, false]]);
  await chatOrder("", ["Customize", "type:print me all the pages and front page should be coloured", /Colour: page 1\nBlack and white: pages 2-10/, "1 copy", /Total: ₹28/, "Yes, correct", "UPI QR"],
    [["1 colour", 1, true], ["2-10 grey", 9, false]], "Colour cover.pdf", "1,3,7-8");
  await chatOrder("", ["All black and white", "type:all colour", /Please tap/, ...pay, "type:cash", /How will you pay ₹20/, "Pay at counter"], [["1-10 grey", 10, false]]);

  const trusted = await call("POST", "/api/orders", { fileId: (await upload("photo.jpg")).id, customer: "Test trusted", copies: 10, colourPages: "1", trusted: true });
  assert.equal(trusted.total, 10000);
  assert.equal(trusted.state, "printing");
  await waitFor(trusted.id, "ready");
  await call("POST", `/api/orders/${trusted.id}/ready`, {});
  assert.equal((await call("POST", `/api/orders/${trusted.id}/handed-over`, {})).status, 409);
  await call("POST", `/api/orders/${trusted.id}/handed-over`, { paid: true });
  console.log("ok  trusted student at exactly Rs 100: printed first, cannot be handed over unpaid");

  const over = await call("POST", "/api/orders", { fileId: (await upload("photo.jpg")).id, customer: "Test over limit", copies: 11, colourPages: "1", trusted: true });
  assert.equal(over.state, "waiting");
  await call("POST", `/api/orders/${over.id}/cancel`, {});
  console.log("ok  trusted student at Rs 110: must pay first");

  // A3 waits for its paper, comes out as A3, and the normal order after it waits for normal A4.
  const paper = await call("POST", "/api/papers", { name: "Test A3", size: "A3", bwPrice: 5, colourPrice: 25, colourPrinter: true });
  assert.ok(paper.id, JSON.stringify(paper));
  try {
    const paidNow = async (extra: object, total: number) => call("POST", "/api/orders", { fileId: (await upload("notes.pdf")).id, copies: 1, pages: "1-2", colourPages: "1", paid: true, total, ...extra });
    const paperIn = async (id: number) => call("POST", `/api/orders/${id}/paper-in`, { printer: (await find(id)).paper_wait.printerName });
    const size = (id: number) => savedFiles(id).map((path) => /\/MediaBox\s*\[\s*[\d.]+ [\d.]+ (\d+)[\d.]* (\d+)/.exec(readFileSync(join(output, path), "latin1"))!.slice(1).join("x"));
    const big = await paidNow({ paperId: paper.id }, 3000);
    await new Promise((r) => setTimeout(r, 5000));
    assert.deepEqual([(await find(big.id)).state, savedFiles(big.id)], ["printing", []]);
    await paperIn(big.id);
    await waitFor(big.id, "ready");
    const normal = await paidNow({}, 1200);
    await new Promise((r) => setTimeout(r, 5000));
    assert.deepEqual([(await find(normal.id)).paper_wait.paper, savedFiles(normal.id)], ["normal A4", []]);
    await paperIn(normal.id);
    await waitFor(normal.id, "ready");
    assert.deepEqual([size(big.id), size(normal.id)], [["841x1190", "841x1190"], ["595x841", "595x841"]]);
    for (const id of [big.id, normal.id]) { await call("POST", `/api/orders/${id}/ready`, {}); await call("POST", `/api/orders/${id}/handed-over`, {}); }
  } finally { await call("DELETE", `/api/papers/${paper.id}`); }
  console.log("ok  A3 waited for its paper and came out as A3; the normal order after it waited for normal A4");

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
    phone: old.phone, hours: old.hours, address: old.address,
  });
}
