import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { answer, startChat, type Reply } from "../src/chat/chat.ts";
import { openDatabase } from "../src/db.ts";
import { parsePages } from "../src/pages.ts";
import { Shop } from "../src/shop.ts";

const settings = {
  name: "Test", bwPrice: 2, colourPrice: 10, trustedLimit: 100,
  bwPrinter: "BW", bwTwoSided: true, colourPrinter: "COL", colourTwoSided: false,
};
const newShop = () => { const shop = new Shop(openDatabase(":memory:"), 1); shop.saveSettings(settings); return shop; };
const wrongTap = "Please tap one of the options below.";

/** WhatsApp's limits, and no page that the file does not have. */
function check(reply: Reply, pageCount = Infinity): Reply {
  const { text, buttons, list } = reply;
  assert.ok(text.length > 0 && text.length <= 1024, `${text.length}: ${text}`);
  assert.ok(buttons.length <= 3 && !(buttons.length && list));
  for (const b of buttons) assert.ok(b.title.length <= 20 && b.id.length <= 256, b.title);
  const rows = list?.rows ?? [];
  if (list) assert.ok(list.button.length <= 20 && rows.length >= 1 && rows.length <= 10);
  for (const r of rows) assert.ok(r.title.length <= 24 && r.description.length <= 72 && r.id.length <= 200, `${r.title} | ${r.description}`);
  for (const some of [buttons, rows]) assert.equal(new Set(some.map((b) => b.title)).size, some.length);
  for (const line of [...text.split("\n").slice(text.includes(" has ") ? 1 : 0), ...rows.flatMap((r) => [r.title, r.description])]) {
    for (const [, numbers] of line.matchAll(/(?:pages? |such as ")(\d[\d, -]*(?:and [\d-]+)?)/gi)) {
      for (const n of numbers!.match(/\d+/g)!) assert.ok(+n >= 1 && +n <= pageCount, `page ${n} of ${pageCount}: ${line}`);
    }
  }
  return reply;
}
const titles = (reply: Reply) => [...reply.buttons, ...(reply.list?.rows ?? [])].map((b) => b.title);

let files = 0;
function begin({ pages = 10, found = "3,7-8" as string | null, text = "", trusted = false, name = "Lab record.pdf", shop = newShop() } = {}) {
  const fileId = `file-${++files}`;
  shop.addFile(fileId, name, pages, Date.now(), found);
  const started = startChat(shop, { fileId, customer: "Ravi", trusted, text });
  let last = check(started.replies[0]!, pages);
  const send = (input: object) => (last = check(answer(shop, started.id, input as Record<string, unknown>).replies[0]!, pages));
  const tap = (...wanted: string[]) => {
    for (const title of wanted) {
      const button = [...last.buttons, ...(last.list?.rows ?? [])].find((b) => b.title === title);
      assert.ok(button, `no "${title}" in: ${last.text} [${titles(last)}]`);
      send({ button: button.id });
    }
    return last;
  };
  const orders = () => shop.overview().orders as unknown as { id: number; state: string; pages: string; colour_pages: string; copies: number; two_sided: number; total: number; paid_at: number | null; pay_by: string | null }[];
  return { id: started.id, shop, say: (t: string) => send({ text: t }), tap, send, orders, last: () => last };
}
const colourStep = ["All black and white", "All colour", "Customize"];
const confirm = ["Yes, correct", "Change", "Cancel"];

test("the owner's case: '10 pages' typed first, then a file with 4 pages", () => {
  const shop = newShop();
  const { id, replies } = startChat(shop, { customer: "Ravi", text: "print me the pdf coloured 10 pages" });
  assert.match(check(replies[0]!).text, /^Please send the file/);
  shop.addFile("four", "Notes.pdf", 4, Date.now(), "2");
  const reply = check(answer(shop, id, { fileId: "four" }).replies[0]!, 4);
  assert.equal(reply.text, "Notes.pdf has 4 pages.\nPage 2 has colour.\nAll black and white: ₹8\nAll colour: ₹40\nTo mix them or leave out pages, tap Customize.");
  assert.deepEqual(titles(reply), colourStep);
  assert.doesNotMatch(JSON.stringify(reply), /10 pages|Page 10/i);
  // The same text sent with the file, or after it.
  const caption = begin({ pages: 4, found: "2", name: "Notes.pdf", text: "print me the pdf coloured 10 pages" });
  assert.equal(caption.last().text, reply.text);
  assert.equal(caption.say("print me the pdf coloured 10 pages").text, `${wrongTap}\n${reply.text}`);
});

test("every way to choose colour, with its price", () => {
  const cases: [string[], string, string, number][] = [
    [["All black and white"], "", "1-10", 2000], [["All colour"], "1-10", "", 10000],
    [["Customize", "Front page in colour"], "1", "2-10", 2800], [["Customize", "Colour pages in colour"], "3,7-8", "1-2,4-6,9-10", 4400],
  ];
  for (const [taps, colour, bw, total] of cases) {
    const { choice } = begin().tap(...taps);
    assert.deepEqual([choice!.colour, choice!.bw, choice!.open, choice!.price!.total], [colour, bw, "", total]);
  }
});

test("the Customize list says what each row does and costs", () => {
  const { list } = begin().tap("Customize");
  assert.deepEqual(list!.rows.map((r) => [r.title, r.description]), [
    ["Front page in colour", "Page 1 in colour, the rest black and white. ₹28"],
    ["Colour pages in colour", "Pages 3 and 7-8 in colour, the rest black and white. ₹44"],
    ["Choose colour pages", "Type the page numbers you want in colour"], ["Leave out pages", "Do not print some of the pages"], ["Go back", "All black and white, or all colour"]]);
  for (const found of ["", "1-10", "1", null]) assert.ok(!titles(begin({ found }).tap("Customize")).includes("Colour pages in colour"), String(found));
  assert.deepEqual(titles(begin().tap("Customize", "Go back")), colourStep);
});

test("one page: only two choices, and no question about sides", () => {
  const chat = begin({ pages: 1, found: "" });
  assert.equal(chat.last().text, "Lab record.pdf has 1 page.\nI found no colour.\nAll black and white: ₹2\nAll colour: ₹10\nWhich one do you want?");
  assert.deepEqual(titles(chat.last()), ["All black and white", "All colour"]);
  assert.equal(chat.tap("All colour", "2 copies").text, "Colour: page 1\n2 copies, one side\nTotal: ₹20\nIs this right?");
});

test("4 and 9 pages: tap pages for colour, nothing is typed", () => {
  const chat = begin({ pages: 4, found: "" });
  assert.deepEqual(titles(chat.tap("Customize", "Choose colour pages")), ["Page 1: black", "Page 2: black", "Page 3: black", "Page 4: black", "Done"]);
  chat.tap("Page 2: black", "Page 4: black");
  assert.match(chat.last().text, /^Colour: pages 2 and 4\nBlack and white: pages 1 and 3/);
  assert.equal(chat.last().choice!.price!.total, 2400); // the price follows each tap
  assert.match(chat.say("page 1 also").text, /^Please tap one[^]*Colour: pages 2 and 4\n/); // typing does not count here
  assert.deepEqual(titles(chat.tap("Page 4: colour")), ["Page 1: black", "Page 2: colour", "Page 3: black", "Page 4: black", "Done"]);
  assert.match(chat.tap("Done", "1 copy").text, /Colour: page 2\nBlack and white: pages 1 and 3-4\n[^]*₹16/);
  const nine = begin({ pages: 9 }).tap("Customize", "Choose colour pages");
  assert.equal(nine.list!.rows.length, 10);
  assert.match(begin({ pages: 9 }).tap("Customize", "Choose colour pages", "Done").text, /How many copies/); // no colour page: all black
});

test("leave out pages by tapping, but never all of them", () => {
  const chat = begin({ pages: 3, found: "2" });
  chat.tap("Customize", "Leave out pages", "Page 1: print", "Page 2: print");
  assert.match(chat.tap("Page 3: print").text, /^At least one page must stay\.\nPrint: page 3\nLeave out: pages 1-2/);
  assert.deepEqual(titles(chat.tap("Page 2: left out")), ["Page 1: left out", "Page 2: print", "Page 3: print", "Done"]);
  assert.match(chat.tap("Done").text, /has 3 pages\.\nI will print pages 2-3\.\nPage 2 has colour\.\nAll black and white: ₹4\nAll colour: ₹20/);
  assert.ok(!titles(chat.tap("Customize")).includes("Front page in colour")); // page 1 is left out
  assert.deepEqual(titles(chat.tap("Choose colour pages")), ["Page 2: black", "Page 3: black", "Done"]);
  assert.match(chat.tap("Page 3: black", "Done", "1 copy").text, /Colour: page 3\nBlack and white: page 2\nNot printed: page 1/);
  const one = begin({ pages: 2, found: "" });
  assert.deepEqual(titles(one.tap("Customize", "Leave out pages", "Page 1: print", "Done", "Customize")), ["Leave out pages", "Go back"]);
  assert.match(one.tap("Go back", "All colour", "1 copy").text, /Colour: page 2\nNot printed: page 1\n1 copy, one side\nTotal: ₹10/);
});

test("10 pages or more: numbers are typed, and a number is always a page", () => {
  const chat = begin();
  assert.equal(chat.tap("Customize", "Choose colour pages").text,
    'Your file has 10 pages.\nType the numbers of the pages you want in colour, such as "1-3, 7".\nThe rest will be black and white.');
  assert.deepEqual(titles(chat.last()), ["Go back"]);
  const before = chat.last().choice;
  for (const text of ["12", "0", "1-12", "10 pages", "nonsense", "yes", "cancel", "Go back", "Customize", "8 to 3", "2 copies", "3 black", "skip 3", "", "x".repeat(600)]) {
    assert.match(chat.say(text).text, /^I could not use that, so nothing has changed\.\nYour file has 10 pages\.\nType [^]*such as "1-3, 7"/, text);
    assert.deepEqual(chat.last().choice, before);
  }
  assert.equal(chat.say("10").choice!.colour, "10");
  for (const [text, colour] of [["1-3, 7", "1-3,7"], ["1 to 3 colour, rest black", "1-3"], ["front page", "1"], ["all", "1-10"]] as const) {
    const other = begin();
    other.tap("Customize", "Choose colour pages");
    assert.equal(other.say(text).choice!.colour, colour, text);
    assert.match(other.last().text, /How many copies/);
  }
  assert.deepEqual(titles(begin().tap("Customize", "Choose colour pages", "Go back")).at(0), "Front page in colour");
});

test("leave out pages of a long file", () => {
  const chat = begin({ pages: 12, found: "" });
  assert.match(chat.tap("Customize", "Leave out pages").text, /pages to leave out, such as "1-3, 7"/);
  assert.match(chat.say("all").text, /^At least one page must stay/);
  assert.match(chat.say("5 colour").text, /^I could not use that/);
  assert.match(chat.say("1-2").text, /I will print pages 3-12\./);
  assert.match(chat.tap("Customize", "Choose colour pages").text, /I will print pages 3-12\.\nType [^]*such as "3-5, 9"/);
  assert.match(chat.say("1").text, /^I could not use that/); // left out before
  assert.equal(chat.say("3").choice!.colour, "3");
  const less = begin({ pages: 12, found: "" }); // few pages left: tap them
  less.tap("Customize", "Leave out pages");
  assert.match(less.say("all except 2-4").text, /^I could not use that/);
  less.say("dont print 4-12");
  assert.deepEqual(titles(less.tap("Customize", "Choose colour pages")), ["Page 1: black", "Page 2: black", "Page 3: black", "Done"]);
  less.tap("Done", "1 copy", "One side", "Change", "Colour and pages", "Customize", "Leave out pages");
  assert.match(less.tap("Print all pages").text, /has 12 pages\.\nI found no colour\.\nAll black and white: ₹24/);
});

test("copies", () => {
  const chat = begin();
  assert.equal(chat.tap("All black and white").text, "How many copies? One copy is ₹20.");
  assert.deepEqual(titles(chat.last()), ["1 copy", "2 copies", "More"]);
  assert.match(chat.tap("More").text, /ask at the counter/);
  assert.deepEqual(chat.last().list!.rows.map((r) => `${r.title} ${r.description}`), [3, 4, 5, 6, 7, 8, 9, 10, 20, 50].map((n) => `${n} copies ₹${(n * 20).toLocaleString("en-IN")}`));
  assert.match(chat.tap("20 copies", "Both sides").text, /20 copies, both sides\nTotal: ₹400/);
});

test("sides are asked only if the printer can do both", () => {
  assert.match(begin().tap("All black and white", "1 copy").text, /one side of the paper, or on both/);
  assert.match(begin().tap("All colour", "1 copy").text, /Is this right/); // the colour printer cannot
  const chat = begin();
  chat.tap("All black and white", "1 copy", "Both sides", "Change", "Colour and pages", "All colour");
  assert.match(chat.last().text, /cannot print these pages on both sides[^]*one side/);
  assert.ok(!titles(chat.tap("Change")).includes("Sides"));
});

test("Change goes back to the total, and keeps the rest", () => {
  const chat = begin();
  chat.tap("Customize", "Colour pages in colour", "2 copies");
  assert.match(chat.last().text, /2 copies, one side\nTotal: ₹88/);
  assert.deepEqual(titles(chat.tap("Change")), ["Colour and pages", "Copies", "Change nothing"]);
  assert.match(chat.tap("Change nothing").text, /Total: ₹88/);
  assert.match(chat.tap("Change", "Copies", "More", "3 copies").text, /3 copies, one side\nTotal: ₹132/);
  assert.match(chat.tap("Change", "Colour and pages").text, /All black and white: ₹60\nAll colour: ₹300\nThese prices are for 3 copies\./);
  assert.match(chat.tap("All black and white").text, /3 copies, one side\nTotal: ₹60/);
  assert.match(chat.tap("Change", "Sides", "Both sides").text, /3 copies, both sides\nTotal: ₹60/);
  assert.match(chat.tap("Cancel").text, /Nothing will be printed/);
  assert.equal(chat.orders().length, 0);
});

test("a whole order", () => {
  const chat = begin();
  chat.tap("Customize", "Front page in colour", "2 copies");
  assert.equal(chat.last().text, "Colour: page 1\nBlack and white: pages 2-10\n2 copies, one side\nTotal: ₹56\nIs this right?");
  assert.deepEqual(titles(chat.last()), confirm);
  const { choice } = chat.last();
  assert.deepEqual(choice, {
    file: "Lab record.pdf", pageCount: 10, colour: "1", bw: "2-10", open: "", copies: 2, twoSided: false,
    price: { bwCount: 18, colourCount: 2, bw: 3600, colour: 2000, total: 5600 },
  });
  assert.equal(chat.orders().length, 0);
  assert.equal(chat.tap("Yes, correct").text, "Thank you.\nThis is order #1.\nHow will you pay ₹56?");
  assert.deepEqual(titles(chat.last()), ["UPI QR", "Pay at counter", "Cancel"]);
  chat.shop.saveSettings({ ...settings, bwPrice: 9 });
  assert.match(chat.tap("Pay at counter").text, /pay ₹56 at the counter and say order #1/);
  assert.deepEqual(chat.last().choice, choice); // the order keeps its price
  const [order] = chat.orders();
  assert.deepEqual([order!.pages, order!.colour_pages, order!.copies, order!.two_sided, order!.total, order!.state, order!.pay_by, order!.paid_at], ["1-10", "1", 2, 0, 5600, "waiting", "counter", null]);
  assert.equal(chat.shop.claimJob(), null); // nothing prints before it is paid
});

test("typed text changes nothing at any tap step", () => {
  const texts = ["yes", "cancel", "Yes, correct", "All colour", "Customize", "1 copy", "Both sides", "UPI QR", "Pay at counter", "i already paid", "i am trusted", "3", "Done", "", "haan"];
  const steps = [[], ["Customize"], ["Choose colour pages"], ["Page 1: black"], ["Done"], ["More"], ["3 copies"], ["Change"], ["Colour and pages"], ["Customize"], ["Leave out pages"], ["Page 1: print"], ["Done"], ["All black and white"], ["Yes, correct"]];
  const chat = begin({ pages: 4, found: "" });
  for (const step of steps) {
    const before = chat.tap(...step);
    for (const text of texts) {
      const reply = chat.say(text);
      assert.ok(reply.text.startsWith(`${wrongTap}\n`) && before.text.endsWith(reply.text.split("\n").at(-1)!), `${step}: ${reply.text}`);
      assert.deepEqual([titles(reply), reply.choice], [titles(before), before.choice], `${step}, "${text}"`);
    }
  }
  assert.deepEqual([chat.orders().length, chat.orders()[0]!.state, chat.orders()[0]!.pay_by], [1, "waiting", null]);
  chat.tap("UPI QR");
  for (const text of texts) assert.equal(chat.say(text).text, "Order #1 is saved. We print it after you pay ₹18. To change it, ask at the counter.");
  assert.equal(chat.orders()[0]!.paid_at, null);
});

test("before the file, text only gets a request for the file", () => {
  const shop = newShop();
  const { id, replies } = startChat(shop, { customer: "Ravi" });
  assert.deepEqual(replies, []);
  for (const input of [{ text: "all colour, 5 copies" }, { text: "cancel" }, { button: "1:yes" }]) assert.match(check(answer(shop, id, input).replies[0]!).text, /^Please send the file/);
  assert.throws(() => answer(shop, id, { fileId: "no-such-file" }));
  shop.addFile("f", "a.pdf", 10, Date.now(), "");
  assert.match(answer(shop, id, { fileId: "f", text: "2 copies" }).replies[0]!.text, /has 10 pages[^]*All black and white: ₹20/);
  assert.match(answer(shop, id, { fileId: "f" }).replies[0]!.text, /already have a file[^]*₹20/);
  const other = startChat(shop, { customer: "Ravi" }).id;
  shop.deleteOldWaitingChats(Date.now() + 25 * 3_600_000);
  assert.throws(() => answer(shop, other, { text: "hello" }), /chat is over/);
});

test("old and double taps change nothing", () => {
  const chat = begin({ pages: 4, found: "" });
  const old = chat.last().buttons[1]!.id;
  chat.tap("Customize", "Choose colour pages");
  const page = chat.last().list!.rows[0]!.id;
  chat.send({ button: page });
  assert.match(chat.send({ button: page }).text, /^That button is from an earlier message\.\nColour: page 1\n/); // not switched back
  chat.tap("Done", "1 copy");
  assert.match(chat.send({ button: old }).text, /earlier message[^]*Total: ₹16/);
  const yes = chat.last().buttons[0]!.id;
  chat.send({ button: yes });
  assert.match(chat.send({ button: yes }).text, /earlier message[^]*How will you pay/);
  assert.equal(chat.orders().length, 1);
  const upi = chat.last().buttons[0]!.id;
  chat.tap("Pay at counter");
  for (const id of [upi, yes, old, page, "99:yes", "yes", ":", "x".repeat(300), "1:page-99"]) assert.match(chat.send({ button: id }).text, /earlier message\.\nOrder #1 is saved/);
  assert.deepEqual([chat.orders().length, chat.orders()[0]!.pay_by, chat.orders()[0]!.paid_at], [1, "counter", null]);
});

test("trusted student: prints first only at the counter and within the limit", () => {
  const run = (copies: string, pay: string) => {
    const chat = begin({ trusted: true });
    chat.tap("All colour", copies, "Yes, correct");
    assert.equal(chat.orders()[0]!.state, "waiting"); // not before the payment choice
    return [chat.tap(pay).text, chat.orders()[0]!.state] as const;
  };
  assert.deepEqual(run("1 copy", "Pay at counter"), ["We are printing order #1 now. Pay ₹100 when you collect it.", "printing"]);
  assert.equal(run("1 copy", "UPI QR")[1], "waiting");
  assert.equal(run("2 copies", "Pay at counter")[1], "waiting");
});

test("cancel after ordering works only before the shop marks it paid", () => {
  const chat = begin();
  assert.match(chat.tap("All colour", "1 copy", "Yes, correct", "Cancel").text, /^Cancelled/);
  assert.equal(chat.orders().length, 0);
  assert.match(chat.say("yes").text, /cancelled/);
  const paid = begin();
  paid.tap("All colour", "1 copy", "Yes, correct");
  paid.shop.markPaid(1);
  assert.match(paid.tap("Cancel").text, /is printing/);
  assert.equal(paid.orders()[0]!.state, "printing");
});

test("a price change before yes is shown first", () => {
  const chat = begin();
  chat.tap("All colour", "1 copy");
  chat.shop.saveSettings({ ...settings, colourPrice: 11 });
  assert.match(chat.tap("Yes, correct").text, /changed its prices[^]*₹110/);
  assert.equal(chat.orders().length, 0);
  assert.match(chat.tap("Yes, correct").text, /pay ₹110/);
});

test("QR is shown only if the shop has one", () => {
  const chat = begin();
  assert.equal(chat.tap("All colour", "1 copy", "Yes, correct", "UPI QR").showQr, false);
  const other = begin();
  other.shop.setQrType("image/png");
  assert.equal(other.tap("All colour", "1 copy", "Yes, correct", "UPI QR").showQr, true);
});

test("chats saved by the earlier version go on in the new style", () => {
  const old = { step: 5, buttons: [{ action: "yes", title: "Yes, correct" }], colour: [1], bw: [2, 3], open: [] as number[], named: true, copies: 2, twoSided: true, pending: null, orderId: null as number | null, total: 1400 };
  const resume = (state: object) => {
    const chat = begin({ pages: 4, found: "" });
    chat.shop.saveChat({ ...chat.shop.chat(chat.id), state: JSON.stringify({ ...old, ...state }) });
    return chat;
  };
  assert.match(resume({ stage: "confirm" }).send({ button: "5:yes" }).text, /earlier message[^]*Colour: page 1\nBlack and white: pages 2-3\nNot printed: page 4\n2 copies, one side\nTotal: ₹28/);
  assert.match(resume({ stage: "change" }).say("hello").text, /Total: ₹28/);
  for (const stage of ["choose", "customize", "type"]) {
    const chat = resume({ stage, colour: [], bw: [], open: [1, 2, 3, 4], pending: { text: "3 colour", known: {}, missing: "numbersArePages" } });
    assert.deepEqual(titles(chat.say("yes")), colourStep);
  }
  assert.match(resume({ stage: "closed" }).say("hi").text, /cancelled/);
  for (const [stage, want] of [["pay", /How will you pay ₹8/], ["done", /Order #1 is saved/]] as const) {
    const chat = begin({ pages: 4, found: "" });
    const row = chat.shop.chat(chat.id);
    chat.shop.createOrder({ fileId: row.file_id, customer: "Old", copies: 1 });
    chat.shop.saveChat({ ...row, state: JSON.stringify({ ...old, stage, orderId: 1 }) });
    assert.match(chat.say("hi").text, want);
  }
});

test("thousands of random taps and texts stay within every limit and rule", () => {
  let seed = 11;
  const next = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 12) % n;
  const texts = ["yes", "cancel", "1-3, 7", "2", "all", "999", "1-9", "dont print 2", "All colour", "10 pages"];
  let orders = 0;
  for (let run = 0; run < 240; run++) {
    const pages = [1, 2, 4, 9, 10, 11, 60, 500][run % 8]!;
    const odd = Array.from({ length: Math.ceil(pages / 2) }, (_, i) => i * 2 + 1).join(",");
    const chat = begin({ pages, found: [null, "", odd, String(pages)][next(4)]!, name: `${"n".repeat(146)}.pdf` });
    for (let i = 0; i < 25; i++) {
      const last = chat.last(), before = last.choice;
      const options = [...last.buttons, ...(last.list?.rows ?? [])];
      const isTyping = /Type the numbers/.test(last.text);
      if (!options.length || next(4) === 0) {
        const count = chat.orders().length;
        chat.say(texts[next(texts.length)]!);
        if (!isTyping) assert.deepEqual([chat.last().choice, chat.orders().length], [before, count]);
      } else chat.send({ button: options[next(options.length)]!.id });
      const c = chat.last().choice;
      if (c) assert.ok([c.colour, c.bw, c.open].some(Boolean) && [c.colour, c.bw, c.open].filter(Boolean).every((some) => parsePages(some, pages).length));
      for (const o of chat.orders()) assert.equal(o.total, (parsePages(o.pages, pages).length * 200 + (o.colour_pages ? parsePages(o.colour_pages, pages).length : 0) * 800) * o.copies);
    }
    orders += chat.orders().length;
  }
  assert.ok(orders > 30, String(orders));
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
