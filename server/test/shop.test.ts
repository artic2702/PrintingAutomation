import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/db.ts";
import { detectKind } from "../src/filetypes.ts";
import { formatPages, parsePages } from "../src/pages.ts";
import { previewAnswers } from "../src/chat/chat.ts";
import { Shop } from "../src/shop.ts";

const settings = {
  name: "Test shop", bwPrice: 2, colourPrice: 10, trustedLimit: 100,
  bwPrinter: "BW", bwTwoSided: true, colourPrinter: "COL", colourTwoSided: false,
};
let files = 0;
function setup() {
  const shop = new Shop(openDatabase(":memory:"), 1);
  shop.saveSettings(settings);
  const order = (extra: Record<string, unknown> = {}, pageCount = 10) => {
    const fileId = `file-${++files}`;
    shop.addFile(fileId, "a.pdf", pageCount);
    return shop.createOrder({ fileId, customer: "Asha", copies: 1, ...extra });
  };
  const state = (id: number) => shop.order(id).state;
  return { shop, order, state };
}

test("page lists", () => {
  assert.equal(formatPages(parsePages("5, 1-3,2", 10)), "1-3,5");
  for (const bad of ["", ",", "0", "3-1", "11", "a", "-1", "1-", "1.5", "1-999999"]) assert.throws(() => parsePages(bad, 10), bad);
});

test("price is Rs 2 black and white and Rs 10 colour, times copies", () => {
  const { order } = setup();
  const o = order({ colourPages: "3,7-8", copies: 2 });
  assert.equal(o.total, (7 * 200 + 3 * 1000) * 2);
  assert.deepEqual([o.bw_count, o.colour_count], [14, 6]);
});

test("a price change does not touch existing orders", () => {
  const { shop, order } = setup();
  const before = order();
  shop.saveSettings({ ...settings, bwPrice: 3.5 });
  assert.equal(shop.order(before.id).total, 2000);
  assert.equal(order().total, 3500);
});

test("nothing prints until it is marked paid", () => {
  const { shop, order, state } = setup();
  const { id } = order();
  assert.equal(state(id), "waiting");
  assert.equal(shop.claimJob(), null);
  shop.markPaid(id);
  assert.equal(state(id), "printing");
  assert.throws(() => shop.markPaid(id), /already changed/);
  const job = shop.claimJob()!;
  assert.equal(job.orderId, id);
  shop.finishJob(job.id, null);
  assert.equal(state(id), "ready");
  assert.throws(() => shop.handOver(id, false), /Check the prints first/);
  shop.markReady(id, () => assert.fail("this order has no chat"));
  shop.handOver(id, false);
  assert.equal(state(id), "completed");
});

test("ready is pressed once for each print, and only after printing", () => {
  const { shop, order } = setup();
  const { id } = order(), tell = () => {};
  assert.throws(() => shop.markReady(id, tell), /already changed/);
  shop.markPaid(id);
  assert.throws(() => shop.markReady(id, tell), /already changed/);
  shop.finishJob(shop.claimJob()!.id, null);
  assert.equal(shop.order(id).ready_at, null);
  shop.markReady(id, tell, 5000);
  assert.throws(() => shop.markReady(id, tell), /already changed/);
  assert.equal(shop.order(id).ready_at, 5000);
  shop.printAgain(id);
  assert.equal(shop.order(id).ready_at, null);
  assert.throws(() => shop.markReady(id, tell), /already changed/);
  shop.finishJob(shop.claimJob()!.id, null);
  assert.throws(() => shop.handOver(id, false), /Check the prints first/);
  shop.markReady(id, tell);
  shop.handOver(id, false);
  assert.throws(() => shop.markReady(id, tell), /already changed/);
});

test("shop details are optional and checked", () => {
  const { shop } = setup();
  assert.deepEqual([shop.settings().phone, shop.settings().hours, shop.settings().address], ["", "", ""]);
  shop.saveSettings({ ...settings, phone: " 98765 43210 ", hours: "Mon-Sat,\n9 am to 7 pm", address: "Gate 2" });
  assert.deepEqual([shop.settings().phone, shop.settings().hours, shop.settings().address], ["98765 43210", "Mon-Sat, 9 am to 7 pm", "Gate 2"]);
  assert.throws(() => shop.saveSettings({ ...settings, phone: "call me" }), /phone number/);
  assert.throws(() => shop.saveSettings({ ...settings, hours: "x".repeat(81) }), /opening hours/);
  assert.throws(() => shop.saveSettings({ ...settings, address: "x".repeat(161) }), /address/);
});

test("a trusted student prints first up to the limit, and pays at collection", () => {
  const { shop, order, state } = setup();
  const at = order({ trusted: true, pages: "1-10", colourPages: "1-10" }); // exactly Rs 100
  assert.equal(at.total, 10000);
  assert.equal(at.state, "printing");
  assert.equal(at.paid_at, null);
  const over = order({ trusted: true, colourPages: "1-10" }, 11); // Rs 102
  assert.equal(over.total, 10200);
  assert.equal(over.state, "waiting");
  assert.equal(order({}).state, "waiting");
  shop.finishJob(shop.claimJob()!.id, null);
  shop.markReady(at.id, () => {});
  assert.throws(() => shop.handOver(at.id, false), /not paid/);
  shop.handOver(at.id, true);
  assert.equal(state(at.id), "completed");
  assert.ok(shop.order(at.id).paid_at);
});

test("a failed print goes on hold and can be printed again", () => {
  const { shop, order, state } = setup();
  const { id } = order();
  shop.markPaid(id);
  shop.finishJob(shop.claimJob()!.id, "Printer is off");
  assert.equal(state(id), "hold");
  assert.equal(shop.order(id).problem, "Printer is off");
  shop.printAgain(id);
  const job = shop.claimJob()!;
  shop.finishJob(job.id, null);
  assert.equal(state(id), "ready");
  assert.throws(() => shop.finishJob(job.id, null), /not active/);
});

test("an interrupted job is held, never printed twice by itself", () => {
  const { shop, order, state } = setup();
  const { id } = order();
  shop.markPaid(id);
  assert.ok(shop.claimJob());
  assert.equal(shop.claimJob(), null);
  assert.equal(state(id), "hold");
});

test("cancel is refused while the order is at the printer", () => {
  const { shop, order, state } = setup();
  const first = order(), second = order();
  shop.markPaid(first.id);
  shop.markPaid(second.id);
  shop.claimJob();
  assert.throws(() => shop.cancel(first.id), /at the printer/);
  shop.cancel(second.id);
  assert.equal(state(second.id), "cancelled");
});

test("missing printer setup puts the order on hold", () => {
  const { shop, order, state } = setup();
  shop.saveSettings({ ...settings, bwPrinter: "" });
  const { id } = order();
  shop.markPaid(id);
  assert.equal(shop.claimJob(), null);
  assert.equal(state(id), "hold");
});

test("wrong input is refused", () => {
  const { shop, order } = setup();
  assert.throws(() => order({ copies: 0 }));
  assert.throws(() => order({ copies: 1.5 }));
  assert.throws(() => order({ copies: "2" }));
  assert.throws(() => order({ colourPages: "9", pages: "1-3" }), /not one of the pages/);
  assert.throws(() => order({ phone: "<b>" }), /phone/);
  assert.throws(() => order({ twoSided: true, colourPages: "1" }), /two-sided/);
  assert.equal(order({ twoSided: true }).two_sided, 1);
  assert.throws(() => shop.saveSettings({ ...settings, bwPrice: -1 }));
  assert.throws(() => shop.saveSettings({ ...settings, bwPrice: "2" }));
});

test("another shop cannot see this shop's orders", () => {
  const db = openDatabase(":memory:");
  db.exec("INSERT INTO shops (id, name) VALUES (2, 'Other')");
  const one = new Shop(db, 1), two = new Shop(db, 2);
  one.addFile("mine", "a.pdf", 1);
  const { id } = one.createOrder({ fileId: "mine", customer: "A", copies: 1 });
  assert.throws(() => two.order(id), /not found/);
  assert.throws(() => two.file("mine"), /not found/);
  assert.equal(two.overview().orders.length, 0);
});

test("today's numbers", () => {
  const { shop, order } = setup();
  const paid = order(); // Rs 20
  order(); // Rs 20 unpaid
  shop.cancel(order().id);
  shop.markPaid(paid.id);
  shop.finishJob(shop.claimJob()!.id, null);
  assert.deepEqual({ ...shop.overview().today }, { received: 2000, orders: 2, unpaid: 2000, printed: 10 });
});

test("files expire a day after collection, and unused uploads after a day", () => {
  const { shop, order } = setup();
  const now = Date.now(), hour = 3_600_000;
  const open = order(), done = order();
  shop.markPaid(done.id);
  shop.finishJob(shop.claimJob()!.id, null);
  shop.markReady(done.id, () => {});
  shop.handOver(done.id, false, now);
  shop.addFile("unused", "b.pdf", 1, now);
  assert.deepEqual(shop.expiredFiles(now + 23 * hour), []);
  const expired = shop.expiredFiles(now + 25 * hour);
  assert.deepEqual(expired.sort(), [done.file_id, "unused"].sort());
  assert.ok(!expired.includes(open.file_id));
  shop.fileDeleted("unused");
  assert.throws(() => shop.file("unused"), /deleted/);
});

test("file types are checked by content", () => {
  const pdf = Buffer.from("%PDF-1.4 x"), exe = Buffer.from("MZ......");
  assert.equal(detectKind("a.PDF", pdf), "pdf");
  for (const [name, data] of [["a.pdf", exe], ["a.exe", exe], ["a.docm", pdf], ["pdf", pdf], ["a.jpg", pdf], ["a.docx", pdf]] as const) {
    assert.throws(() => detectKind(name, data), name);
  }
  const zip = (names: string) => Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from(names)]);
  assert.equal(detectKind("a.docx", zip("word/document.xml")), "docx");
  assert.throws(() => detectKind("a.docx", zip("word/document.xml word/vbaProject.bin")), /macros/);
});

test("the settings page shows the answers for what is typed, and saves nothing", () => {
  const { shop } = setup();
  const typed = shop.readSettings({ ...settings, bwPrice: 3.5, hours: " 9 am to 7 pm " });
  assert.deepEqual(previewAnswers(typed), [
    { question: "rate kya hai", answer: "Black and white: ₹3.50 per page. Colour: ₹10 per page." },
    { question: "when do you close?", answer: "Opening hours: 9 am to 7 pm" },
  ]);
  assert.match(previewAnswers(shop.settings())[1]!.answer ?? "", /ask at the counter/);
  assert.equal(shop.settings().bw_price, 200);
  assert.throws(() => shop.readSettings({ ...settings, bwPrice: "" }));
});

// ---- Papers ----

const glossy = { name: "Glossy photo paper", size: "A4", bwPrice: 15, colourPrice: 30, twoSided: false, colourPrinter: true };
const a3 = { name: "A3", size: "A3", bwPrice: 5, colourPrice: 25, twoSided: true };
type Card = { id: number; state: string; paper_wait: { paper: string; sheets: number; orders: number; printer: string; printerName: string } | null };
const waitOf = (shop: Shop, id: number) => (shop.overview().orders as unknown as Card[]).find((o) => o.id === id)!.paper_wait;
const paperIn = (shop: Shop, id: number) => shop.paperIsIn(id, waitOf(shop, id)!.printerName);
/** Prints what can print, and returns the orders. */
function printAll(shop: Shop) {
  const done: number[] = [];
  for (let job = shop.claimJob(); job; job = shop.claimJob()) { done.push(job.orderId); shop.finishJob(job.id, null); }
  return done;
}

test("paper prices, and an order that keeps its own copy", () => {
  const { shop, order } = setup();
  const paper = shop.savePaper(glossy);
  const o = order({ paperId: paper.id, colourPages: "1-2", pages: "1-5", copies: 2 });
  assert.equal(o.total, (3 * 1500 + 2 * 3000) * 2);
  shop.savePaper({ ...glossy, name: "Shiny", colourPrice: 99, size: "A3", colourPrinter: false }, paper.id);
  shop.removePaper(paper.id);
  const after = shop.order(o.id);
  assert.deepEqual([after.paper_name, after.paper_size, after.paper_colour_printer, after.colour_price, after.total], ["Glossy photo paper", "A4", 1, 3000, o.total]);
  assert.equal(order().total, 2000); // normal A4 uses the prices of the shop
});

test("the list of papers: wrong input, the same name, eight at most, not available", () => {
  const { shop, order } = setup();
  const { id } = shop.savePaper(a3);
  for (const [bad, why] of [[{ name: " " }, /name/], [{ name: "x".repeat(25) }, /too long/], [{ name: "normal a4" }, /always there/], [{ size: "A2" }, /size/], [{ bwPrice: undefined }, /price/], [{ colourPrice: -1 }, /price/], [{ name: "a3" }, /already have/]] as const) {
    assert.throws(() => shop.savePaper({ ...{ ...a3, name: "New" }, ...bad }), why);
  }
  shop.savePaper({ ...a3, available: false }, id); // its own name is fine
  assert.throws(() => order({ paperId: id }), /not available now/);
  assert.throws(() => order({ paperId: 99 }), /not available now/);
  assert.throws(() => shop.savePaper(a3, 99), /was removed/);
  for (let i = 2; i <= 8; i++) shop.savePaper({ ...a3, name: `Paper ${i}` });
  assert.throws(() => shop.savePaper({ ...a3, name: "Nine" }), /up to 8/);
});

test("both sides need the paper and the printer", () => {
  const { shop, order } = setup(); // only the black-and-white printer does both sides
  const thick = shop.savePaper({ ...a3, name: "Thick", twoSided: false }), big = shop.savePaper(a3), shiny = shop.savePaper({ ...glossy, twoSided: true });
  assert.throws(() => order({ paperId: thick.id, twoSided: true }), /Thick is printed on one side only/);
  assert.equal(order({ paperId: big.id, twoSided: true }).two_sided, 1);
  assert.throws(() => order({ paperId: shiny.id, twoSided: true }), /colour printer is not set up/);
});

test("special paper waits, and normal A4 after it waits too", () => {
  const { shop, order } = setup();
  const paper = shop.savePaper(glossy);
  const special = order({ paperId: paper.id, pages: "1-3" }), normal = order({ colourPages: "1" }), bw = order(), second = order({ paperId: paper.id, copies: 2, pages: "1" });
  shop.markPaid(special.id);
  assert.deepEqual(waitOf(shop, special.id), { paper: "Glossy photo paper, A4", sheets: 3, orders: 1, printer: "colour printer", printerName: "COL" });
  assert.equal(shop.claimJob(), null);
  shop.markPaid(second.id);
  assert.equal(waitOf(shop, special.id)!.sheets, 5); // one change of paper is for both
  shop.markPaid(bw.id);
  assert.deepEqual(printAll(shop), [bw.id]); // the other printer goes on
  paperIn(shop, special.id);
  shop.markPaid(normal.id);
  const job = shop.claimJob()!;
  assert.deepEqual([job.orderId, job.paper, job.blackAndWhite.name], [special.id, "A4", "COL"]);
  shop.finishJob(job.id, null);
  assert.deepEqual(printAll(shop), [second.id]);
  assert.deepEqual(waitOf(shop, normal.id), { paper: "normal A4", sheets: 10, orders: 1, printer: "colour printer", printerName: "COL" });
  const also = order({ colourPages: "2" });
  shop.markPaid(also.id);
  paperIn(shop, normal.id);
  assert.deepEqual(printAll(shop), [normal.id, also.id]);
  shop.printAgain(special.id); // now normal A4 is loaded, so it asks again
  assert.equal(shop.claimJob(), null);
  assert.ok(waitOf(shop, special.id));
  shop.cancel(special.id);
  assert.equal(shop.order(special.id).state, "cancelled");
  assert.throws(() => shop.paperIsIn(special.id, "COL"), /already changed/);
});

test("without special paper nothing waits", () => {
  const { shop, order } = setup();
  const ids = [order({ colourPages: "1" }), order(), order({ trusted: true })].map((o) => o.id);
  shop.markPaid(ids[0]!); shop.markPaid(ids[1]!);
  assert.deepEqual(printAll(shop).sort(), ids);
});

test("one printer for both is one paper tray", () => {
  const { shop, order } = setup();
  shop.saveSettings({ ...settings, bwPrinter: "ONE", colourPrinter: "ONE" });
  const special = order({ paperId: shop.savePaper(glossy).id }), normal = order();
  shop.markPaid(special.id);
  assert.equal(waitOf(shop, special.id)!.printer, "printer");
  paperIn(shop, special.id);
  shop.markPaid(normal.id);
  assert.deepEqual(printAll(shop), [special.id]);
  assert.equal(waitOf(shop, normal.id)!.paper, "normal A4");
});

test("the paper cannot be changed under a print, or for another printer than the card said", () => {
  const { shop, order } = setup();
  const normal = order({ colourPages: "1" }), special = order({ paperId: shop.savePaper(glossy).id });
  shop.markPaid(normal.id);
  const job = shop.claimJob()!;
  shop.markPaid(special.id);
  assert.throws(() => paperIn(shop, special.id), /printing there now/);
  shop.finishJob(job.id, null);
  assert.throws(() => shop.paperIsIn(special.id, "BW"), /already changed/);
  paperIn(shop, special.id);
  assert.deepEqual(printAll(shop), [special.id]);
});

test("paper that a student brings is only for that order", () => {
  const { shop, order } = setup();
  const own = { name: "Own card", size: "A5", price: 3 };
  assert.throws(() => order({ otherPaper: { ...own, price: undefined } }), /price/);
  const one = order({ otherPaper: own, colourPages: "1" }), two = order({ otherPaper: own, colourPages: "1" });
  assert.equal(one.total, 10 * 300);
  for (const o of [one, two]) shop.markPaid(o.id);
  paperIn(shop, one.id);
  assert.deepEqual(printAll(shop), [one.id]); // the other student brought other sheets
  assert.equal(waitOf(shop, two.id)!.paper, "Own card, A5");
});

test("an older print program does not get special paper, and test mode does not count as loaded", () => {
  const { shop, order } = setup();
  const special = order({ paperId: shop.savePaper(a3).id });
  shop.markPaid(special.id);
  paperIn(shop, special.id);
  assert.equal(shop.claimJob(Date.now(), false), null);
  assert.deepEqual([shop.order(special.id).state, /too old/.test(shop.order(special.id).problem!)], ["hold", true]);
  shop.testMode = false;
  shop.printAgain(special.id);
  assert.ok(waitOf(shop, special.id)); // nobody has put paper in the real printer
  shop.testMode = true;
  assert.equal(shop.claimJob()!.paper, "A3");
});

test("a walk-in customer needs no name, and pays and prints with one press", () => {
  const { shop, order } = setup();
  const o = order({ customer: "", paid: true, total: 2000 });
  assert.deepEqual([o.customer, o.state, o.paid_at !== null], ["", "printing", true]);
  assert.deepEqual(printAll(shop), [o.id]);
  assert.throws(() => order({ paid: true, total: 1900 }), /price has changed/);
  assert.equal(shop.overview().orders.length, 1); // nothing half made
  const big = order({ trusted: true, colourPages: "1-10", copies: 2, paid: true, total: 20000 });
  assert.equal(big.state, "printing");
  assert.equal(order({ customer: "" }).state, "waiting");
});

test("a database from before the papers keeps its orders", () => {
  const dir = mkdtempSync(join(tmpdir(), "db-")), path = join(dir, "shop.db");
  const old = openDatabase(path), before = new Shop(old, 1);
  before.saveSettings(settings);
  before.addFile("f", "a.pdf", 3);
  const { id } = before.createOrder({ fileId: "f", customer: "Asha", copies: 1 });
  before.markPaid(id);
  old.exec("DROP TABLE papers; DROP TABLE loaded_papers;" + ["paper_name", "paper_size", "paper_key", "paper_colour_printer"].map((c) => `ALTER TABLE orders DROP COLUMN ${c};`).join(""));
  old.close();
  const shop = new Shop(openDatabase(path), 1), o = shop.order(id);
  assert.deepEqual([o.customer, o.total, o.state, o.paper_key, shop.settings().bw_printer], ["Asha", 600, "printing", "", "BW"]);
  assert.equal(shop.claimJob()!.paper, "");
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
