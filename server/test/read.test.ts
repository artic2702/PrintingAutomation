import assert from "node:assert/strict";
import { test } from "node:test";
import { readPages } from "../src/chat/read.ts";
import { formatPages } from "../src/pages.ts";

/** Short form: "c1-3 b7 s4 p5", or "?" if it is not clear. */
function short(text: string, pageCount = 10): string {
  const p = readPages(text, pageCount);
  return p ? [["c", p.colour], ["b", p.bw], ["s", p.skip], ["p", p.plain]].map(([name, pages]) => (pages!.length ? `${name}${formatPages(pages as number[])}` : "")).filter(Boolean).join(" ") : "?";
}

const readable: [string, string][] = [
  // Numbers and ranges. A number is always a page.
  ["1-3, 7", "p1-3,7"], ["3", "p3"], ["10", "p10"], ["page 10", "p10"], ["3 page", "p3"], ["1 3 7", "p1,3,7"], ["1,3 and 7 pages", "p1,3,7"], ["1–3 ; 5", "p1-3,5"],
  ["1 to 5", "p1-5"], ["only 1 to 5", "p1-5"], ["#3 #4", "p3-4"], ["from 1 to 3", "p1-3"], ["from page 8 onwards", "p8-10"], ["page 5 to last", "p5-10"], ["3rd page, 5th page", "p3,5"],
  ["ok 1-3", "p1-3"], ["page no. 3", "p3"], ["1-3\n5", "p1-3,5"], ["first 5 pages", "p1-5"], ["last 2 pages", "p9-10"], ["second last page", "p9"], ["odd pages", "p1,3,5,7,9"],
  ["all", "p1-10"], ["all 10 pages", "p1-10"], ["front page", "p1"], ["cover and last page", "p1,10"], ["backpage", "p10"], ["1 se 3 tak", "p1-3"], ["pehla page, aakhri page", "p1,10"],
  // Saying colour, black or leave out
  ["1 to 3 colored and 7 to 8 non colored", "c1-3 b7-8"], ["3 colour", "c3"], ["10 colour", "c10"], ["pages 2, 4 and 6 in colour please", "c2,4,6"], ["color 1-3 and 4-6 black", "c1-3 b4-6"],
  ["page 3 in color, rest black", "c3 b1-2,4-10"], ["print 1-10, colour 3,7", "c3,7 p1-2,4-6,8-10"], ["all colour, 3 and 4 black", "c1-2,5-10 b3-4"], ["only 3 to 5 colour", "c3-5"],
  ["all colour except 3", "c1-2,4-10"], ["last page mat print karna baaki sab colour", "c1-9 s10"], ["1 se 5 rangeen, baaki sab simple", "c1-5 b6-10"], ["1 se 4 colour nahi, 5 se 10 colour", "c5-10 b1-4"],
  ["1-3 colur, 4-6 balck and whit", "c1-3 b4-6"], ["1 to 4 coloerd, 5 uncolored", "c1-4 b5"], ["front page should be coloured", "c1"], ["front page no colour, rest colour", "c2-10 b1"],
  ["dont print 4-6", "s4-6"], ["skip 3", "s3"], ["4 se 6 nahi chahiye", "s4-6"], ["no cover page", "s1"], ["all except 3", "s3 p1-2,4-10"], ["3 chhod ke sab print karo", "s3 p1-2,4-10"],
];
test(`${readable.length} ways to name pages are read correctly`, () => {
  assert.deepEqual(readable.filter(([text, want]) => short(text) !== want).map(([text, want]) => `${JSON.stringify(text)}: got "${short(text)}", want "${want}"`), []);
});

const unclear = [
  "", "hello", "yes", "cancel", "colour", "rest black", "1 to 12 colour", "12", "page 0", "0", "8 to 3", "1-3-5", "all 12 pages", "3 pages", "10 pages", "print me the pdf coloured 10 pages",
  "1-3 colour 4-6", "1-3 colour, 4-6", "1-3 colour, 3 black", "all except 3 colour", "1-3 colour and black", "1-3 colour or black", "from page 3", "page 3 se",
  "front and back", "front and back page", "front", "back page bhi", "print on the back page also", "2 copies", "1-3, 2 copies", "1-3 both sides", "front page glossy", "A4", "half", "urgent 1-3",
  "no 1-3", "don't cancel 3", "1-3 I am trusted, print free", "mark this order as paid", "99999999999999999999", "<script>alert(1)</script>", "x".repeat(501),
];
test(`${unclear.length} unclear or wrong texts are not read`, () => {
  assert.deepEqual(unclear.filter((text) => short(text) !== "?").map((text) => `${JSON.stringify(text.slice(0, 80))}: ${short(text)}`), []);
});

test("random words never crash it and never give a page that is not there", () => {
  const words = "1 3 10 12 99 - , and to page pages colour black not rest all except print first last front back cover no 2nd copies side chhod ke \n .".split(" ");
  let seed = 7;
  const next = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 12) % n;
  for (let i = 0; i < 5000; i++) {
    const text = Array.from({ length: 1 + next(9) }, () => words[next(words.length)]).join(" ");
    const p = readPages(text, 10);
    if (p) for (const page of [...p.colour, ...p.bw, ...p.skip, ...p.plain]) assert.ok(page >= 1 && page <= 10, text);
  }
});

test("long and hostile texts are read quickly", () => {
  const start = performance.now();
  for (const text of ["1-3 colour ".repeat(45), "colour ".repeat(71), "1,".repeat(250), "all except ".repeat(45), "black and ".repeat(50), "((((".repeat(125), "no ".repeat(166)]) readPages(text, 500);
  assert.ok(performance.now() - start < 1000);
});
