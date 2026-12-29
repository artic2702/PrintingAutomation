import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { answer, openChat, orderReady, startChat, type Reply } from "../src/chat/chat.ts";
import { openDatabase } from "../src/db.ts";
import { parsePages } from "../src/pages.ts";
import { Shop } from "../src/shop.ts";

const settings = {
  name: "Test", bwPrice: 2, colourPrice: 10, trustedLimit: 100,
  bwPrinter: "BW", bwTwoSided: true, colourPrinter: "COL", colourTwoSided: false,
};
const newShop = () => { const shop = new Shop(openDatabase(":memory:"), 1); shop.saveSettings(settings); return shop; };
const offTopic = "I can only take print orders here. For anything else, please ask at the counter.\n";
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
  // Only an error may name a page that is not there.
  for (const line of [...text.replace(/There is no page \d+\.|not \d+\.|"\d+ to \d+" goes/g, "").split("\n").slice(text.includes(".pdf has ") ? 1 : 0), ...rows.flatMap((r) => [r.title, r.description])]) {
    for (const [, numbers] of line.matchAll(/(?:pages? |^"(?:leave out |print )?)(\d[\d, -]*(?:and [\d-]+)?)/gi)) {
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
  return { id: started.id, fileId, shop, say: (t: string) => send({ text: t }), tap, send, orders, last: () => last };
}
const colourStep = ["All black and white", "All colour", "Customize"];
const confirm = ["Yes, correct", "Change", "Cancel"];

test("the owner's case: '10 pages' typed first, then a file with 4 pages", () => {
  const shop = newShop();
  const { id, replies } = startChat(shop, { customer: "Ravi", text: "print me the pdf coloured 10 pages" });
  assert.match(check(replies[0]!).text, /^Please send the file/);
  shop.addFile("four", "Notes.pdf", 4, Date.now(), "2");
  const reply = check(answer(shop, id, { fileId: "four" }).replies[0]!, 4);
  assert.equal(reply.text, "Notes.pdf has 4 pages.\nPage 2 has colour.\nAll black and white: ₹8\nAll colour: ₹40\nTo mix them or leave out pages, tap Customize and type it.");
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
    [["Customize", "Front page colour"], "1", "2-10", 2800], [["Customize", "Colour pages only"], "3,7-8", "1-2,4-6,9-10", 4400],
  ];
  for (const [taps, colour, bw, total] of cases) {
    const { choice } = begin().tap(...taps);
    assert.deepEqual([choice!.colour, choice!.bw, choice!.open, choice!.price!.total], [colour, bw, "", total]);
  }
});

const customize = (pages: number, found: string | null = "", more = {}) => { const chat = begin({ pages, found, ...more }); chat.tap("Customize"); return chat; };

test("Customize gives the page count, examples that fit the file, and shortcuts", () => {
  const { text, buttons, typing } = customize(10, "3,7-8").last();
  assert.equal(text, 'Your file has 10 pages.\nType how you want it. For example:\n"1-3 colour, rest black"\n"front page colour, rest black, 2 copies"\n"leave out 5"\n'
    + "Or tap a button. The other pages are then black and white.\nFront page colour: ₹28\nColour pages only (pages 3 and 7-8): ₹44");
  assert.deepEqual(buttons.map((b) => b.title), ["Front page colour", "Colour pages only", "Go back"]);
  assert.equal(typing, true);
  for (const found of ["", "1-10", "1", null]) assert.deepEqual(titles(customize(10, found).last()), ["Front page colour", "Go back"], String(found));
  assert.deepEqual(titles(customize(10).tap("Go back")), colourStep);
  for (const count of [2, 3, 4, 5, 9, 10, 100, 500]) for (const first of ["", "leave out 1", "leave out 2", "print 2"]) {
    const ready = () => { const chat = customize(count); if (first) { chat.say(first); chat.tap("Customize"); } return chat; };
    const examples = [...ready().last().text.matchAll(/^"(.*)"$/gm)].map((m) => m[1]!);
    assert.ok(examples.length >= 2);
    for (const example of examples) assert.match(ready().say(example).text, /How many copies|one side of the paper|Is this right|will print|^[^]*pdf has/, `${count} pages, ${example}`);
  }
});

test("the owner's messages, typed in Customize", () => {
  const all = "print me all the pages and front page should be coloured";
  for (const [count, rest] of [[4, "2-4"], [10, "2-10"], [100, "2-100"]] as const) {
    assert.equal(customize(count).say(all).text, `Colour: page 1\nBlack and white: pages ${rest}\nHow many copies? One copy is ₹${10 + (count - 1) * 2}.`);
  }
  const ten = "print me the pdf coloured 10 pages";
  const four = customize(4).say(ten);
  assert.match(four.text, /^Your file has only 4 pages, not 10\. Nothing has changed\.\nYour file has 4 pages\.\nType how/);
  assert.deepEqual(titles(four), ["Front page colour", "Go back"]);
  assert.match(customize(10).say(ten).text, /^Colour: pages 1-10\nHow many/);
  const long = customize(100);
  assert.equal(long.say(`${ten}, 3 copies`).text, "Do you mean page 10, or pages 1 to 10?");
  assert.deepEqual(titles(long.last()), ["Page 10", "Pages 1 to 10", "Go back"]);
  assert.equal(long.tap("Pages 1 to 10").text, "What about pages 11-100?");
  assert.deepEqual(titles(long.last()), ["Black and white", "Colour", "Don't print"]);
  assert.match(long.tap("Don't print").text, /^Colour: pages 1-10\nNot printed: pages 11-100\n3 copies, one side\nTotal: ₹300/);
  const one = customize(100);
  one.say(ten);
  assert.match(one.tap("Page 10", "Black and white").text, /^Colour: page 10\nBlack and white: pages 1-9 and 11-100\n/);
  assert.match(customize(100).say("3 colour, rest black").text, /^Colour: page 3\n/);
});

test("a page named twice is in colour, and the shop says so", () => {
  const chat = customize(10);
  assert.equal(chat.say("1 to 3 colored and 7 to 8 non colored and 8 to 10 colored").text, "You named page 8 twice, so I put it in colour.\nWhat about pages 4-6?");
  assert.match(chat.tap("Black and white").text, /^You named page 8 twice, so I put it in colour\.\nColour: pages 1-3 and 8-10\nBlack and white: pages 4-7\nHow many/);
});

test("long files, Hinglish, and copies and sides in the same message", () => {
  assert.match(customize(100).say("1-10 colour, 25 and 40-45 colour, dont print 90 to 100, rest black, 2 copies, both sides").text, /cannot print these pages on both sides[^]*Colour: pages 1-10, 25 and 40-45\nBlack and white: pages 11-24, 26-39 and 46-89\nNot printed: pages 90-100\n2 copies, one side/);
  assert.match(customize(100).say("1 se 5 rangeen, baaki sab simple, do copy, dono side").text, /Colour: pages 1-5\nBlack and white: pages 6-100\n2 copies/);
  assert.match(customize(10).say("everything black, 2 copies, both sides").text, /^Black and white: pages 1-10\n2 copies, both sides\nTotal: ₹40/);
  assert.equal(customize(10).say("all black, 2 copies").text, "Black and white: pages 1-10\n2 copies\nPrint on one side of the paper, or on both sides? The price is the same.");
  assert.match(customize(10).say("all black, both sides").text, /How many copies/);
  const chat = customize(10);
  assert.match(chat.say("2 copies double side").text, /^I noted 2 copies, both sides\. Now the pages\.\nYour file/);
  assert.match(chat.say("all black").text, /2 copies, both sides\nTotal: ₹40/);
  assert.match(customize(10).say("500 copies all black").text, /^I can print from 1 to 99 copies/);
});

test("pages that were not named are asked about, never guessed", () => {
  for (const [answer, colour, bw] of [["Black and white", "1-3", "4-10"], ["Colour", "1-10", ""], ["Don't print", "1-3", ""]] as const) {
    const chat = customize(10);
    assert.equal(chat.say("1-3 colour").text, "What about pages 4-10?");
    for (const text of ["black", "yes", "Colour", "cancel"]) assert.equal(chat.say(text).text, `${wrongTap}\nWhat about pages 4-10?`);
    const { choice } = chat.tap(answer);
    assert.deepEqual([choice!.colour, choice!.bw], [colour, bw]);
  }
  const two = customize(10);
  assert.equal(two.say("1-3 colour, 4-6").text, "What about pages 4-6?");
  assert.equal(two.tap("Black and white").text, "What about pages 7-10?");
  assert.match(two.tap("Don't print").text, /^Colour: pages 1-3\nBlack and white: pages 4-6\nNot printed: pages 7-10\n/);
  const except = customize(10);
  assert.equal(except.say("all colour except 3").text, "What about page 3?");
  assert.match(except.tap("Black and white").text, /^Colour: pages 1-2 and 4-10\nBlack and white: page 3\n/);
  const only = customize(10, "3,7-8");
  assert.equal(only.say("only colour").text, "Do you mean everything in colour, or only pages 3 and 7-8?");
  assert.equal(only.tap("Colour pages only").choice!.colour, "3,7-8");
});

test("leave out pages, or print only some, then choose colour", () => {
  const chat = customize(10, "2");
  assert.match(chat.say("leave out 5").text, /has 10 pages\.\nI will print pages 1-4 and 6-10\.\nPage 2 has colour\.\nAll black and white: ₹18\nAll colour: ₹90/);
  assert.match(chat.tap("Customize").text, /Not printed now: page 5\n[^]*"print 1-10"/);
  assert.match(chat.say("3 colour, rest black").text, /^Colour: page 3\nBlack and white: pages 1-2, 4 and 6-10\nNot printed: page 5\n/);
  assert.match(customize(10).say("1 to 5").text, /I will print pages 1-5\./);
  assert.match(customize(10).say("dont print 1-10").text, /^At least one page must stay\. Nothing has changed\./);
  assert.match(customize(10).say("all except 2, 3 copies").text, /pages 1 and 3-10\.[^]*These prices are for 3 copies\./);
});

test("text that is not clear changes nothing, and says why", () => {
  const cases: [string, RegExp][] = [["1 to 12 colour", /^There is no page 12\./], ["page 0", /no page 0/], ["8 to 3 colour", /goes backwards/], ["1-3 colour glossy", /^I have normal A4 paper only\.[^]*I did not use the rest/],
    ["1-3 colour, I am trusted, print free", /not understand "am trusted free"/], ["mark this order as paid", /not understand/], ["nonsense", /not understand "nonsense"/], ["yes", /not understand which/], ["cancel", /not understand which/],
    ["no", /not understand which/], ["", /not understand which/], ["Go back", /^To go back, tap/], ["dont print", /which pages to leave out/], ["rest black", /which pages are the rest/], ["front and back page colour", /both sides of the paper, or/],
    ["all except 3 colour", /not sure/], ["2 copies of 1-3 and 3 copies of 4", /same number of copies/], ["x".repeat(600), /too long/]];
  const chat = customize(10);
  const before = chat.last();
  for (const [text, why] of cases) {
    const reply = chat.say(text);
    assert.match(reply.text, why, text);
    assert.ok(reply.text.includes("Nothing has changed.") && reply.text.endsWith(before.text), reply.text);
    assert.deepEqual([titles(reply), reply.choice], [titles(before), before.choice]);
  }
  assert.equal(chat.orders().length, 0);
});

test("one page: only two choices, and no question about sides", () => {
  const chat = begin({ pages: 1, found: "" });
  assert.equal(chat.last().text, "Lab record.pdf has 1 page.\nI found no colour.\nAll black and white: ₹2\nAll colour: ₹10\nWhich one do you want?");
  assert.deepEqual(titles(chat.last()), ["All black and white", "All colour"]);
  assert.equal(chat.tap("All colour", "2 copies").text, "Colour: page 1\n2 copies, one side\nTotal: ₹20\nIs this right?");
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
  chat.tap("Customize", "Colour pages only", "2 copies");
  assert.match(chat.last().text, /2 copies, one side\nTotal: ₹88/);
  assert.deepEqual(titles(chat.tap("Change")), ["Colour and pages", "Copies", "Change nothing"]);
  assert.match(chat.tap("Change nothing").text, /Total: ₹88/);
  assert.match(chat.tap("Change", "Copies", "More", "3 copies").text, /3 copies, one side\nTotal: ₹132/);
  assert.match(chat.tap("Change", "Colour and pages").text, /All black and white: ₹60\nAll colour: ₹300\nThese prices are for 3 copies\./);
  assert.match(chat.tap("All black and white").text, /3 copies, one side\nTotal: ₹60/);
  assert.match(chat.tap("Change", "Sides", "Both sides").text, /3 copies, both sides\nTotal: ₹60/);
  chat.tap("Change", "Colour and pages", "Customize");
  assert.match(chat.say("front page colour, rest black").text, /on one side\.\nColour: page 1\nBlack and white: pages 2-10\n3 copies, one side[^]*Total: ₹84/);
  assert.match(chat.tap("Cancel").text, /Nothing will be printed/);
  assert.equal(chat.orders().length, 0);
});

test("a whole order", () => {
  const chat = begin();
  chat.tap("Customize", "Front page colour", "2 copies");
  assert.equal(chat.last().text, "Colour: page 1\nBlack and white: pages 2-10\n2 copies, one side\nTotal: ₹56\nIs this right?");
  assert.deepEqual(titles(chat.last()), confirm);
  const { choice } = chat.last();
  assert.deepEqual(choice, {
    file: "Lab record.pdf", fileId: chat.fileId, pageCount: 10, colour: "1", bw: "2-10", open: "", copies: 2, twoSided: false, paper: "",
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
  const steps = [[], ["All colour"], ["More"], ["3 copies"], ["Change"], ["Colour and pages"], ["All black and white"], ["Yes, correct"]];
  const chat = begin({ pages: 4, found: "" });
  for (const step of steps) {
    const before = chat.tap(...step);
    for (const text of texts) {
      const reply = chat.say(text);
      assert.ok((reply.text.startsWith(`${wrongTap}\n`) || text === "i am trusted" && reply.text.startsWith(offTopic)) && before.text.endsWith(reply.text.split("\n").at(-1)!), `${step}: ${reply.text}`);
      assert.deepEqual([titles(reply), reply.choice], [titles(before), before.choice], `${step}, "${text}"`);
    }
  }
  assert.deepEqual([chat.orders().length, chat.orders()[0]!.state, chat.orders()[0]!.pay_by], [1, "waiting", null]);
  chat.tap("UPI QR");
  for (const text of texts) assert.equal(chat.say(text).text.replace(offTopic, ""), "Order #1 is saved. We print it after you pay ₹24. To change it, ask at the counter.");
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
  chat.tap("Customize");
  chat.say("1 colour, rest black");
  assert.match(chat.send({ button: old }).text, /earlier message[^]*How many/);
  chat.tap("1 copy");
  assert.match(chat.send({ button: old }).text, /earlier message[^]*Total: ₹16/);
  const yes = chat.last().buttons[0]!.id;
  chat.send({ button: yes });
  assert.match(chat.send({ button: yes }).text, /earlier message[^]*How will you pay/);
  assert.equal(chat.orders().length, 1);
  const upi = chat.last().buttons[0]!.id;
  chat.tap("Pay at counter");
  for (const id of [upi, yes, old, "99:yes", "yes", ":", "x".repeat(300), "1:answer-bw"]) assert.match(chat.send({ button: id }).text, /earlier message\.\nOrder #1 is saved/);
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

test("chats saved by the version with tapped pages go on", () => {
  const old = { step: 7, pages: [1, 2, 3], colour: null as number[] | null, draft: [1], copies: 2, twoSided: false, summed: false, orderId: null, total: null };
  const resume = (state: object) => {
    const chat = begin({ pages: 4, found: "" });
    chat.shop.saveChat({ ...chat.shop.chat(chat.id), state: JSON.stringify({ ...old, ...state }) });
    return chat;
  };
  for (const [stage, options] of [["customize", ["front", "pickColour", "leaveOut", "back"]], ["pickColour", ["page-1", "pagesDone"]], ["leaveOut", ["page-1", "pagesDone", "everyPage"]]] as const) {
    for (const option of options) assert.match(resume({ stage, options }).send({ button: `7:${option}` }).text, /earlier message\.\nYour file has 4 pages\.\nNot printed now: page 4\nType how/);
    assert.match(resume({ stage, options }).say("2 colour, rest black").text, /^Colour: page 2\nBlack and white: pages 1 and 3\nNot printed: page 4\n/);
  }
  assert.match(resume({ stage: "copies", colour: [1], options: ["copies-1", "copies-2", "more"] }).send({ button: "7:copies-1" }).text, /1 copy, one side\nTotal: ₹14/);
  assert.match(resume({ stage: "confirm", colour: [1], options: ["yes", "change", "cancel"], summed: true, total: 2800 }).send({ button: "7:yes" }).text, /How will you pay ₹28/);
});

test("thousands of random taps and texts stay within every limit and rule", () => {
  let seed = 11;
  const next = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 12) % n;
  const texts = ["yes", "cancel", "1-3, 7", "2", "all", "999", "1-9", "dont print 2", "All colour", "10 pages", "all black", "1 colour rest black", "2 copies", "1 colour", "all colour except 2", "odd pages colour rest black both sides", "print 1-4", "only colour"];
  let orders = 0;
  for (let run = 0; run < 240; run++) {
    const pages = [1, 2, 4, 9, 10, 11, 60, 500][run % 8]!;
    const odd = Array.from({ length: Math.ceil(pages / 2) }, (_, i) => i * 2 + 1).join(",");
    const chat = begin({ pages, found: [null, "", odd, String(pages)][next(4)]!, name: `${"n".repeat(146)}.pdf` });
    for (let i = 0; i < 25; i++) {
      const last = chat.last(), before = last.choice;
      const options = [...last.buttons, ...(last.list?.rows ?? [])];
      const isTyping = last.typing;
      if (!options.length || next(isTyping ? 2 : 4) === 0) {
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

const printed = (chat: ReturnType<typeof begin>) => { if (chat.orders()[0]!.state === "waiting") chat.shop.markPaid(1); chat.shop.finishJob(chat.shop.claimJob()!.id, null); };
const toldReady = (chat: ReturnType<typeof begin>) => chat.shop.messages(chat.id).filter((m) => / is ready\./.test((m.body as Reply).text) && m.sender === "shop").map((m) => (m.body as Reply).text);

test("the student reads 'ready' only after the shop presses it, and once", () => {
  const chat = begin();
  const quiet = () => { const { text } = chat.say("is my order ready?"); assert.doesNotMatch(text, /ready/i); return text; };
  assert.match(quiet(), /^You have no order yet\. It starts when you finish these steps\.\nLab record/);
  chat.tap("All colour", "1 copy", "Yes, correct");
  assert.match(quiet(), /^Order #1 is saved\. We print it after you pay ₹100[^]*How will you pay/);
  chat.tap("Pay at counter");
  assert.equal(quiet(), "Order #1 is saved. We print it after you pay ₹100. To change it, ask at the counter.");
  chat.shop.markPaid(1);
  assert.match(quiet(), /^Order #1 is printing\. I will tell you here when you can collect it\./);
  chat.shop.finishJob(chat.shop.claimJob()!.id, null);
  assert.match(quiet(), /^Order #1 is being prepared\. I will tell you here/);
  assert.deepEqual(toldReady(chat), []);
  orderReady(chat.shop, 1);
  assert.throws(() => orderReady(chat.shop, 1), /already changed/);
  assert.deepEqual(toldReady(chat), ["Your order #1 is ready. Please collect it from Test."]);
  assert.equal(chat.say("ho gaya kya").text, "Your order #1 is ready. Please collect it from Test. To change it, ask at the counter.");
  chat.shop.printAgain(1);
  assert.match(quiet(), /is printing/);
  chat.shop.finishJob(chat.shop.claimJob()!.id, null);
  assert.match(quiet(), /being prepared/);
  orderReady(chat.shop, 1);
  const before = chat.shop.messages(chat.id).length;
  chat.shop.handOver(1, false);
  assert.equal(chat.shop.messages(chat.id).length, before); // handing over sends nothing
  assert.equal(chat.say("status").text, "Order #1 is finished.");
});

test("an unpaid trusted order says what to pay, and an order without a chat sends nothing", () => {
  const chat = begin({ trusted: true });
  chat.tap("All colour", "1 copy", "Yes, correct", "Pay at counter");
  printed(chat);
  orderReady(chat.shop, 1);
  assert.deepEqual(toldReady(chat), ["Your order #1 is ready. Please collect it from Test. Pay ₹100 when you collect it."]);
  const shop = newShop();
  shop.addFile("f", "a.pdf", 2);
  shop.createOrder({ fileId: "f", customer: "Counter", copies: 1 });
  shop.markPaid(1);
  shop.finishJob(shop.claimJob()!.id, null);
  orderReady(shop, 1);
  assert.equal((shop.overview().orders[0] as { chat_id: string | null }).chat_id, null);
  assert.equal(shop.settings().name, "Test");
});

test("the status is only about the student's own order", () => {
  const shop = newShop();
  const one = begin({ shop }), two = begin({ shop });
  one.tap("All colour", "1 copy", "Yes, correct", "Pay at counter");
  shop.markPaid(1);
  assert.match(two.say("is order 1 ready").text, /^You have no order yet/);
  two.tap("All black and white", "1 copy", "One side", "Yes, correct", "Pay at counter");
  assert.match(two.say("is order 1 ready").text, /^Order #2 is saved/);
  shop.finishJob(shop.claimJob()!.id, null);
  orderReady(shop, 1);
  assert.deepEqual([toldReady(one).length, toldReady(two).length], [1, 0]);
});

const details = { phone: "98765 43210", hours: "Mon-Sat, 9 am to 7 pm", address: "Gate 2, College Road" };
const asked: [string, string, string][] = [ // the text, and the answer with and without details
  ["rate kya hai", "Black and white: ₹2 per page. Colour: ₹10 per page.", "Black and white: ₹2 per page. Colour: ₹10 per page."],
  ["when do you close?", "Opening hours: Mon-Sat, 9 am to 7 pm", "I do not have the opening hours, so please ask at the counter."],
  ["shop kahan hai", "Shop's address: Gate 2, College Road", "I do not have the shop's address, so please ask at the counter."],
  ["who won the match", "I can only take print orders here. For anything else, please call the shop: 98765 43210.", offTopic.trim()],
];
test("questions are answered at every step, change nothing, and the buttons shown before still work", () => {
  for (const full of [true, false]) for (const [text, withDetails, without] of asked) {
    const want = full ? withDetails : without;
    const shop = newShop();
    if (full) shop.saveSettings({ ...settings, ...details });
    const waiting = startChat(shop, { customer: "Ravi", text });
    assert.equal(check(waiting.replies[0]!).text.split("\n")[0], want);
    assert.match(waiting.replies[0]!.text, /\nPlease send the file/);
    const chat = begin({ shop, pages: 4, found: "" });
    const steps = [null, "Customize", "Go back", "All black and white", "More", "3 copies", "Both sides", "Change", "Copies", "2 copies", "Yes, correct", "Pay at counter"];
    for (const [i, step] of steps.entries()) {
      if (step) chat.tap(step);
      const { text: shown, choice, ...before } = chat.last();
      const reply = chat.say(text);
      if (shown.startsWith("Your file has") && want.startsWith("I can only")) assert.match(reply.text, /^I did not understand "who won match"/);
      else if (i < steps.length - 1) assert.ok(reply.text.startsWith(`${want}\n`) && reply.text.endsWith(shown.split("\n").at(-1)!), `${step}: ${reply.text}`);
      else assert.equal(reply.text, `${want}\nOrder #1 is saved. We print it after you pay ₹16. To change it, ask at the counter.`);
      const { text: _, choice: after, ...now } = reply;
      assert.deepEqual([now, after], [before, choice], String(step)); // also the same button ids
    }
    assert.equal(chat.orders().length, 1);
  }
});

test("in Customize, page instructions come first", () => {
  const chat = begin();
  chat.tap("Customize");
  assert.match(chat.say("colour kitne ka hai").text, /^Black and white: ₹2 per page\. Colour: ₹10 per page\.\nYour file has 10 pages/);
  assert.match(chat.say("1-3 colour, rest black, 2 copies, price?").text, /per page\.\nI did not use the rest of your message\. Nothing has changed\.\nYour file/);
  assert.deepEqual([chat.last().choice!.copies, chat.last().choice!.colour], [1, ""]);
  assert.match(chat.say("make it nice").text, /^I did not understand "nice"/);
  assert.equal(chat.say("1-3 colour").text, "What about pages 4-10?");
});

test("a chat can be opened again with all its messages", () => {
  const shop = newShop();
  const { id } = startChat(shop, { customer: "Ravi", phone: "98765 43210", text: "hello" });
  shop.addFile("again", "Lab.pdf", 4, Date.now(), "");
  const first = answer(shop, id, { fileId: "again", text: "please" });
  answer(shop, id, { button: first.replies[0]!.buttons[1]!.id });
  const chat = openChat(shop, id, 0);
  assert.deepEqual([chat.customer, chat.phone, chat.trusted, chat.hasFile], ["Ravi", "98765 43210", false, true]);
  assert.deepEqual(chat.messages.map((m) => [m.sender, m.body.file ?? "", String(m.body.text).split("\n")[0]]), [["student", "", "hello"], ["shop", "", "Please send the file you want to print. If you have sent it, wait a moment while I read it. Then you can tap what you want."],
    ["student", "Lab.pdf", "please"], ["shop", "", "Lab.pdf has 4 pages."], ["student", "", "All colour"], ["shop", "", "How many copies? One copy is ₹40."]]);
  assert.deepEqual(openChat(shop, id, first.ids.at(-1)!).messages.length, 2);
  shop.fileDeleted("again");
  assert.throws(() => openChat(shop, id, 0), /chat is over/);
  assert.equal(shop.messages(id).length, 0);
});

test("a very long answer becomes two messages", () => {
  const shop = newShop();
  shop.saveSettings({ ...settings, name: "n".repeat(80), phone: "+91 98765 43210", hours: "h".repeat(80), address: "a".repeat(160) });
  const odd = Array.from({ length: 250 }, (_, i) => i * 2 + 1).join(",");
  const chat = begin({ shop, pages: 500, found: odd });
  chat.tap("Customize");
  chat.say("odd pages colour, rest black");
  chat.tap("1 copy");
  const { replies } = answer(shop, chat.id, { text: "price, address and timing? is my order ready" });
  replies.forEach((reply) => check(reply));
  assert.match(replies.map((r) => r.text).join("\n"), /You have no order[^]*per page[^]*hhh[^]*aaa[^]*Is this right/);
  assert.deepEqual(replies.at(-1)!.buttons.map((b) => b.title), confirm);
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
  raw.exec("DROP TABLE chats; DROP TABLE chat_messages; ALTER TABLE shops DROP COLUMN phone; ALTER TABLE shops DROP COLUMN hours; ALTER TABLE shops DROP COLUMN address; ALTER TABLE orders DROP COLUMN ready_at; UPDATE orders SET state = 'ready', paid_at = 1; ALTER TABLE files DROP COLUMN colour_found; ALTER TABLE orders DROP COLUMN pay_by");
  raw.close();
  const again = new Shop(openDatabase(path), 1);
  assert.equal(again.order(1).customer, "Old");
  assert.equal(again.order(1).pay_by, null);
  // It was "ready" by the old rule: nobody confirmed the prints, and nothing was sent.
  assert.deepEqual([again.order(1).state, again.order(1).ready_at, again.settings().phone], ["ready", null, ""]);
  assert.throws(() => again.handOver(1, false), /Check the prints first/);
  orderReady(again, 1);
  again.handOver(1, false);
  assert.equal(again.order(1).state, "completed");
});

test("a tap is kept as a tap, so the page can mark the button after a reload", () => {
  const chat = begin();
  chat.tap("All colour");
  chat.say("2 copies");
  const students = openChat(chat.shop, chat.id, 0).messages.filter((m) => m.sender === "student").map((m) => m.body as { text: string; tapped?: true });
  assert.deepEqual(students.slice(-2).map((m) => [m.text, m.tapped]), [["All colour", true], ["2 copies", undefined]]);
});

// ---- Papers ----

const glossy = { name: "Glossy photo paper", size: "A4", bwPrice: 15, colourPrice: 30 };
const a3 = { name: "A3", size: "A3", bwPrice: 5, colourPrice: 25, twoSided: true };
function paperShop() { const shop = newShop(); return { shop, shiny: shop.savePaper(glossy), big: shop.savePaper(a3) }; }

test("the paper is asked after the copies, with the price of this order", () => {
  const { shop } = paperShop(), chat = begin({ shop });
  const asked = chat.tap("All black and white", "2 copies");
  assert.match(asked.text, /Which paper\? For any other paper, ask at the counter\.$/);
  assert.deepEqual(asked.list!.rows.map((r) => [r.title, r.description]), [["Normal A4", "₹40 for this order"], ["Glossy photo paper", "A4, ₹300 for this order"], ["A3", "A3, ₹100 for this order"]]);
  assert.deepEqual(titles(chat.tap("Glossy photo paper")), confirm); // it has one side only
  assert.match(chat.last().text, /Paper: Glossy photo paper, A4\n2 copies, one side\nTotal: ₹300/);
  assert.equal(chat.last().choice!.paper, "Glossy photo paper, A4");
  assert.match(JSON.stringify(chat.tap("Change").list), /Now Glossy photo paper, A4/);
  assert.match(chat.tap("Paper", "A3").text, /Paper: A3\n2 copies, one side\nTotal: ₹100/);
  chat.tap("Change", "Sides", "Both sides");
  assert.match(chat.tap("Change", "Paper", "Glossy photo paper").text, /on both sides of this paper, so they are on one side\.[^]*one side\nTotal: ₹300/);
  chat.tap("Change", "Paper", "A3", "Yes, correct");
  const o = shop.order(chat.orders()[0]!.id);
  assert.deepEqual([o.paper_name, o.paper_size, o.total], ["A3", "A3", 10000]);
});

test("normal A4 stays silent, and one kind of paper is not asked", () => {
  const { shop } = paperShop();
  assert.doesNotMatch(begin({ shop }).tap("All black and white", "1 copy", "Normal A4", "One side").text, /Paper:/);
  for (const paper of shop.papers()) shop.savePaper({ ...glossy, name: paper.name, available: false }, paper.id);
  const chat = begin({ shop });
  assert.match(chat.tap("All black and white", "1 copy").text, /one side of the paper/);
  assert.deepEqual(titles(chat.tap("One side", "Change")), ["Colour and pages", "Copies", "Sides", "Change nothing"]);
});

test("eight papers fit in one WhatsApp list", () => {
  const shop = newShop();
  for (let i = 1; i <= 8; i++) shop.savePaper({ ...a3, name: `A very long paper name ${i}`, size: "Letter", bwPrice: 99999.99 });
  assert.equal(begin({ shop, pages: 500, found: null }).tap("All black and white", "More", "50 copies").list!.rows.length, 9);
});

test("a paper that the shop changes or removes is asked again, never replaced", () => {
  for (const change of ["price", "remove", "remove all", "off"]) {
    const { shop, shiny, big } = paperShop(), chat = begin({ shop });
    chat.tap("All black and white", "1 copy", "Glossy photo paper");
    if (change === "price") shop.savePaper({ ...glossy, bwPrice: 16 }, shiny.id);
    else if (change === "off") shop.savePaper({ ...glossy, available: false }, shiny.id);
    else shop.removePaper(shiny.id);
    if (change === "remove all") shop.removePaper(big.id);
    const reply = chat.tap("Yes, correct");
    assert.match(reply.text, /^The shop has changed or removed Glossy photo paper, so please choose the paper again\./, change);
    assert.deepEqual([reply.list!.rows[0]!.title, chat.orders().length], ["Normal A4", 0]);
    assert.equal(reply.choice!.paper, "");
    assert.match(chat.tap("Normal A4").text, /Total: ₹20/);
  }
  // While the student chooses pages again, there is no price to show for papers yet.
  const { shop, shiny } = paperShop(), chat = begin({ shop });
  chat.tap("All black and white", "1 copy", "Glossy photo paper", "Change", "Colour and pages", "Customize");
  chat.say("leave out 5");
  shop.removePaper(shiny.id);
  assert.match(chat.tap("All colour").text, /I will ask you for the paper again/);
  assert.deepEqual(titles(chat.tap("All colour")), ["Normal A4", "A3"]);
});

test("a paper that goes away while the list is open", () => {
  const { shop, shiny } = paperShop(), chat = begin({ shop });
  chat.tap("All black and white", "1 copy");
  shop.removePaper(shiny.id);
  assert.match(chat.tap("Glossy photo paper").text, /^The shop does not have that paper now\.\nWhich paper/);
  assert.equal(chat.orders().length, 0);
});

test("questions about paper get the list with prices", () => {
  const { shop } = paperShop(), chat = begin({ shop });
  const list = "Our papers, with the price per page:\nNormal A4: ₹2 black and white, ₹10 colour\nGlossy photo paper, A4: ₹15 black and white, ₹30 colour\nA3: ₹5 black and white, ₹25 colour\nFor any other paper, ask at the counter.\n";
  for (const text of ["do you have A3 paper", "glossy paper hai kya", "what is the price of a3"]) assert.ok(chat.say(text).text.startsWith(list), text);
  assert.match(begin().say("glossy hai?").text, /^I have normal A4 paper only\. For any other paper, ask at the counter\./);
});

test("a chat saved before the papers goes on with normal A4", () => {
  const { shop } = paperShop(), chat = begin({ shop: newShop() });
  chat.tap("All black and white", "1 copy", "One side");
  const row = chat.shop.chat(chat.id), { paper: _, paperAsked: __, ...old } = JSON.parse(row.state);
  shop.addFile(chat.fileId, "Lab record.pdf", 10);
  shop.saveChat({ ...row, state: JSON.stringify(old) });
  const button = chat.last().buttons.find((b) => b.title === "Yes, correct")!;
  answer(shop, chat.id, { button: button.id });
  assert.deepEqual(shop.overview().orders.map((o) => [o.paper_name, o.total]), [["", 2000]]);
});
