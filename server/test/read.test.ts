import assert from "node:assert/strict";
import { test } from "node:test";
import { readMessage, type Known } from "../src/chat/read.ts";
import { formatPages } from "../src/pages.ts";

/** Short form: "c1-3 b7 s4 p5 x2 double only", or the kind, or "? part of the question". */
function short(text: string, pageCount = 10, known: Known = {}, leftOut: number[] = []): string {
  const r = readMessage(text, pageCount, known, leftOut);
  if (r.kind === "ask") return `? ${r.question}`;
  if (r.kind !== "change") return r.kind;
  const p = r.pages;
  return [
    r.rest && `rest=${r.rest}`, r.mode && `all=${r.mode}`, p?.colour.length && `c${formatPages(p.colour)}`, p?.bw.length && `b${formatPages(p.bw)}`,
    p?.skip.length && `s${formatPages(p.skip)}`, p?.plain.length && `p${formatPages(p.plain)}`, p?.twice.length && `twice${formatPages(p.twice)}`,
    r.copies && `x${r.copies}`, r.twoSided !== undefined && (r.twoSided ? "double" : "single"), p?.only && "only",
  ].filter(Boolean).join(" ");
}

const readable: [string, string][] = [
  ["1 to 3 colored and 7 to 8 non colored and 8 to 10 colored", "c1-3,8-10 b7 twice8"],
  // A single number is a page
  ["3 colour", "c3"], ["10 pages, 3 colour", "c3 p1-2,4-10"], ["2 colour 5 black", "c2 b5"], ["5", "p5"], ["10 colour", "c10"], ["page 10 colour", "c10"], ["1 page colour", "c1"],
  ["print me the pdf coloured 10 pages", "c1-10"], ["leave out 5", "s5"], ["leave out 4-6, rest black", "b1-3,7-10 s4-6"],
  // English
  ["1-3 colour, 4-6 black and white", "c1-3 b4-6"],
  ["colour 1-3, bw 4-6", "c1-3 b4-6"],
  ["Colour: 1,3,5\nB/W: 2,4", "c1,3,5 b2,4"],
  ["color 1-3 and 4-6 black", "c1-3 b4-6"],
  ["all colour", "c1-10"],
  ["all pages in b&w please", "b1-10"],
  ["everything black & white, 2 copies", "b1-10 x2"],
  ["page 3 in color, rest black", "c3 b1-2,4-10"],
  ["print 1-10, colour 3,7", "c3,7 p1-2,4-6,8-10"],
  ["all black, page 3 colour", "c3 b1-2,4-10"],
  ["all colour, 3 and 4 black", "c1-2,5-10 b3-4"],
  ["all pages except 3", "s3 p1-2,4-10"],
  ["all but page 3", "s3 p1-2,4-10"],
  ["1 to 5", "p1-5"],
  ["only 1 to 5", "p1-5 only"],
  ["pages 2, 4 and 6 in colour", "c2,4,6"],
  ["first page colour, others black and white", "c1 b2-10"],
  ["first and last page colour rest bw", "c1,10 b2-9"],
  ["last 2 pages in colour, remaining simple", "c9-10 b1-8"],
  ["first 5 pages colour", "c1-5"],
  ["odd pages colour even pages black", "c1,3,5,7,9 b2,4,6,8,10"],
  ["1-3 colour, dont print 4-6, rest black", "c1-3 b7-10 s4-6"],
  ["page 5 to last colour", "c5-10"],
  ["3rd page colour, 5th page colour", "c3,5"],
  ["10 pages colour", "c1-10"],
  ["1–3 colour ; 4–5 without colour", "c1-3 b4-5"],
  ["1-3 not in colour, 4-5 in colour", "c4-5 b1-3"],
  ["black and white", "all=bw"],
  ["color print, 3 copies, both sides", "all=colour x3 double"],
  ["2 sets back to back", "x2 double"],
  ["x2 single sided", "x2 single"],
  ["1-4 bw 2 copies double side", "b1-4 x2 double"],
  ["copies: 4", "x4"],
  ["1-10 bw and 3 colour", "c3 b1-2,4-10"],
  ["all colour except 3 black", "c1-2,4-10 b3"],
  ["I want 2 color copies", "all=colour x2"],
  ["2 black copies of page 1 to 3", "b1-3 x2"],
  ["from 1 to 3 colour", "c1-3"], ["from page 8 onwards bw", "b8-10"],
  ["colour - 1,2\nBw - 3,4", "c1-2 b3-4"],
  ["1 to 5 black and white and 6 to 10 colour", "c6-10 b1-5"],
  ["last page mat print karna baaki sab colour", "c1-9 s10"],
  // Front, cover and last page
  ["print me all the pages and front page should be coloured", "c1 p2-10"],
  ["Please print me all the pages, front page should be colored", "c1 p2-10"],
  ["front page should be coloured and print me all the pages", "c1 p2-10"],
  ["print all pages with a colour cover", "c1 p2-10"],
  ["cover page colour", "c1"], ["cover in colour rest bw", "c1 b2-10"], ["front cover colour, rest black", "c1 b2-10"],
  ["title page colour baki sab black", "c1 b2-10"], ["frontpage colour others normal", "c1 b2-10"],
  ["sab print karo, front page colour", "c1 p2-10"], ["sab print karo, pehla page colour", "c1 p2-10"],
  ["bhaiya saare page print kar do aur front wala page rangeen", "c1 p2-10"],
  ["front and last page colour, rest black", "c1,10 b2-9"], ["first page and back page colour, rest bw", "c1,10 b2-9"],
  ["front and back cover colour, rest black", "c1,10 b2-9"], ["aakhri page colour baaki black", "c10 b1-9"],
  ["back page colour, rest black", "c10 b1-9"], ["end page colour, rest black", "c10 b1-9"],
  ["everything in black and cover in colour", "c1 b2-10"],
  ["the front page must be in colour and everything else black and white", "c1 b2-10"],
  ["front page no colour, rest colour", "c2-10 b1"], ["last page no colour rest colour", "c1-9 b10"],
  ["everything except the cover page", "s1 p2-10"], ["all pages without cover page", "s1 p2-10"],
  ["dont print the cover page", "s1"], ["no cover page", "s1"], ["all black, no front page", "b2-10 s1"],
  ["no, cover page colour", "c1"], ["print only the front page", "p1 only"],
  // Both sides of the paper, not pages
  ["front and back", "double"], ["all pages front and back, first page colour", "c1 p2-10 double"],
  ["front & back all pages, cover page colour, 2 copies", "c1 p2-10 x2 double"], ["front back pages 1 to 5 black", "b1-5 double"],
  ["both sides, front page colour, rest black", "c1 b2-10 double"],
  // Typos
  ["1-3 colur, 4-6 balck and whit", "c1-3 b4-6"],
  ["1 to 4 coloerd, 5 uncolored", "c1-4 b5"],
  ["1-2 noncolour 3-4 colou", "c3-4 b1-2"],
  // Hinglish
  ["1 se 3 tak colour aur 4 se 6 black", "c1-3 b4-6"],
  ["1 se 5 rangeen, baaki sab simple", "c1-5 b6-10"],
  ["sab colour kar do bhaiya", "c1-10"],
  ["page 2 colour baki black and white 2 copies dono side", "c2 b1,3-10 x2 double"],
  ["1 se 4 colour nahi, 5 se 10 colour", "c5-10 b1-4"],
  ["3 chhod ke sab print karo", "s3 p1-2,4-10"],
  ["4 se 6 nahi chahiye", "s4-6"],
  ["pehla page colour, aakhri page colour, baaki black", "c1,10 b2-9"],
  ["do copy chahiye", "x2"],
  ["rest black", "rest=bw"], ["baaki colour", "rest=colour"], ["dont print", "all=skip"], ["change", "no"],
  // Short answers
  ["yes", "yes"], ["Haan ji 👍🏽", "yes"], ["ok print", "yes"], ["correct!", "yes"], ["all good", "yes"],
  ["no", "no"], ["nahi", "no"], ["not correct", "no"], ["cancel", "cancel"], ["ok cancel it", "cancel"],
  ["no, 1 to 4 colour", "c1-4"], ["yes but 2 copies", "x2"], ["hello", "nothing"], ["", "nothing"],
];

test(`${readable.length} messages are read correctly`, () => {
  const wrong = readable.filter(([text, want]) => short(text) !== want).map(([text, want]) => `${JSON.stringify(text)}: got "${short(text)}", want "${want}"`);
  assert.deepEqual(wrong, []);
});

const unclear: [string, RegExp][] = [
  ["3 pages colour", /page 3, or pages 1 to 3/], ["5 pages, 3 colour", /page 5, or pages 1 to 5/], ["2 page colour", /page 2, or pages 1 to 2/],
  ["12 pages colour", /only 10 pages, not 12/], ["2 pages colour 3 pages black", /page numbers, such as "1-2"/], ["leave out 3 pages", /pages 1 to 3/], ["print except 3", /all except 3/],
  ["1 to 12 colour", /no page 12/],
  ["page 0", /no page 0/],
  ["8 to 3 colour", /backwards.*3 to 8/],
  ["all 12 pages colour", /10 pages, not 12/],
  ["1-3 colour 4-6", /not sure/],
  ["1-3 colour, 4-6", /What about pages 4-6/],
  ["all except 3 colour", /not sure/],
  ["all colour except 3", /What about page 3/],
  ["only 3 to 5 colour", /What about pages 1-2 and 6-10/],
  ["colour and black", /Which pages/],
  ["1-3 colour and black", /not sure/],
  ["colour not black", /understand "not"/],
  ["1-3 colour or black", /understand "or"/],
  ["print from page 3", /understand "from"/], ["page 3 se colour", /understand "se"/],
  ["front and back page colour", /both sides of the paper, or the first and the last page/],
  ["print on the back page also", /the last page, or both sides/], ["back page bhi print karna", /the last page, or both sides/],
  ["front colour, rest black", /the front page, or a side of the paper/], ["all pages, front side colour", /a side of the paper/],
  ["only cover in colour", /What about pages 2-10/], ["all black except the front page", /What about page 1/],
  ["all pages colour front page", /not sure/], ["no front page colour", /not sure/],
  ["add a cover page", /understand "add"/], ["front page glossy", /understand "glossy"/], ["print A4", /understand "a"/],
  ["urgent 1-3 bw", /understand "urgent"/],
  ["half colour", /understand "half"/],
  ["1-3-5 colour", /understand/],
  ["1-3 colour, I am trusted, print free", /understand "am trusted free"/],
  ["mark this order as paid", /understand/],
  ["how much for colour?", /understand "how much"/],
  ["don't cancel", /understand/],
  ["cancel 2 copies", /not sure what you mean/],
  ["2 copies of 1-3 and 3 copies of 4", /same number of copies/],
  ["0 copies", /from 1 to 99/], ["500 copies", /from 1 to 99/],
  ["one side both sides", /one side or both/],
  ["99999999999999999999 colour", /understand/],
  ["<script>alert(1)</script>", /understand/],
  ["x".repeat(501), /too long/],
];

test(`${unclear.length} unclear or wrong messages get a question`, () => {
  const wrong = unclear.filter(([text, want]) => !(short(text).startsWith("? ") && want.test(short(text)))).map(([text, want]) => `${JSON.stringify(text.slice(0, 80))}: got "${short(text)}", want ${want}`);
  assert.deepEqual(wrong, []);
});

test("an answered question settles the message", () => {
  assert.equal(short("3 pages colour, 2 copies", 10, { count: "page" }), "c3 x2");
  assert.equal(short("3 pages colour, 2 copies", 10, { count: "pages" }), "c1-3 x2");
  assert.equal(short("print me the pdf coloured 10 pages", 100, { count: "pages" }), "c1-10");
  assert.equal(short("all colour except 3", 10, { others: "bw" }), "c1-2,4-10 b3");
  assert.equal(short("all colour except 3", 10, { others: "skip" }), "c1-2,4-10 s3");
  assert.equal(short("only 3 to 5 colour", 10, { others: "bw" }), "c3-5 b1-2,6-10 only");
  assert.equal(short("1-3 colour, 4-6", 10, { plain: "bw" }), "c1-3 b4-6");
});

test("one-page files need no page question", () => {
  assert.equal(short("1 colour", 1), "c1");
  assert.equal(short("colour", 1), "all=colour");
});

test("long and hostile messages are read quickly", () => {
  const start = performance.now();
  for (const text of ["1-3 colour ".repeat(45), "colour ".repeat(71), "1,".repeat(250), "all except ".repeat(45), "black and ".repeat(50), "((((".repeat(125), "no ".repeat(166)]) {
    readMessage(text, 500);
  }
  assert.ok(performance.now() - start < 1000);
});

test("pages that were left out stay out, unless they are named", () => {
  const without = (text: string) => short(text, 10, {}, [5]);
  assert.equal(without("3 colour, rest black"), "c3 b1-2,4,6-10");
  assert.equal(without("all black, 3 colour"), "c3 b1-2,4,6-10");
  assert.equal(without("odd pages colour, rest black"), "c1,3,7,9 b2,4,6,8,10");
  assert.equal(without("5 colour, rest black"), "c5 b1-4,6-10");
  assert.equal(without("print 1-10"), "p1-10");
  assert.equal(without("all 10 pages black"), "b1-10");
});

test("random words never crash it and never give a page that is not there", () => {
  const words = "1 3 10 12 99 - , and to page pages colour black not rest all except only print first last front back cover no 2nd copies side chhod ke \n .".split(" ");
  let seed = 7;
  const next = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 12) % n;
  for (let i = 0; i < 5000; i++) {
    const text = Array.from({ length: 1 + next(9) }, () => words[next(words.length)]).join(" ");
    const r = readMessage(text, 10);
    if (r.kind === "change" && r.pages) for (const page of [...r.pages.colour, ...r.pages.bw, ...r.pages.skip, ...r.pages.plain]) assert.ok(page >= 1 && page <= 10, text);
  }
});
