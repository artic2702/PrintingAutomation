import { UserError } from "./errors.ts";

/** Turns "1-3,7" into sorted, unique page numbers, all within 1..pageCount. */
export function parsePages(spec: string, pageCount: number): number[] {
  const pages = new Set<number>();
  for (const part of spec.split(",")) {
    const match = /^\s*(\d{1,6})\s*(?:-\s*(\d{1,6})\s*)?$/.exec(part);
    if (!match) throw new UserError(`"${part.trim()}" is not a page or a range like 3-7`);
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (first < 1) throw new UserError("Page numbers start at 1");
    if (last < first) throw new UserError(`The range "${part.trim()}" is backwards`);
    if (last > pageCount) throw new UserError(`Page ${last} does not exist: the file has ${pageCount} page(s)`);
    for (let page = first; page <= last; page++) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}

/** The reverse of parsePages: [1,2,3,7] becomes "1-3,7". */
export function formatPages(pages: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < pages.length; ) {
    let j = i;
    while (pages[j + 1] === pages[j]! + 1) j++;
    parts.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
    i = j + 1;
  }
  return parts.join(",");
}
