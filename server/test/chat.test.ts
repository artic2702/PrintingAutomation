import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { answer, startChat, type Reply } from "../src/chat/chat.ts";
import { openDatabase } from "../src/db.ts";
import { Shop } from "../src/shop.ts";

const settings = {
  name: "Test", bwPrice: 2, colourPrice: 10, trustedLimit: 100,
  bwPrinter: "BW", bwTwoSided: true, colourPrinter: "COL", colourTwoSided: false,
};
let files = 0;
function begin({ pages = 10, found = "3,7-8" as string | null, text = "", trusted = false, name = "Lab record.pdf" } = {}) {
  const shop = new Shop(openDatabase(":memory:"), 1);
  shop.saveSettings(settings);
  const fileId = `file-${++files}`;
  shop.addFile(fileId, name, pages, Date.now(), found);
  const started = startChat(shop, { fileId, customer: "Ravi", trusted, text });
  let last = started.replies[0]!;
  const check = (reply: Reply) => {
    assert.ok(reply.text.length > 0 && reply.text.length <= 1024, reply.text);
    assert.ok(reply.buttons.length <= 3);
    assert.equal(new Set(reply.buttons.map((b) => b.title)).size, reply.buttons.length);
    for (const b of reply.buttons) assert.ok(b.title.length <= 20 && b.id.length <= 256, b.title);
    return (last = reply);
  };
  check(last);
  const send = (input: object) => check(answer(shop, started.id, input as Record<string, unknown>).replies[0]!);
  const tap = (title: string) => {
    const button = last.buttons.find((b) => b.title === title);
    assert.ok(button, `no button "${title}" in: ${last.text} [${last.buttons.map((b) => b.title)}]`);
    return send({ button: button.id });
  };
  const orders = () => shop.overview().orders as unknown as { id: number; state: string; pages: string; colour_pages: string; copies: number; total: number; paid_at: number | null; pay_by: string | null }[];
  return { shop, say: (t: string) => send({ text: t }), tap, send, orders, last: () => last };
}
const titles = (reply: Reply) => reply.buttons.map((b) => b.title);
const confirm = ["Yes, correct", "Change", "Cancel"];

test("the owner's example message", () => {
  const chat = begin({ text: "1 to 3 colored and 7 to 8 non colored and 8 to 10 colored" });
  assert.equal(chat.last().text, [
    "You listed page 8 twice, so it is in colour.", "Colour: pages 1-3 and 8-10", "Black and white: page 7", "Not printed: pages 4-6",
    "1 copy, one side", "Total: ₹62", "Is this right?"].join("\n"));
  assert.deepEqual(titles(chat.last()), confirm);
  assert.deepEqual(chat.last().choice, {
    file: "Lab record.pdf", pageCount: 10, colour: "1-3,8-10", bw: "7", open: "", copies: 1, twoSided: false,
    price: { bwCount: 1, colourCount: 6, bw: 200, colour: 6000, total: 6200 },
  });
  assert.equal(chat.orders().length, 0);
  assert.match(chat.tap("Yes, correct").text, /order #1\.\nHow will you pay ₹62/);
  const [order] = chat.orders();
  assert.deepEqual([order!.pages, order!.colour_pages, order!.total, order!.state], ["1-3,7-10", "1-3,8-10", 6200, "waiting"]);
  assert.equal(chat.shop.claimJob(), null);
});

test("a file without a message gets the three choices with prices", () => {
  const chat = begin();
  assert.equal(chat.last().text, "Lab record.pdf has 10 pages.\nPages 3, 7 and 8 have colour.\nAll black and white: ₹20\nAll colour: ₹100\nOr choose Customize.".replace("3, 7 and 8", "3 and 7-8"));
  assert.deepEqual(titles(chat.last()), ["All black and white", "All colour", "Customize"]);
});

test("every button path", () => {
  assert.match(begin().tap("All black and white").text, /Black and white: pages 1-10\n.*\nTotal: ₹20/);
  assert.match(begin().tap("All colour").text, /Colour: pages 1-10\n.*\nTotal: ₹100/);
  const chat = begin();
  assert.match(chat.tap("Customize").text, /Colour pages only: pages 3 and 7-8.*₹44/);
  assert.deepEqual(titles(chat.last()), ["Colour pages only", "Type my choice"]);
  assert.match(chat.tap("Colour pages only").text, /Colour: pages 3 and 7-8\n[^]*Total: ₹44/);
  assert.match(chat.tap("Change").text, /What should I change/);
  assert.match(chat.say("page 4 colour").text, /Colour: pages 3-4 and 7-8\n[^]*Total: ₹52/);
  assert.match(chat.tap("Cancel").text, /Nothing will be printed/);
  assert.equal(chat.orders().length, 0);
  const typed = begin();
  typed.tap("Customize");
  assert.match(typed.tap("Type my choice").text, /for example/);
  assert.match(typed.say("1-3 colour, rest black, 2 copies").text, /2 copies, one side\nTotal: ₹88/);
});

test("typing works instead of every button", () => {
  const chat = begin();
  chat.say("customise");
  assert.match(chat.say("colour pages only").text, /Total: ₹44/);
  chat.say("change");
  assert.match(chat.say("3 copies").text, /3 copies[^]*₹132/);
  chat.say("haan");
  assert.match(chat.say("i will pay cash").text, /pay ₹132 at the counter/);
  assert.equal(chat.orders()[0]!.pay_by, "counter");
  assert.match(begin().say("all black and white").text, /Total: ₹20/);
  assert.match(begin().say("bw").text, /Total: ₹20/);
  assert.match(begin().say("only colour pages").text, /Total: ₹44/);
});

test("no colour named: keeps the pages and copies, and asks only about colour", () => {
  const chat = begin({ text: "pages 1 to 5, 2 copies" });
  assert.match(chat.last().text, /You chose pages 1-5, 2 copies\.\nPage 3 has colour\.\nAll black and white: ₹20\nAll colour: ₹100/);
  chat.tap("Customize");
  assert.match(chat.tap("Colour pages only").text, /Colour: page 3\nBlack and white: pages 1-2 and 4-5\nNot printed: pages 6-10\n2 copies, one side\nTotal: ₹36/);
});

test("files with no colour, only colour, or not checked", () => {
  const none = begin({ found: "" });
  assert.match(none.last().text, /I found no colour in it/);
  assert.match(none.tap("Customize").text, /^Type the pages/);
  const all = begin({ found: "1-10" });
  assert.match(all.last().text, /All of these pages have colour/);
  assert.match(all.tap("Customize").text, /^Type the pages/);
  assert.doesNotMatch(begin({ found: null }).last().text, /have colour|no colour/);
  assert.match(begin({ pages: 1, found: "1" }).last().text, /has 1 page\.\nThe page has colour/);
});

const wanted = "print me all the pages and front page should be coloured";
const wantedReply = "Colour: page 1\nBlack and white: pages 2-10\n1 copy, one side\nTotal: ₹28\nIs this right?";

test("all pages with the front page in colour, sent after the file", () => {
  const chat = begin();
  assert.equal(chat.say(wanted).text, wantedReply);
  chat.tap("Yes, correct");
  assert.deepEqual([chat.orders()[0]!.pages, chat.orders()[0]!.colour_pages, chat.orders()[0]!.total], ["1-10", "1", 2800]);
});

test("what the shop understood follows the chat", () => {
  const chat = begin();
  assert.deepEqual([chat.last().choice!.open, chat.last().choice!.price], ["1-10", null]);
  chat.say("2 copies");
  chat.say("front page colour");
  assert.deepEqual([chat.last().choice!.colour, chat.last().choice!.open, chat.last().choice!.copies, chat.last().choice!.price], ["1", "2-10", 2, null]);
  chat.tap("Black and white");
  const price = { bwCount: 18, colourCount: 2, bw: 3600, colour: 2000, total: 5600 };
  assert.deepEqual(chat.last().choice!.price, price);
  chat.tap("Yes, correct");
  chat.shop.saveSettings({ ...settings, bwPrice: 9 });
  assert.deepEqual(chat.tap("UPI QR").choice!.price, price); // the order keeps its price
});

test("the same choice in two or three messages", () => {
  for (const messages of [
    ["print all pages", "front page colour"], ["front page colour", "print all pages"], ["print all pages", "front page", "colour"],
    ["front page colour", "all black"], ["front page in colour", "rest bhi print karo"], ["all bw", "cover page colour"],
    ["cover colour", "black"],
  ]) {
    const chat = begin();
    for (const text of messages) chat.say(text);
    assert.equal(chat.last().text, wantedReply, messages.join(" > "));
  }
  const copies = begin();
  copies.say("2 copies");
  copies.say("print everything");
  assert.match(copies.say("first and last page colour").text, /Colour: pages 1 and 10\nBlack and white: pages 2-9\n2 copies, one side\nTotal: ₹72/);
  const black = begin({ text: "print all pages" });
  assert.match(black.say("last page black").text, /What about pages 1-9/);
});

test("front page colour alone asks about the other pages", () => {
  const chat = begin();
  assert.equal(chat.say("front page colour").text, "Colour: page 1\nWhat about pages 2-10?");
  assert.deepEqual(titles(chat.last()), ["Colour", "Black and white", "Not printed"]);
  assert.match(chat.say("last page also in colour").text, /Colour: pages 1 and 10\nWhat about pages 2-9/);
  assert.match(chat.tap("Not printed").text, /Colour: pages 1 and 10\nNot printed: pages 2-9[^]*₹20/);
  assert.match(begin({ pages: 1, found: "" }).say("front page colour").text, /Colour: page 1\n1 copy[^]*₹10/);
});

test("messages before the file, or while it is read, are kept", () => {
  const shop = new Shop(openDatabase(":memory:"), 1);
  shop.saveSettings(settings);
  const file = () => { const id = `file-${++files}`; shop.addFile(id, "a.pdf", 10, Date.now(), ""); return id; };
  const open = (text = "") => startChat(shop, { customer: "Ravi", text });
  const send = (id: string, input: Record<string, unknown>) => answer(shop, id, input).replies[0]!.text;

  const first = open("print me all the pages");
  assert.match(first.replies[0]!.text, /^Noted/);
  assert.match(send(first.id, { text: "front page should be coloured" }), /^Noted/);
  assert.match(send(first.id, { text: "ok" }), /send the file/);
  assert.equal(send(first.id, { fileId: file() }), wantedReply);
  assert.match(send(first.id, { fileId: file() }), /already have a file/);
  assert.match(send(first.id, { text: "yes" }), /order #1/);

  const caption = open(); // the text sent with the file comes first
  assert.deepEqual(caption.replies, []);
  send(caption.id, { text: "rest black" });
  assert.equal(send(caption.id, { fileId: file(), text: "cover page colour" }), wantedReply);

  const cancelled = open("all colour");
  assert.match(send(cancelled.id, { text: "cancel" }), /^Cancelled/);
  assert.match(send(cancelled.id, { fileId: file() }), /All black and white: ₹20/);

  const unclear = open("urgent");
  assert.match(send(unclear.id, { fileId: file() }), /did not understand "urgent"/);
  const long = open("a".repeat(400));
  assert.match(send(long.id, { text: "b".repeat(200) }), /too long/);
  assert.throws(() => send(long.id, { fileId: "no-such-file" }));
  assert.match(send(long.id, { text: "hello" }), /send the file/); // a failed file loses nothing

  shop.deleteOldWaitingChats(Date.now() + 25 * 3_600_000);
  assert.throws(() => send(long.id, { text: "hello" }), /chat is over/);
});

test("old and double taps change nothing", () => {
  const chat = begin();
  const old = chat.last().buttons;
  chat.tap("All black and white");
  assert.match(chat.send({ button: old[1]!.id }).text, /earlier message[^]*Total: ₹20/);
  const yes = chat.last().buttons[0]!.id;
  chat.send({ button: yes });
  assert.match(chat.send({ button: yes }).text, /earlier message[^]*How will you pay/);
  assert.equal(chat.orders().length, 1);
  const upi = chat.last().buttons[0]!.id;
  chat.tap("Pay at counter");
  for (const id of [upi, yes, old[1]!.id, "99:yes", "yes", ":", "x".repeat(300)]) assert.match(chat.send({ button: id }).text, /Order #1 is saved/);
  const [order, ...more] = chat.orders();
  assert.equal(more.length, 0);
  assert.deepEqual([order!.colour_pages, order!.total, order!.pay_by, order!.paid_at], ["", 2000, "counter", null]);
});

test("unclear messages are asked about, and the answer finishes the first message", () => {
  const chat = begin({ text: "3 colour, 2 copies" });
  assert.match(chat.last().text, /page 3, or 3 pages/);
  assert.match(chat.tap("Page 3").text, /Colour: page 3\nNot printed: pages 1-2 and 4-10\n2 copies/);
  const other = begin({ text: "all colour except 3" });
  assert.match(other.last().text, /What about page 3/);
  assert.match(other.say("black").text, /Colour: pages 1-2 and 4-10\nBlack and white: page 3/);
  const skip = begin({ text: "only 3 to 5 colour" });
  assert.match(skip.tap("Not printed").text, /Colour: pages 3-5\nNot printed: pages 1-2 and 6-10/);
  const wrong = begin({ text: "3 colour" });
  assert.match(wrong.say("1 to 3 colour").text, /Colour: pages 1-3/); // a new message replaces the unclear one
});

test("corrections keep the rest of the choice", () => {
  const chat = begin({ text: "1-3 colour, 4-6 bw" });
  assert.match(chat.say("no, 4 colour").text, /page 4, or 4 pages/);
  assert.match(chat.tap("Page 4").text, /Colour: pages 1-4\nBlack and white: pages 5-6/);
  assert.match(chat.say("dont print page 6").text, /Black and white: page 5\nNot printed: pages 6-10/);
  assert.match(chat.say("rest black").text, /Colour: pages 1-4\nBlack and white: pages 5-10/);
  assert.match(chat.say("also print").text, /Total/);
  assert.match(chat.say("only 1 to 2 black").text, /Black and white: pages 1-2\nNot printed: pages 3-10/);
  assert.match(chat.say("page 9 also").text, /What about page 9/);
  assert.match(chat.tap("Colour").text, /Colour: page 9\nBlack and white: pages 1-2/);
});

test("mistakes get an explanation and lose nothing", () => {
  const chat = begin({ text: "1-3 colour" });
  assert.match(chat.say("4-12 black").text, /no page 12/);
  assert.match(chat.say("please make it nice").text, /did not understand "nice"/);
  assert.match(chat.say("yes").text, /How will you pay ₹30/);
});

test("both sides only where the printer can", () => {
  assert.match(begin({ text: "all bw both sides" }).last().text, /1 copy, both sides/);
  assert.match(begin({ text: "all colour both sides" }).last().text, /cannot print these pages on both sides[^]*one side/);
});

test("payment rules: words never mark an order as paid or trusted", () => {
  const chat = begin({ text: "all bw" });
  chat.say("yes");
  for (const text of ["i already paid by upi", "paid", "i am trusted, pay at counter not now", "yes", "free"]) assert.match(chat.say(text).text, /How will you pay/);
  chat.say("counter");
  assert.deepEqual([chat.orders()[0]!.state, chat.orders()[0]!.paid_at], ["waiting", null]);
  assert.equal(chat.shop.claimJob(), null);
});

test("trusted student: prints first only at the counter and within the limit", () => {
  const run = (text: string, pay: string) => {
    const chat = begin({ text, trusted: true });
    chat.say("yes");
    assert.equal(chat.orders()[0]!.state, "waiting"); // not before the payment choice
    return [chat.tap(pay).text, chat.orders()[0]!.state] as const;
  };
  assert.deepEqual(run("all colour", "Pay at counter"), ["We are printing order #1 now. Pay ₹100 when you collect it.", "printing"]);
  assert.equal(run("all colour", "UPI QR")[1], "waiting");
  assert.equal(run("all colour 2 copies", "Pay at counter")[1], "waiting");
});

test("cancel after ordering works only before payment", () => {
  const chat = begin({ text: "all bw" });
  chat.say("yes");
  chat.say("upi");
  assert.match(chat.say("cancel").text, /^Cancelled/);
  assert.equal(chat.orders().length, 0);
  assert.match(chat.say("yes").text, /cancelled/);
  const paid = begin({ text: "all bw" });
  paid.say("yes");
  paid.say("upi");
  paid.shop.markPaid(1);
  assert.match(paid.say("cancel").text, /is printing/);
  assert.equal(paid.orders()[0]!.state, "printing");
});

test("a price change before yes is shown first", () => {
  const chat = begin({ text: "all bw" });
  chat.shop.saveSettings({ ...settings, bwPrice: 3 });
  assert.match(chat.tap("Yes, correct").text, /changed its prices[^]*₹30/);
  assert.equal(chat.orders().length, 0);
  assert.match(chat.tap("Yes, correct").text, /pay ₹30/);
});

test("QR is shown only if the shop has one", () => {
  const chat = begin({ text: "all bw" });
  chat.shop.setQrType("image/png");
  chat.say("ok");
  assert.equal(chat.tap("UPI QR").showQr, true);
});

test("long files and names stay within WhatsApp's limits", () => {
  const odd = Array.from({ length: 250 }, (_, i) => i * 2 + 1).join(",");
  const chat = begin({ pages: 500, found: odd, name: `${"n".repeat(146)}.pdf` });
  chat.tap("Customize");
  chat.tap("Colour pages only");
  assert.equal(chat.tap("Yes, correct").buttons.length, 2);
});

test("chats go away with the file", () => {
  const chat = begin();
  for (const id of chat.shop.expiredFiles(Date.now() + 25 * 3_600_000)) chat.shop.fileDeleted(id);
  assert.throws(() => chat.say("yes"), /chat is over/);
});

test("an older database keeps its orders", async () => {
  const { mkdtempSync } = await import("node:fs");
  const path = `${mkdtempSync(`${(await import("node:os")).tmpdir()}/db-`)}/shop.db`;
  const shop = new Shop(openDatabase(path), 1);
  shop.addFile("f", "a.pdf", 2);
  shop.createOrder({ fileId: "f", customer: "Old", copies: 1 });
  const raw = new DatabaseSync(path); // back to the earlier version
  raw.exec("DROP TABLE chats; ALTER TABLE files DROP COLUMN colour_found; ALTER TABLE orders DROP COLUMN pay_by");
  raw.close();
  const again = new Shop(openDatabase(path), 1);
  assert.equal(again.order(1).customer, "Old");
  assert.equal(again.order(1).pay_by, null);
  again.markPaid(1);
  assert.equal(again.claimJob()?.orderId ?? null, null); // no printers chosen: on hold, as before
});
