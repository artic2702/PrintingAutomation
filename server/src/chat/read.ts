// Reads a student's message, such as "1 to 3 colour, rest black, 2 copies".
// Plain rules, no outside service. Every word must be understood: if one is
// not, or if a message can mean two things, the answer is a question. A single
// number is a page ("3 colour"), but "3 pages" can be a count, so that is asked.
import { formatPages } from "../pages.ts";

export type Mode = "colour" | "bw" | "skip";
/** Answers to an earlier question, used when the same message is read again. */
export type Known = { count?: "page" | "pages"; plain?: Mode; others?: Mode };
export type Pages = {
  colour: number[]; bw: number[]; skip: number[];
  /** Named without saying colour or black and white. */
  plain: number[];
  /** Listed as both colour and black and white. */
  twice: number[];
  /** "Only" these: earlier choices do not count any more. */
  only: boolean;
  /** Only pages such as "front page" were named, so the other pages may just be forgotten. */
  alone: boolean;
};
export type Reading =
  | { kind: "yes" | "no" | "cancel" | "nothing" }
  | { kind: "ask"; question: string; missing?: keyof Known; count?: number;
    /** There is a word that has nothing to do with pages, so this may be another kind of message. */
    unknown?: boolean }
  /** mode: no pages were named. rest: only "the rest" was named. */
  | { kind: "change"; mode?: Mode; rest?: Mode; onlyColour?: boolean; pages?: Pages; copies?: number; twoSided?: boolean };

const maxLength = 500;
const maxCopies = 99;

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
export function oneTypo(a: string, b: string): boolean {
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

type Name = Mode | "yes" | "no" | "cancel" | "all" | "rest" | "except" | "exceptAfter" | "only" | "double" | "single" | "and" | "break" | "fill";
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
define("yes", "yes|y|ya|yaa|yeah|yep|yup|yes please|ok|okay|okk|oky|k|haan|han|haa|ha|hn|ji|ji haan|haan ji|correct|right|sahi|sahi hai|theek|thik|theek hai|thik hai|confirm|confirmed|done|fine|perfect|sure|go ahead|all good|all correct|all ok|all right|looks good|👍|✅|👌");
define("no", "change|change it|change karo|change this|edit|nope|not ok|not okay|not correct|not right|wrong|incorrect|galat|👎|❌");
define("cancel", "cancel|cancel it|cancel karo|cancel kar do|stop|rehne do|rahne do");
define("all", "all|all the|all of the|all of them|sab|sabhi|saare|sare|sara|saara|full|pura|poora|puri|poori|pure|everything|whole|entire|complete|every");
define("rest", "rest|everything else|all else|the rest|rest of the|rest all|rest of all|baaki|baki|baaki sab|baki sab|baaki ke|baaki sare|baki sare|baaki saare|other|others|the others|remaining|all other|all others|all the other|all the rest|bache hue|bacha hua");
define("except", "without|except|except for|excluding|exclude|apart from|other than|but not|leaving|minus");
define("exceptAfter", "chhod ke|chod ke|chhodke|chodke|chhod kar|chod kar|chhodkar|chodkar|ko chhod ke|ko chod ke|ko chhodkar|ko chodkar|ko chhod kar|ko chod kar|ke alava|ke alawa|ke siva");
define("only", "only|sirf|bas|just|keval");
define("double", "both side|both sides|both the sides|both sided|double side|double sides|double sided|doubleside|doublesided|two side|two sides|two sided|2 side|2 sides|2 sided|dono side|dono sides|dono taraf|dono tarf|do side|do taraf|back to back|back 2 back|back - to - back|b2b|b 2 b|front back|front and back|front & back|front n back|front / back|duplex|back side also");
define("single", "single side|single sides|single sided|singleside|singlesided|one side|one sided|1 side|1 sided|ek side|ek taraf|one side only|not both sides|not double sided|no double side|no duplex");
define("and", ",|and|&|aur|or bhi|plus|+|then|phir|also|n|but|lekin|with");
define("break", "\n|;|.|।|।|!|?");
define("fill", "please|pls|plz|plzz|plse|kindly|print|printing|prints|printout|printouts|print out|xerox|karo|kar|kardo|kar do|kr do|krdo|kar dena|kr dena|kardena|karna|krna|karwana|karwa do|karwa dena|karke|karein|dena|dedo|de do|nikal do|nikaal do|nikalna|hai|h|hain|ho|hona|bhaiya|bhaiyya|bhai|bro|sir|madam|mam|uncle|anna|dear|hi|hii|hello|hey|namaste|i|we|me|my|mera|meri|mere|mujhe|the|this|these|is|are|it|its|in|into|ka|ki|ke|ko|mein|mai|chahiye|chaiye|chahie|want|need|make|give|take|should|must|be|will|would|like|can|you|u|for|of|on|as|bhi|too|thanks|thank you|thankyou|thx|file|pdf|doc|document|wala|wale|wali|rakho|rakhna|each|page|pages|pg|pgs|:|=|(|)|[|]|\"|*|_|🙏|😊|🙂|👋");

const pageWords = words("page pages pg pgs p pp pge paper sheet panna panne");
const copyWords = words("copy copies copys copie cps set sets prints printouts photocopy photocopies");
const toWords = words("to - se till until upto through thru tak");
const firstWords = words("first pehla pehle pehli pahla pahle starting shuru");
const pageWord = /^(?:page|pages|pg|pgs|pge)$/;
const lastWords = words("last lst aakhri akhri aakhiri akhiri ending end final");
const numberWords: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5,
};
const placeWords: Record<string, number> = { second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };

// ---- From words to parts ----

type List = {
  type: "list"; of: "numbers" | "all" | "rest"; pages: number[];
  /** The 10 of "10 pages", which may be a page or a count. */
  count: number | null;
  /** Closed: more numbers after it are a new list. */
  counted: boolean;
  /** Where "and" stood, in case the list belongs to two instructions. */
  joints: { at: number; and: boolean }[];
};
type Part = List | { type: "mode"; mode: Mode } | { type: "except" | "exceptAfter" };
type Gap = 0 | 1 | 2; // nothing, "and" or a comma, a new line or a full stop

class UnknownWords extends Error {}
/** Stops reading and asks. */
class Ask extends Error {
  readonly missing: keyof Known | undefined;
  readonly count: number | undefined;
  constructor(question: string, missing?: keyof Known, count?: number) {
    super(question);
    this.missing = missing;
    this.count = count;
  }
}

/** "All" and "the rest" do not bring back pages that were left out before. */
export function readMessage(text: string, pageCount: number, known: Known = {}, leftOut: number[] = []): Reading {
  try {
    return read(text, pageCount, known, new Set(leftOut));
  } catch (error) {
    if (error instanceof UnknownWords) return { kind: "ask", question: error.message, unknown: true };
    if (error instanceof Ask) {
      return { kind: "ask", question: error.message, ...(error.missing && { missing: error.missing }), ...(error.count && { count: error.count }) };
    }
    throw error;
  }
}

function read(text: string, pageCount: number, known: Known, leftOut: Set<number>): Reading {
  if (text.length > maxLength) throw new UnknownWords(`That message is too long for me.`);
  const clean = text.normalize("NFKC").toLowerCase().replace(/['’`]/g, "").replace(/[‐-―−]/g, "-").replace(/[\p{Emoji_Modifier}\uFE0F]/gu, "");
  const tokens = split(clean).map(plainWord);

  const parts: Part[] = [];
  const gaps: Gap[] = []; // gaps[i] is what stands before parts[i]
  let gap: Gap = 0;
  let only = false, yes = false, no = false, cancel = false, copies: number | undefined, twoSided: boolean | undefined;
  const unread: string[] = [];
  const add = (part: Part) => { parts.push(part); gaps.push(gap); gap = 0; };
  const exists = (page: number) => {
    if (page < 1 || page > pageCount) throw new Ask(`There is no page ${page}.`);
    return page;
  };
  const range = (from: number, to: number) => {
    exists(from); exists(to);
    if (to < from) throw new Ask(`"${from} to ${to}" goes backwards. Do you mean ${to} to ${from}?`);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  };
  const addNumbers = (pages: number[], count: number | null = null, counted = false) => {
    const last = parts.at(-1);
    // "3, 5 and 7" is one list. "10 pages, 3 colour" is not.
    if (last?.type === "list" && last.of === "numbers" && gap < 2 && !last.counted) {
      last.joints.push({ at: last.pages.length, and: joinedByAnd });
      last.pages.push(...pages);
      gap = 0;
    } else add({ type: "list", of: "numbers", pages, count, counted, joints: [] });
  };
  let joinedByAnd = false;
  let places = 0; // pages named by their place, such as "front page"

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
    return token === "do" && copyWords.has(tokens[i + 1] ?? "") ? { n: 2, next: i + 1, place: false } : null;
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
  const setCopies = (n: number) => {
    if (n < 1 || n > maxCopies) throw new Ask(`I can print from 1 to ${maxCopies} copies. How many do you want?`);
    if (copies !== undefined && copies !== n) throw new Ask("One order has the same number of copies for every page. How many copies of everything do you want?");
    copies = n;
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
    const pair = /^(and|&|n|aur|\/|\+|,)$/.test(tokens[next] ?? "") ? next + 1 : next;
    if (token === "front" && tokens[pair] === "back") {
      if (/^covers?$/.test(tokens[pair + 1] ?? "")) return { page: 1, next }; // "front and back cover"
      if (!pageWord.test(tokens[pair + 1] ?? "") || number(skipPageWords(pair + 1))) return null; // both sides
      throw new Ask('Do you mean both sides of the paper, or the first and the last page? Please write your message again with "both sides" or "first and last page".');
    }
    if (phraseAt(i)?.name === "double") return null; // "back to back"
    const cover = token === "cover" || tokens[next] === "cover";
    if (token !== "cover" && tokens[next] === "cover") next++;
    while (/^(ka|ke|ki|wala|wale|wali)$/.test(tokens[next] ?? "")) next++;
    const paged = pageWords.has(tokens[next] ?? "");
    if (token === "front" && !paged && lastWords.has(tokens[pair] ?? "")) return { page: 1, next: i + 1 }; // "front and last page"
    if (!paged && !cover) {
      if (token === "title") return null;
      throw new Ask(`Do you mean the ${token} page, or a side of the paper? Please write your message again with "${token === "front" ? "first" : "last"} page", "one side" or "both sides".`);
    }
    next = skipPageWords(next);
    if (token === "back" && !cover && !tokens.some((t) => firstWords.has(t) || /^(front|cover|title)(page)?$/.test(t))) {
      // "Print on the back page also" may mean both sides.
      const before = tokens[i - 1] === "the" ? tokens[i - 2] : tokens[i - 1];
      if (/^(on|also|bhi)$/.test(before ?? "") || /^(also|bhi|too)$/.test(tokens[next] ?? "")) {
        throw new Ask('Do you mean the last page, or both sides of the paper? Please write your message again with "last page" or "both sides".');
      }
    }
    return { page: token === "back" ? pageCount : 1, next };
  };
  const connector = (i: number) => (tokens[i] === "up" && tokens[i + 1] === "to" ? i + 2 : toWords.has(tokens[i] ?? "") ? i + 1 : null);

  for (let i = 0; i < tokens.length; ) {
    const token = tokens[i]!;
    // A number of copies: "2 copies", "copies: 2", "x2", "2x".
    const count = number(i);
    if (count && !count.place && copyWords.has(tokens[count.next] ?? "")) { setCopies(count.n); i = count.next + 1; continue; }
    if (count && !count.place && tokens[count.next] === "x" && !number(count.next + 1)) { setCopies(count.n); i = count.next + 1; continue; }
    if (count && !count.place && /^(COLOUR|bw|black)$/.test(tokens[count.next] ?? "") && copyWords.has(tokens[count.next + 1] ?? "")) { // "2 colour copies"
      setCopies(count.n);
      tokens.splice(count.next + 1, 1);
      i = count.next;
      continue;
    }
    if (token === "x" || copyWords.has(token)) {
      let at = i + 1;
      while (tokens[at] === ":" || tokens[at] === "=" || tokens[at] === "-") at++;
      const after = number(at);
      if (after && !after.place && connector(after.next) === null && !pageWords.has(tokens[after.next] ?? "")) { setCopies(after.n); i = after.next; continue; }
    }
    if (token === "single" && copyWords.has(tokens[i + 1] ?? "")) { setCopies(1); i += 2; continue; }

    // "No cover page" leaves it out. "No, cover page colour" is a correction.
    const after = tokens[i + 1] ?? "";
    if (token === "no" && (/^(front|cover|title|back)(page)?$/.test(after) || firstWords.has(after) || lastWords.has(after))) {
      add({ type: "mode", mode: "skip" });
      i++;
      continue;
    }
    const place = namedPage(i);
    if (place) { places++; addNumbers([place.page]); joinedByAnd = false; i = place.next; continue; }

    // First or last pages: "first 3 pages", "last page", "second last page".
    const secondLast = token === "second" && lastWords.has(tokens[i + 1] ?? "");
    if (secondLast) { places++; addNumbers([exists(pageCount - 1)]); i = skipPageWords(i + 2); continue; }
    if (firstWords.has(token) || lastWords.has(token)) {
      let at = i + 1;
      while (/^(ke|ka|ki|wala|wale|the)$/.test(tokens[at] ?? "")) at++;
      const many = number(at);
      if (many && !many.place && connector(many.next) === null && !copyWords.has(tokens[many.next] ?? "")) {
        exists(many.n);
        addNumbers(firstWords.has(token) ? range(1, many.n) : range(pageCount - many.n + 1, pageCount));
        i = skipPageWords(many.next);
      } else {
        places++;
        addNumbers([firstWords.has(token) ? 1 : pageCount]);
        i = skipPageWords(i + 1);
      }
      continue;
    }
    if (token === "odd" || token === "even") {
      const pages = range(1, pageCount).filter((page) => (page % 2 === 1) === (token === "odd") && !leftOut.has(page));
      if (!pages.length) throw new Ask("There are no such pages.");
      add({ type: "list", of: "numbers", pages, count: null, counted: true, joints: [] });
      i = skipPageWords(i + 1);
      continue;
    }

    // Words and phrases, the longest first.
    const phrase = phraseAt(i);
    if (phrase && !(pageWords.has(token) && number(skipPageWords(i)))) {
      let next = i + phrase.tokens.length;
      const name = phrase.name;
      if (name === "colour" || name === "bw" || name === "skip") {
        if (name === "skip" && i === 0 && /^(nahi|nahin|nhi)$/.test(token) && phrase.tokens.length === 1) no = true;
        else {
          const last = parts.at(-1);
          if (!(last?.type === "mode" && last.mode === name)) add({ type: "mode", mode: name }); // "not colour, black" says it twice
        }
      } else if (name === "all" || name === "rest") {
        const many = number(next);
        if (many && pageWords.has(tokens[many.next] ?? "")) { // "all 10 pages"
          if (name === "all" && many.n !== pageCount) throw new Ask(`Your file has ${pageCount} page${pageCount === 1 ? "" : "s"}, not ${many.n}.`);
          if (name === "all") next = many.next;
        }
        add({ type: "list", of: name, pages: name === "all" ? range(1, pageCount).filter((page) => next > i + phrase.tokens.length || !leftOut.has(page)) : [], count: null, counted: false, joints: [] });
        next = skipPageWords(next);
      } else if (name === "except" || name === "exceptAfter") add({ type: name });
      else if (name === "only") only = true;
      else if (name === "double" || name === "single") {
        if (twoSided !== undefined && twoSided !== (name === "double")) throw new Ask("Do you want one side or both sides?");
        twoSided = name === "double";
      } else if (name === "and") {
        const last = parts.at(-1);
        const page = skipPageWords(next);
        if (token === "but" && last?.type === "list" && last.of === "all" && number(page)) add({ type: "except" }); // "all but 3"
        else { if (gap === 0) gap = 1; joinedByAnd = token !== ","; }
      } else if (name === "break") gap = 2;
      else if (name === "yes") yes = true;
      else if (name === "no") no = true;
      else if (name === "cancel") cancel = true;
      i = next;
      continue;
    }
    if (token === "no" && i === 0) { no = true; i++; continue; }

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
          if (tokens[i] === "-" && number(i + 1)) { unread.push("-"); i++; } // "1-3-5"
          continue;
        }
      }
      if (/^onwards?$/.test(tokens[at] ?? "")) { addNumbers(range(first.n, pageCount)); i = at + 1; continue; }
      const counted = !named && at > first.next;
      if (counted && first.n === pageCount && pageCount > 1) add({ type: "list", of: "all", pages: range(1, pageCount), count: null, counted: false, joints: [] });
      else {
        const last = parts.at(-1);
        const continues = last?.type === "list" && last.of === "numbers" && gap < 2 && !last.counted;
        addNumbers([first.n], counted && !continues && first.n !== 1 ? first.n : null, counted && !continues);
      }
      joinedByAnd = false;
      i = at;
      continue;
    }

    // A dash used as decoration: "colour - 1 to 3".
    if (token === "-" && !(number(i - 1) && number(i + 1))) { i++; continue; }
    if (pageWords.has(token)) { i++; continue; }
    if (token === "a" && !number(i + 1)) { i++; continue; } // but not "A4"
    unread.push(token === "COLOUR" ? "colour" : token);
    i++;
  }

  if (unread.length) {
    throw new UnknownWords(`I did not understand "${unread.slice(0, 5).join(" ").slice(0, 40)}".`);
  }
  const nothingElse = !parts.length && copies === undefined && twoSided === undefined && !only;
  if (cancel || (yes && no)) {
    if (cancel && nothingElse && !no) return { kind: "cancel" };
    throw new Ask("I am not sure what you mean.");
  }
  if (nothingElse) return { kind: yes ? "yes" : no ? "no" : "nothing" };

  const result: Extract<Reading, { kind: "change" }> = { kind: "change" };
  if (copies !== undefined) result.copies = copies;
  if (twoSided !== undefined) result.twoSided = twoSided;
  const lists = parts.filter((part) => part.type === "list");
  if (!lists.length) {
    if (parts.some((part) => part.type !== "mode") || parts.length > 1) {
      throw new Ask("Which pages do you mean?");
    }
    if (parts[0]?.type === "mode") {
      result.mode = parts[0].mode;
      if (only && result.mode === "colour") result.onlyColour = true;
    }
    return result;
  }
  const [a, b] = parts;
  if (parts.length === 2 && lists.length === 1 && lists[0]!.of === "rest") { // "rest black": the rest of the earlier choice
    const mode = a!.type === "mode" ? a : b;
    if (mode?.type === "mode") return { ...result, rest: mode.mode };
  }
  const alone = !only && parts.every((part) => part.type === "mode" || (part.type === "list" && part.of === "numbers"))
    && lists.reduce((sum, list) => sum + list.pages.length, 0) === places;
  result.pages = { ...sortPages(parts, gaps, pageCount, known, only, leftOut), alone };
  return result;
}

// ---- From parts to pages ----

const unclear = () => new Ask("I am not sure which pages should be colour.");
const askEach = (pages: number[], missing: keyof Known) =>
  new Ask(`What about ${namePages(pages)}?`, missing);

function sortPages(parts: Part[], gaps: Gap[], pageCount: number, known: Known, only: boolean, leftOut: Set<number>): Omit<Pages, "alone"> {
  parts = [...parts];
  gaps = [...gaps];
  const everyPage = Array.from({ length: pageCount }, (_, i) => i + 1).filter((page) => !leftOut.has(page));
  // The number after "except" is always a page.
  parts.forEach((part, i) => {
    const pages = part.type === "except" ? parts[i + 1] : part.type === "exceptAfter" ? parts[i - 1] : undefined;
    if (pages?.type === "list") pages.count = null;
  });
  checkNumbers(parts, pageCount, known);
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
  if (!bound) throw unclear();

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
  if (background.length > 1) throw unclear();
  for (const { list, mode } of background) for (const page of list.pages) if (!modes.has(page)) mark(page, mode);
  for (const { list, mode } of bound) {
    if (list.of !== "rest") continue;
    if (!mode) { plainRest = true; continue; }
    for (const page of everyPage) if (!modes.has(page) && !plain.has(page)) mark(page, mode);
  }
  if (plainRest) for (const page of everyPage) if (!modes.has(page)) plain.add(page);

  // "Print 1-10, colour 3": the plain list holds the colour page, so the others
  // are black and white. "1-3 colour, 4-6" does not say what 4-6 should be.
  const named = [...modes.keys()].filter((page) => !modes.get(page)!.has("skip"));
  const open = [...plain].filter((page) => !modes.has(page)).sort((a, b) => a - b);
  if (open.length && (known.plain || (named.length && (plainRest || !named.every((page) => plain.has(page)))))) {
    if (!known.plain) throw askEach(open, "plain");
    open.forEach((page) => mark(page, known.plain!));
  }

  const has = (mode: Mode) => [...modes].filter(([, set]) => set.has(mode)).map(([page]) => page).sort((a, b) => a - b);
  // "All colour except 3" and "only 3 colour" leave open what happens to the rest.
  const others = left.length && named.length ? left.filter((page) => !modes.has(page) && !plain.has(page) && !leftOut.has(page))
    : only && has("colour").length ? everyPage.filter((page) => !modes.has(page) && !plain.has(page)) : [];
  if (others.length) {
    if (!known.others) throw askEach(others, "others");
    others.forEach((page) => mark(page, known.others!));
  }
  const skip = [...new Set([...has("skip"), ...(named.length || known.others ? [] : left)])].sort((a, b) => a - b);
  const colour = has("colour").filter((page) => !skip.includes(page));
  const bw = has("bw").filter((page) => !skip.includes(page) && !colour.includes(page));
  return {
    colour, bw, skip, only,
    plain: [...plain].filter((page) => !modes.has(page) && !skip.includes(page)).sort((a, b) => a - b),
    twice: has("bw").filter((page) => colour.includes(page)),
  };
}

/** Every page must exist. "10 pages" can be page 10 or ten pages, so that is asked. */
function checkNumbers(parts: Part[], pageCount: number, known: Known) {
  const lists = parts.filter((part) => part.type === "list" && part.of === "numbers") as List[];
  const counts = lists.filter((list) => list.count !== null);
  for (const { count } of counts) if (count! > pageCount) throw new Ask(`Your file has only ${pageCount} page${pageCount === 1 ? "" : "s"}, not ${count}.`);
  for (const list of lists) for (const page of list.pages) if (page < 1 || page > pageCount) throw new Ask(`There is no page ${page}.`);
  if (counts.length > 1) throw new Ask(`Please write page numbers, such as "1-${counts[0]!.count}", not "${counts[0]!.count} pages".`);
  for (const list of counts) {
    if (!known.count) throw new Ask(`Do you mean page ${list.count}, or pages 1 to ${list.count}?`, "count", list.count!);
    if (known.count === "pages") list.pages = Array.from({ length: list.count! }, (_, i) => i + 1);
  }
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
    if (excluded?.type !== "list" || excluded.of !== "numbers") throw unclear();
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
        if (!modeBefore && !modeAtFront) throw unclear();
        // "All colour except 3 black": 3 has its own instruction.
        base.pages = base.pages.filter((page) => !excluded.pages.includes(page));
        base.of = "numbers";
        remove(i, 1);
        continue;
      }
    }
    if (base === undefined && !after) { // "print except 3"
      throw new Ask(`Which pages do you want? You can write "all except ${formatPages(excluded.pages)}".`);
    }
    if (base?.type !== "list" || base.of === "rest") throw unclear();
    base.pages = base.pages.filter((page) => !excluded.pages.includes(page));
    base.of = "numbers"; // it no longer means every page
    if (!base.pages.length) throw new Ask("Then nothing is left to print.");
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
  if (modeAt.length > 8) throw new Ask(`That is a lot at once. Please write it shorter.`);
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
