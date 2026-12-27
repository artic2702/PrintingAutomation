// Uses the real programs, so it runs inside the Docker image.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { convert, findColour, makeGrey, pageImage } from "../src/converter.ts";

const dir = mkdtempSync(join(tmpdir(), "test-"));
const run = (program: string, ...args: string[]) => execFileSync(program, args, { stdio: ["ignore", "pipe", "pipe"] }).toString();

/** Highest colour strength on the page: 0 means only greys. */
function colourOf(png: Buffer): number {
  const file = join(dir, `page-${Math.random()}.png`);
  writeFileSync(file, png);
  return Number(run("convert", file, "-colorspace", "HSL", "-channel", "G", "-separate", "-format", "%[fx:maxima]", "info:"));
}

function samplePdf(): Buffer {
  const ps = join(dir, "s.ps"), pdf = join(dir, "s.pdf");
  writeFileSync(ps, [1, 2, 3].map(() => "1 0 0 setrgbcolor 100 500 200 100 rectfill showpage").join("\n"));
  run("gs", "-q", "-dBATCH", "-dNOPAUSE", "-sDEVICE=pdfwrite", `-sOutputFile=${pdf}`, ps);
  return readFileSync(pdf);
}

test("PDF: counts pages, and only the chosen pages lose their colour", async () => {
  const { pdf, pages } = await convert("pdf", samplePdf());
  assert.equal(pages, 3);
  const mixed = await makeGrey(pdf, "1,3");
  const strengths = await Promise.all([1, 2, 3].map(async (page) => colourOf(await pageImage(mixed, page))));
  assert.ok(strengths[0]! < 0.01 && strengths[1]! > 0.9 && strengths[2]! < 0.01, `${strengths}`);
});

test("Word file becomes a PDF", async () => {
  writeFileSync(join(dir, "w.txt"), "Hello from a student\n");
  run("soffice", `-env:UserInstallation=file://${dir}/profile`, "--headless", "--convert-to", "docx:MS Word 2007 XML", "--outdir", dir, join(dir, "w.txt"));
  const { pdf, pages } = await convert("docx", readFileSync(join(dir, "w.docx")));
  assert.equal(pages, 1);
  writeFileSync(join(dir, "w.pdf"), pdf);
  assert.match(run("pdftotext", join(dir, "w.pdf"), "-"), /Hello from a student/);
});

test("photos become one A4 page, also with transparency", async () => {
  run("convert", "-size", "300x200", "xc:red", join(dir, "p.jpg"));
  run("convert", "-size", "300x200", "xc:none", "-fill", "blue", "-draw", "circle 100,100 100,50", join(dir, "p.png"));
  for (const kind of ["jpg", "png"] as const) {
    const { pdf, pages } = await convert(kind, readFileSync(join(dir, `p.${kind}`)));
    assert.equal(pages, 1);
    writeFileSync(join(dir, "p.pdf"), pdf);
    const [, a, b] = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(run("pdfinfo", join(dir, "p.pdf")))!;
    assert.deepEqual([Number(a), Number(b)].map(Math.round).sort(), [595, 842]);
  }
});

test("locked and damaged files are refused", async () => {
  writeFileSync(join(dir, "open.pdf"), samplePdf());
  run("qpdf", "--encrypt", "", "owner", "256", "--print=none", "--", join(dir, "open.pdf"), join(dir, "locked.pdf"));
  await assert.rejects(convert("pdf", readFileSync(join(dir, "locked.pdf"))), /locked/);
  await assert.rejects(convert("pdf", Buffer.from("%PDF-1.4 rubbish")), /damaged/);
  await assert.rejects(convert("jpg", Buffer.from([0xff, 0xd8, 0xff, 0])), /photo/);
});

test("finds real colour, but not in grey pages or grey scans", async () => {
  const page = (name: string, ...args: string[]) => { run("convert", "-size", "1240x1754", ...args, "-units", "PixelsPerInch", "-density", "150", join(dir, name)); return join(dir, name); };
  const files = [
    page("grey.png", "xc:white", "-fill", "gray(40%)", "-draw", "rectangle 100,100 900,700"),
    page("scan.jpg", "xc:rgb(238,234,222)", "-fill", "rgb(60,58,62)", "-draw", "rectangle 100,100 900,300", "-attenuate", "0.3", "+noise", "Gaussian", "-quality", "60"),
    page("small.png", "xc:white", "-fill", "blue", "-pointsize", "40", "-draw", "text 100,200 'A short line in blue'"),
    page("photo.jpg", "gradient:red-blue"),
    page("blank.png", "xc:white"),
  ];
  const pdf = join(dir, "mixed.pdf");
  run("img2pdf", "-o", pdf, ...files);
  const { colour, pages } = await convert("pdf", readFileSync(pdf));
  assert.equal(pages, 5);
  assert.deepEqual(colour, [3, 4]);
  assert.equal(await findColour(pdf, 5, dir, 0), null); // out of time: no suggestion, no failure
});
