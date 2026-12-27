// Turns uploaded files into PDFs. Runs in its own container without internet,
// because the files come from strangers.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { UserError } from "./errors.ts";
import type { Kind } from "./filetypes.ts";
import { readBody, send, sendError, sendJson } from "./http.ts";
import { formatPages, parsePages } from "./pages.ts";

const maxPages = 500;
const maxBody = 200 * 1024 * 1024; // a converted PDF can be larger than the upload

/** Runs a program without a shell and kills it and its children if it is too slow. */
function run(program: string, args: string[], seconds: number): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const keep = (data: Buffer) => { if (out.length < 10_000) out += data; };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
      reject(new UserError("This file took too long to open. Ask for a PDF instead", 422));
    }, seconds * 1000);
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 1, out }); });
  });
}

async function must(program: string, args: string[], seconds: number, message: string): Promise<string> {
  const { code, out } = await run(program, args, seconds);
  if (code !== 0) {
    console.error(`${program} exit ${code}: ${out.slice(0, 1000)}`);
    throw new UserError(message, 422);
  }
  return out;
}

async function inTempDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "job-"));
  try { return await work(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

const noMacros = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
</oor:items>`;

/** True if a small picture (binary PPM) of a page has real colour in it. */
export function hasColour(ppm: Buffer): boolean {
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(ppm.toString("latin1", 0, 40));
  if (!header) throw new Error("not a PPM picture");
  let coloured = 0;
  const enough = Math.max(20, Number(header[1]) * Number(header[2]) * 0.0002);
  for (let i = header[0].length; i + 2 < ppm.length; i += 3) {
    const r = ppm[i]!, g = ppm[i + 1]!, b = ppm[i + 2]!;
    // Scans of grey pages have a slight tint and some noise. Real colour is stronger.
    if (Math.max(r, g, b) - Math.min(r, g, b) > 48 && ++coloured >= enough) return true;
  }
  return false;
}

/** Finds the pages with colour, or null if that takes too long. It is only a suggestion. */
export function findColour(pdf: string, pages: number, dir: string, seconds = 40): Promise<number[] | null> {
  const end = Date.now() + seconds * 1000;
  const look = async () => {
    const found: number[] = [];
    for (let first = 1; first <= pages; first += 25) { // in small groups, to use little space
      const left = (end - Date.now()) / 1000;
      if (left <= 0) return null;
      const shots = await mkdtemp(join(dir, "look-"));
      const { code } = await run("pdftoppm", ["-scale-to", "500", "-f", `${first}`, "-l", `${Math.min(first + 24, pages)}`, pdf, join(shots, "p")], left);
      if (code !== 0) return null;
      for (const name of await readdir(shots)) {
        const page = Number(/^p-(\d+)\.ppm$/.exec(name)?.[1]);
        if (hasColour(await readFile(join(shots, name)))) found.push(page);
      }
      await rm(shots, { recursive: true, force: true });
    }
    return found.sort((a, b) => a - b);
  };
  return look().catch((error) => {
    console.error("colour not checked:", error instanceof Error ? error.message : error);
    return null;
  });
}

export function convert(kind: Kind, data: Buffer): Promise<{ pdf: Buffer; pages: number; colour: number[] | null }> {
  return inTempDir(async (dir) => {
    const input = join(dir, `input.${kind}`);
    const output = join(dir, "output.pdf");
    let pdf = input;
    await writeFile(input, data);
    if (kind === "docx" || kind === "doc") {
      const profile = join(dir, "profile"); // fresh each time: nothing carries over between students
      await mkdir(join(profile, "user"), { recursive: true });
      await writeFile(join(profile, "user", "registrymodifications.xcu"), noMacros);
      await must("soffice", [`-env:UserInstallation=${pathToFileURL(profile)}`, "--headless", "--norestore",
        "--convert-to", "pdf:writer_pdf_Export", "--outdir", join(dir, "word"), input], 90,
        "This Word file could not be opened. Ask for a PDF instead");
      pdf = join(dir, "word", "input.pdf");
    } else if (kind === "jpg" || kind === "png") {
      const message = "This photo could not be opened. Ask for it again";
      const flat = join(dir, "flat.jpg");
      const format = kind === "jpg" ? "jpeg" : "png";
      await must("convert", ["-limit", "memory", "512MiB", "-limit", "area", "100MP", "-limit", "width", "20KP", "-limit", "height", "20KP",
        `${format}:${input}[0]`, "-auto-orient", "-background", "white", "-alpha", "remove", "-alpha", "off", "-strip",
        "-colorspace", "sRGB", "-quality", "92", `jpeg:${flat}`], 60, message);
      pdf = join(dir, "photo.pdf");
      await must("img2pdf", ["--pagesize", "A4", "--auto-orient", "--border", "1cm", "--fit", "into", "-o", pdf, flat], 60, message);
    }
    const damaged = "This PDF is damaged or cannot be opened. Ask for it again";
    // Exit 0 means encrypted, 2 means not encrypted.
    if ((await run("qpdf", ["--is-encrypted", pdf], 30)).code === 0) {
      throw new UserError("This PDF is locked. Ask for a copy without a password or print restrictions", 422);
    }
    await must("qpdf", ["--warning-exit-0", pdf, output], 60, damaged);
    const pages = Number((await must("qpdf", ["--show-npages", output], 30, damaged)).trim());
    if (!(pages >= 1)) throw new UserError(damaged, 422);
    if (pages > maxPages) throw new UserError(`This file has ${pages} pages. The limit is ${maxPages}`, 422);
    return { pdf: await readFile(output), pages, colour: await findColour(output, pages, dir) };
  });
}

export function pageImage(pdf: Buffer, page: number): Promise<Buffer> {
  return inTempDir(async (dir) => {
    const input = join(dir, "input.pdf");
    await writeFile(input, pdf);
    await must("pdftoppm", ["-png", "-singlefile", "-scale-to", "700", "-f", `${page}`, "-l", `${page}`, input, join(dir, "page")], 30,
      "This page cannot be shown");
    return readFile(join(dir, "page.png"));
  });
}

/**
 * Removes the colour from the given pages and keeps every page number the same.
 * Asking the printer for black and white is not enough: some drivers ignore it.
 */
export function makeGrey(pdf: Buffer, spec: string): Promise<Buffer> {
  return inTempDir(async (dir) => {
    const input = join(dir, "input.pdf"), grey = join(dir, "grey.pdf"), output = join(dir, "output.pdf");
    const message = "The black-and-white pages could not be prepared";
    await writeFile(input, pdf);
    const pages = Number((await must("qpdf", ["--show-npages", input], 30, message)).trim());
    const greyPages = new Set(parsePages(spec, pages));
    await must("gs", ["-dSAFER", "-dBATCH", "-dNOPAUSE", "-q", "-sDEVICE=pdfwrite", "-sColorConversionStrategy=Gray",
      "-dProcessColorModel=/DeviceGray", "-dAutoRotatePages=/None", `-sOutputFile=${grey}`, input], 180, message);
    // Take each stretch of pages from the grey or the original file, in order.
    const args: string[] = [];
    for (let page = 1; page <= pages; ) {
      const isGrey = greyPages.has(page);
      const stretch: number[] = [];
      while (page <= pages && greyPages.has(page) === isGrey) stretch.push(page++);
      args.push(isGrey ? grey : input, formatPages(stretch));
    }
    await must("qpdf", ["--warning-exit-0", "--empty", "--pages", ...args, "--", output], 60, message);
    return readFile(output);
  });
}

// At most two at a time, so a rush of files cannot fill the memory.
let running = 0;
const waiting: (() => void)[] = [];
async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((next) => waiting.push(next));
  else running++;
  try { return await work(); } finally {
    const next = waiting.shift();
    if (next) next(); else running--;
  }
}

if (import.meta.main) {
  createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://converter");
      if (url.pathname === "/health") return sendJson(res, 200, { ok: true });
      if (req.method !== "POST") throw new UserError("Not found", 404);
      const body = await readBody(req, maxBody);
      const value = url.searchParams.get("value") ?? "";
      if (url.pathname === "/convert") {
        const { pdf, pages, colour } = await limited(() => convert(value as Kind, body));
        return send(res, 200, "application/pdf", pdf, { "x-pages": `${pages}`, "x-colour-pages": colour ? formatPages(colour) : "unknown" });
      }
      if (url.pathname === "/page") return send(res, 200, "image/png", await limited(() => pageImage(body, Number(value))));
      if (url.pathname === "/grey") return send(res, 200, "application/pdf", await limited(() => makeGrey(body, value)));
      throw new UserError("Not found", 404);
    } catch (error) { sendError(res, error); }
  }).listen(8091);
}
