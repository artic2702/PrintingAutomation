// Reads the page numbers a student types, such as "1-3, 7" or "1 to 3 and page 7
// colour". Plain rules, no outside service. Every word must be understood: if one
// is not, or if the text can mean two things, nothing is read.
import { formatPages } from "../pages.ts";

type Mode = "colour" | "bw" | "skip";
export type Pages = {
  colour: number[]; bw: number[]; skip: number[];
  /** Named without saying colour, black and white or skip. */
  plain: number[];
};
const maxLength = 500;

/** "pages 1-3 and 8-10" */
export function namePages(pages: number[]): string {
  const parts = formatPages(pages).split(",");
  if (parts.length > 25) return `${pages.length} pages (${parts.slice(0, 25).join(", ")} and more)`; // WhatsApp allows 1024 characters
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return `${pages.length === 1 ? "page" : "pages"} ${list}`;
}

// ---- Words ----

const split = (text: string) => text.match(/\d+|[\p{L}\p{M}]+|\n|[^\s]/gu) ?? [];
const words = (text: string) => new Set(text.split(" "));

const colourWords = words("color colour colored coloured colors colours colur coler colr collor collour clr clrd kolor kalar colorful colourful rangeen rangin rangeela rang");
const nearColour = ["color", "colour", "colored", "coloured"];

/** True if one letter was added, dropped, changed, or swapped with its neighbour. */
function oneTypo(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}
const isColour = (word: string) => colourWords.has(word)
  || (word.length >= 5 && word[0] === "c" && word !== "colon" && nearColour.some((good) => oneTypo(word, good)));

/** Gives every spelling of colour the same name, and catches "uncoloured" and "noncolor". */
function plainWord(word: string): string {
  if (isColour(word)) return "COLOUR";
  const inner = /^(?:non|un|no)(.+)$/.exec(word)?.[1];
  return inner && isColour(inner) ? "UNCOLOURED" : word;
}

type Name = Mode | "all" | "rest" | "except" | "exceptAfter" | "and" | "break" | "fill";
const phrases = new Map<string, { tokens: string[]; name: Name }[]>();
function define(name: Name, list: string) {
  for (const phrase of list.split("|")) {
    const tokens = phrase === "\n" ? ["\n"] : split(phrase.trim());
    phrases.set(tokens[0]!, [...(phrases.get(tokens[0]!) ?? []), { tokens, name }].sort((a, b) => b.tokens.length - a.tokens.length));
  }
}
define("colour", "COLOUR|COLOUR print|COLOUR prints|COLOUR printout");
// Longer phrases win, so "non colour" is never read as "colour".
const nots = ["non", "not", "no", "without", "bina", "dont want", "dont need", "not in", "non -", "no need of", "dont", "dont make"];
define("bw", nots.map((not) => `${not} COLOUR`).join("|"));
define("bw", ["nahi", "nahin", "nai", "nhi", "mat", "nahi chahiye", "nhi chahiye", "nahin chahiye", "nahi chaiye", "nhi chaiye", "mat karna", "mat karo", "not needed", "not required", "ke bina"]
  .map((not) => `COLOUR ${not}`).join("|"));
define("bw", "UNCOLOURED|bw|b w|b / w|b & w|b and w|b n w|b - w|black|blak|balck|blck|blackwhite|kala|simple|plain|normal|sada|grey|gray|grayscale|greyscale");
for (const black of ["black", "blak", "balck", "blck"]) for (const white of ["white", "whit", "wite", "withe", "whte"]) {
  define("bw", ["and", "&", "n", "/", "-", "aur", ""].map((and) => `${black} ${and} ${white}`).join("|"));
}
define("skip", "dont print|do not print|not print|no print|not printed|not to print|print nahi|print nhi|print mat|mat print|nahi print|dont want|do not want|not needed|not required|nahi chahiye|nhi chahiye|nahin chahiye|nahi chaiye|nhi chaiye|nahi|nahin|nhi|mat|skip|remove|leave out|hata do|hatao|hata dena");
define("all", "all|all the|all of the|all of them|sab|sabhi|saare|sare|sara|saara|full|pura|poora|puri|poori|pure|everything|whole|entire|complete|every");
define("rest", "rest|everything else|all else|the rest|rest of the|rest all|rest of all|baaki|baki|baaki sab|baki sab|baaki ke|baaki sare|baki sare|baaki saare|other|others|the others|remaining|all other|all others|all the other|all the rest|bache hue|bacha hua");
define("except", "without|except|except for|excluding|exclude|apart from|other than|but not|leaving|minus");
define("exceptAfter", "chhod ke|chod ke|chhodke|chodke|chhod kar|chod kar|chhodkar|chodkar|ko chhod ke|ko chod ke|ko chhodkar|ko chodkar|ko chhod kar|ko chod kar|ke alava|ke alawa|ke siva");
define("and", ",|and|&|aur|or bhi|plus|+|then|phir|also|n|but|lekin|with");
define("break", "\n|;|.|।|।|!|?");
define("fill", "only|sirf|bas|just|keval|yes|ok|okay|haan|haan ji|ji|sahi|theek hai|please|pls|plz|plzz|plse|kindly|print|printing|prints|printout|printouts|print out|xerox|karo|kar|kardo|kar do|kr do|krdo|kar dena|kr dena|kardena|karna|krna|karwana|karwa do|karwa dena|karke|karein|dena|dedo|de do|nikal do|nikaal do|nikalna|hai|h|hain|ho|hona|bhaiya|bhaiyya|bhai|bro|sir|madam|mam|uncle|anna|dear|hi|hii|hello|hey|namaste|i|we|me|my|mera|meri|mere|mujhe|the|this|these|is|are|it|its|in|into|ka|ki|ke|ko|mein|mai|chahiye|chaiye|chahie|want|need|make|give|take|should|must|be|will|would|like|can|you|u|for|of|on|as|bhi|too|thanks|thank you|thankyou|thx|file|pdf|doc|document|wala|wale|wali|rakho|rakhna|each|page|pages|pg|pgs|:|=|(|)|[|]|\"|*|_|🙏|😊|🙂|👋");

const pageWords = words("page pages pg pgs p pp pge paper sheet panna panne");
const toWords = words("to - se till until upto through thru tak");
const firstWords = words("first pehla pehle pehli pahla pahle starting shuru");
const lastWords = words("last lst aakhri akhri aakhiri akhiri ending end final");
const numberWords: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5,
};
const placeWords: Record<string, number> = { second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };

// ---- From words to parts ----

type List = {
  type: "list"; of: "numbers" | "all" | "rest"; pages: number[];
  /** Closed: more numbers after it are a new list. */
  counted: boolean;
  /** Where "and" stood, in case the list belongs to two instructions. */
  joints: { at: number; and: boolean }[];
};
type Part = List | { type: "mode"; mode: Mode } | { type: "except" | "exceptAfter" };
type Gap = 0 | 1 | 2; // nothing, "and" or a comma, a new line or a full stop

/** The text can mean two things, or names a page that is not there. */
class Unclear extends Error {}

/** Null if the text is not clear. A number is always a page, never a count. */
export function readPages(text: string, pageCount: number): Pages | null {
  try {
    return read(text, pageCount);
  } catch (error) {
    if (error instanceof Unclear) return null;
    throw error;
  }
}

function read(text: string, pageCount: number): Pages {
  if (text.length > maxLength) throw new Unclear();
  const clean = text.normalize("NFKC").toLowerCase().replace(/['’`]/g, "").replace(/[‐-―−]/g, "-").replace(/[\p{Emoji_Modifier}\uFE0F]/gu, "");
  const tokens = split(clean).map(plainWord);

  const parts: Part[] = [];
  const gaps: Gap[] = []; // gaps[i] is what stands before parts[i]
  let gap: Gap = 0;
  const add = (part: Part) => { parts.push(part); gaps.push(gap); gap = 0; };
  const exists = (page: number) => {
    if (page < 1 || page > pageCount) throw new Unclear();
    return page;
  };
  const range = (from: number, to: number) => {
    exists(from); exists(to);
    if (to < from) throw new Unclear();
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  };
  const addNumbers = (pages: number[], counted = false) => {
    const last = parts.at(-1);
    // "3, 5 and 7" is one list. "10 pages, 3 colour" is not.
    if (last?.type === "list" && last.of === "numbers" && gap < 2 && !last.counted) {
      last.joints.push({ at: last.pages.length, and: joinedByAnd });
      last.pages.push(...pages);
      gap = 0;
    } else add({ type: "list", of: "numbers", pages, counted, joints: [] });
  };
  let joinedByAnd = false;

  const number = (i: number): { n: number; next: number; place: boolean } | null => {
    const token = tokens[i];
    if (token === undefined) return null;
    if (/^\d+$/.test(token)) {
      if (token.length > 6) return null;
      const place = /^(st|nd|rd|th)$/.test(tokens[i + 1] ?? "");
      return { n: Number(token), next: place ? i + 2 : i + 1, place };
    }
    if (Object.hasOwn(placeWords, token)) return { n: placeWords[token]!, next: i + 1, place: true };
    if (Object.hasOwn(numberWords, token)) return { n: numberWords[token]!, next: i + 1, place: false };
    return null;
  };
  const skipPageWords = (i: number) => {
    const start = i;
    while (pageWords.has(tokens[i] ?? "")) i++;
    if (i > start && /^(no|number|num|nos|numbers)$/.test(tokens[i] ?? "")) { // "page no. 3", but not "page no colour"
      let at = i + 1;
      while (/^[.:=]$/.test(tokens[at] ?? "")) at++;
      if (number(at)) i = at;
    }
    if (i > start) while (tokens[i] === ":" || tokens[i] === "=") i++;
    return i;
  };
  /** The longest phrase that starts here. */
  const phraseAt = (i: number) => phrases.get(tokens[i]!)?.find((p) => p.tokens.every((t, k) => tokens[i + k] === t));
  /** "Front page", "cover" and "title page" are page 1. "Back page" is the last page. */
  const namedPage = (i: number): { page: number; next: number } | null => {
    const token = tokens[i]!;
    let next = i + 1;
    if (/^(frontpage|coverpage|titlepage)$/.test(token)) return { page: 1, next: skipPageWords(next) };
    if (token === "backpage") return { page: pageCount, next: skipPageWords(next) };
    if (!/^(front|cover|title|back)$/.test(token)) return null;
    // "Front and back" may mean the two sides of the paper.
    const pair = /^(and|&|n|aur|\/|\+|,)$/.test(tokens[next] ?? "") ? next + 1 : next;
    if (token === "front" && tokens[pair] === "back") {
      if (/^covers?$/.test(tokens[pair + 1] ?? "")) return { page: 1, next };
      throw new Unclear();
    }
    const cover = token === "cover" || tokens[next] === "cover";
    if (token !== "cover" && tokens[next] === "cover") next++;
    while (/^(ka|ke|ki|wala|wale|wali)$/.test(tokens[next] ?? "")) next++;
    const paged = pageWords.has(tokens[next] ?? "");
    if (token === "front" && !paged && lastWords.has(tokens[pair] ?? "")) return { page: 1, next: i + 1 }; // "front and last page"
    if (!paged && !cover) throw new Unclear();
    next = skipPageWords(next);
    if (token === "back" && !cover && !tokens.some((t) => firstWords.has(t) || /^(front|cover|title)(page)?$/.test(t))) {
      // "On the back page also" may mean the other side of the paper.
      const before = tokens[i - 1] === "the" ? tokens[i - 2] : tokens[i - 1];
      if (/^(on|also|bhi)$/.test(before ?? "") || /^(also|bhi|too)$/.test(tokens[next] ?? "")) throw new Unclear();
    }
    return { page: token === "back" ? pageCount : 1, next };
  };
  const connector = (i: number) => (tokens[i] === "up" && tokens[i + 1] === "to" ? i + 2 : toWords.has(tokens[i] ?? "") ? i + 1 : null);

  for (let i = 0; i < tokens.length; ) {
    const token = tokens[i]!;
    // "No cover page" leaves it out. "No, cover page colour" is a correction.
    const after = tokens[i + 1] ?? "";
    if (token === "no" && (/^(front|cover|title|back)(page)?$/.test(after) || firstWords.has(after) || lastWords.has(after))) {
      add({ type: "mode", mode: "skip" });
      i++;
      continue;
    }
    const place = namedPage(i);
    if (place) { addNumbers([place.page]); joinedByAnd = false; i = place.next; continue; }

    // First or last pages: "first 3 pages", "last page", "second last page".
    const secondLast = token === "second" && lastWords.has(tokens[i + 1] ?? "");
    if (secondLast) { addNumbers([exists(pageCount - 1)]); i = skipPageWords(i + 2); continue; }
    if (firstWords.has(token) || lastWords.has(token)) {
      let at = i + 1;
      while (/^(ke|ka|ki|wala|wale|the)$/.test(tokens[at] ?? "")) at++;
      const many = number(at);
      if (many && !many.place && connector(many.next) === null) {
        exists(many.n);
        addNumbers(firstWords.has(token) ? range(1, many.n) : range(pageCount - many.n + 1, pageCount));
        i = skipPageWords(many.next);
      } else {
        addNumbers([firstWords.has(token) ? 1 : pageCount]);
        i = skipPageWords(i + 1);
      }
      continue;
    }
    if (token === "odd" || token === "even") {
      const pages = range(1, pageCount).filter((page) => (page % 2 === 1) === (token === "odd"));
      if (!pages.length) throw new Unclear();
      add({ type: "list", of: "numbers", pages, counted: true, joints: [] });
      i = skipPageWords(i + 1);
      continue;
    }

    // Words and phrases, the longest first.
    const phrase = phraseAt(i);
    if (phrase && !(pageWords.has(token) && number(skipPageWords(i)))) {
      let next = i + phrase.tokens.length;
      const name = phrase.name;
      if (name === "colour" || name === "bw" || name === "skip") {
        const last = parts.at(-1);
        if (!(last?.type === "mode" && last.mode === name)) add({ type: "mode", mode: name }); // "not colour, black" says it twice
      } else if (name === "all" || name === "rest") {
        const many = number(next);
        if (many && pageWords.has(tokens[many.next] ?? "")) { // "all 10 pages"
          if (name === "all" && many.n !== pageCount) throw new Unclear();
          if (name === "all") next = many.next;
        }
        add({ type: "list", of: name, pages: name === "all" ? range(1, pageCount) : [], counted: false, joints: [] });
        next = skipPageWords(next);
      } else if (name === "except" || name === "exceptAfter") add({ type: name });
      else if (name === "and") {
        const last = parts.at(-1);
        const page = skipPageWords(next);
        if (token === "but" && last?.type === "list" && last.of === "all" && number(page)) add({ type: "except" }); // "all but 3"
        else { if (gap === 0) gap = 1; joinedByAnd = token !== ","; }
      } else if (name === "break") gap = 2;
      i = next;
      continue;
    }

    // "From 1 to 3" is clear. "From page 3" does not say where to stop.
    if (token === "from") {
      const start = number(skipPageWords(i + 1));
      const at = start ? skipPageWords(start.next) : 0;
      if (start && (connector(at) !== null || /^onwards?$/.test(tokens[at] ?? ""))) { i++; continue; }
    }

    // Page numbers and ranges.
    const start = skipPageWords(token === "#" ? i + 1 : i);
    const first = number(start);
    if (first) {
      const named = start > i || first.place;
      let at = skipPageWords(first.next);
      const second = connector(at);
      if (second !== null) {
        const from = skipPageWords(second);
        const to = number(from);
        const open = lastWords.has(tokens[from] ?? "");
        if (to || open) {
          addNumbers(range(first.n, to ? to.n : pageCount));
          i = skipPageWords(to ? to.next : from + 1);
          if (tokens[i] === "tak" || tokens[i] === "till") i++;
          i = skipPageWords(i);
          if (tokens[i] === "-" && number(i + 1)) throw new Unclear(); // "1-3-5"
          continue;
        }
      }
      if (/^onwards?$/.test(tokens[at] ?? "")) { addNumbers(range(first.n, pageCount)); i = at + 1; continue; }
      const counted = !named && at > first.next;
      const last = parts.at(-1);
      const continues = last?.type === "list" && last.of === "numbers" && gap < 2 && !last.counted;
      if (counted && !continues && /s$/.test(tokens[first.next]!)) throw new Unclear(); // "3 pages" may be a count
      addNumbers([exists(first.n)], counted && !continues);
      joinedByAnd = false;
      i = at;
      continue;
    }

    // A dash used as decoration: "colour - 1 to 3".
    if (token === "-" && !(number(i - 1) && number(i + 1))) { i++; continue; }
    if (pageWords.has(token)) { i++; continue; }
    if (token === "a" && !number(i + 1)) { i++; continue; } // but not "A4"
    throw new Unclear(); // a word we do not know
  }

  const lists = parts.filter((part) => part.type === "list");
  if (lists.every((list) => list.of === "rest")) throw new Unclear(); // the rest of what?
  return sortPages(parts, gaps, pageCount);
}

// ---- From parts to pages ----

function sortPages(parts: Part[], gaps: Gap[], pageCount: number): Pages {
  parts = [...parts];
  gaps = [...gaps];
  const left = takeExceptions(parts, gaps); // pages named after "except"
  let bound = bind(parts, gaps);
  if (!bound) {
    // "colour 1-3 and 4-6 black": one list that belongs to two instructions.
    for (let i = 0; i < parts.length && !bound; i++) {
      const list = parts[i]!;
      if (list.type !== "list") continue;
      const ands = list.joints.filter((joint) => joint.and);
      if (ands.length !== 1) continue;
      const cut = (from: number, to?: number): List => ({ ...list, pages: list.pages.slice(from, to), joints: [] });
      bound = bind([...parts.slice(0, i), cut(0, ands[0]!.at), cut(ands[0]!.at), ...parts.slice(i + 1)],
        [...gaps.slice(0, i + 1), 1, ...gaps.slice(i + 1)]);
    }
  }
  if (!bound) throw new Unclear();

  const modes = new Map<number, Set<Mode>>();
  const mark = (page: number, mode: Mode) => modes.set(page, (modes.get(page) ?? new Set()).add(mode));
  const isAll = (list: List) => list.of === "all" || (list.of === "numbers" && new Set(list.pages).size === pageCount);
  const background: { list: List; mode: Mode }[] = [];
  const plain = new Set<number>();
  let plainRest = false;
  for (const { list, mode } of bound) {
    if (list.of === "rest") continue;
    if (!mode) list.pages.forEach((page) => plain.add(page));
    // "All black, 3 colour": the named page wins over "all".
    else if (isAll(list)) background.push({ list, mode });
    else list.pages.forEach((page) => mark(page, mode));
  }
  if (background.length > 1) throw new Unclear();
  for (const { list, mode } of background) for (const page of list.pages) if (!modes.has(page)) mark(page, mode);
  for (const { list, mode } of bound) {
    if (list.of !== "rest") continue;
    if (!mode) { plainRest = true; continue; }
    for (let page = 1; page <= pageCount; page++) if (!modes.has(page) && !plain.has(page)) mark(page, mode);
  }
  if (plainRest) for (let page = 1; page <= pageCount; page++) if (!modes.has(page)) plain.add(page);

  // "Print 1-10, colour 3": the plain list holds the colour page, so the others
  // are black and white. "1-3 colour, 4-6" does not say what 4-6 should be.
  const named = [...modes.keys()].filter((page) => !modes.get(page)!.has("skip"));
  const open = [...plain].filter((page) => !modes.has(page)).sort((a, b) => a - b);
  if (open.length && named.length && (plainRest || !named.every((page) => plain.has(page)))) throw new Unclear();

  const has = (mode: Mode) => [...modes].filter(([, set]) => set.has(mode)).map(([page]) => page).sort((a, b) => a - b);
  const skip = [...new Set([...has("skip"), ...(named.length ? [] : left)])].sort((a, b) => a - b);
  if ([...modes.values()].some((set) => set.size > 1)) throw new Unclear(); // "1-3 colour, 3 black"
  return { colour: has("colour"), bw: has("bw"), skip, plain: [...plain].filter((page) => !modes.has(page) && !skip.includes(page)).sort((a, b) => a - b) };
}

/** Takes "except 3" out of the parts and out of the list before it. Returns those pages. */
function takeExceptions(parts: Part[], gaps: Gap[]): number[] {
  const left: number[] = [];
  const remove = (at: number, count: number) => { parts.splice(at, count); gaps.splice(at, count); };
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part.type !== "except" && part.type !== "exceptAfter") continue;
    const after = part.type === "exceptAfter"; // "3 chhod ke sab colour"
    const excluded = parts[after ? i - 1 : i + 1];
    if (excluded?.type !== "list" || excluded.of !== "numbers") throw new Unclear();
    let base: Part | undefined = after ? parts[i + 1] : undefined;
    if (!after) {
      let b = i - 1;
      const modeBefore = parts[b]?.type === "mode";
      if (modeBefore) b--;
      base = parts[b];
      const modeAfter = parts[i + 2]?.type === "mode";
      const modeAtFront = parts[b - 1]?.type === "mode";
      if (base?.type === "list" && modeAfter) {
        // "All except 3 colour": is 3 the colour page, or the others?
        if (!modeBefore && !modeAtFront) throw new Unclear();
        // "All colour except 3 black": 3 has its own instruction.
        base.pages = base.pages.filter((page) => !excluded.pages.includes(page));
        base.of = "numbers";
        remove(i, 1);
        continue;
      }
    }
    if (base === undefined && !after) { // "print except 3"
      throw new Unclear();
    }
    if (base?.type !== "list" || base.of === "rest") throw new Unclear();
    base.pages = base.pages.filter((page) => !excluded.pages.includes(page));
    base.of = "numbers"; // it no longer means every page
    if (!base.pages.length) throw new Unclear();
    left.push(...excluded.pages);
    remove(after ? i - 1 : i, 2);
    i -= after ? 2 : 1;
  }
  return left;
}

/**
 * Decides which list each "colour" or "black" belongs to: the one before it or
 * the one after it. The closest match wins. Null means that it is not clear.
 */
function bind(parts: Part[], gaps: Gap[]): { list: List; mode: Mode | null }[] | null {
  const modeAt = parts.flatMap((part, i) => (part.type === "mode" ? [i] : []));
  if (modeAt.length > 8) throw new Unclear();
  let best = Infinity, winner: Map<number, number> | null = null, tie = false;
  const listCount = parts.length - modeAt.length;
  const attempt = (k: number, cost: number, used: Map<number, number>) => {
    if (cost > best) return;
    if (k === modeAt.length) {
      cost += (listCount - used.size) * 4;
      if (cost < best) { best = cost; winner = new Map(used); tie = false; } else if (cost === best) tie = true;
      return;
    }
    const at = modeAt[k]!;
    for (const [list, gap] of [[at - 1, gaps[at]], [at + 1, gaps[at + 1]]] as const) {
      if (parts[list]?.type !== "list" || used.has(list)) continue;
      used.set(list, at);
      attempt(k + 1, cost + gap!, used);
      used.delete(list);
    }
    attempt(k + 1, cost + 100, used);
  };
  attempt(0, 0, new Map());
  if (tie || best >= 100 || !winner) return null;
  const chosen: Map<number, number> = winner;
  return parts.flatMap((part, i) => {
    if (part.type !== "list") return [];
    const mode = chosen.has(i) ? parts[chosen.get(i)!] : null;
    return [{ list: part, mode: mode?.type === "mode" ? mode.mode : null }];
  });
}
