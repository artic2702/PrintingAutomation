import { UserError } from "./errors.ts";

export type Kind = "pdf" | "docx" | "doc" | "jpg" | "png";

const extensions: Record<string, Kind> = {
  pdf: "pdf", docx: "docx", doc: "doc", jpg: "jpg", jpeg: "jpg", png: "png",
};

const startsWith = (data: Buffer, ...bytes: number[]) => bytes.every((b, i) => data[i] === b);

/** Checks the contents, not just the name: both must agree. */
export function detectKind(name: string, data: Buffer): Kind {
  const kind = extensions[/\.([a-z]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ""];
  if (!kind) throw new UserError("Only PDF, Word (.docx, .doc), JPG and PNG files can be printed", 415);
  if (!contentMatches(kind, data)) {
    throw new UserError(`This file is not a real ${kind.toUpperCase()} file, or it is damaged`, 415);
  }
  // File names inside a zip are stored uncompressed.
  if (kind === "docx" && /vbaProject\.bin/i.test(data.toString("latin1"))) {
    throw new UserError("This Word file contains macros. Ask for a normal .docx or a PDF", 415);
  }
  return kind;
}

function contentMatches(kind: Kind, data: Buffer): boolean {
  switch (kind) {
    case "pdf": return data.subarray(0, 1024).includes("%PDF-");
    case "docx": return startsWith(data, 0x50, 0x4b, 3, 4) && data.includes("word/document.xml");
    case "doc": return startsWith(data, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    case "jpg": return startsWith(data, 0xff, 0xd8, 0xff);
    case "png": return startsWith(data, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  }
}
