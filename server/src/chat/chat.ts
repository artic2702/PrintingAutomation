// The steps of a chat with a student: pages and colour, copies, sides, confirm, pay.
// The student taps. Typed text counts only when we ask for page numbers. It knows
// nothing about the dashboard, so WhatsApp can use it later. WhatsApp allows 1024
// characters, and then 3 buttons (20 characters each) or one list: a menu button
// (20) that opens at most 10 rows (title 24, description 72). One tap, one choice.
// https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-list-messages/
import { randomUUID } from "node:crypto";
import { UserError } from "../errors.ts";
import { formatPages, parsePages } from "../pages.ts";
import type { ChatRow, FileRow, OrderRow, Shop, WaitingChat } from "../shop.ts";
import { namePages, readPages } from "./read.ts";

export type Button = { id: string; title: string };
export type Row = Button & { description: string };
/** What the shop understood so far, for a screen that can show it. The counts and prices are for all copies. */
export type Choice = {
  file: string; pageCount: number; colour: string; bw: string;
  /** Pages that still need colour or black and white. */
  open: string;
  copies: number; twoSided: boolean;
  /** Null until every page is decided. */
  price: { bwCount: number; colourCount: number; bw: number; colour: number; total: number } | null;
};
/** Either buttons or a list, never both. */
export type Reply = { text: string; buttons: Button[]; list: { button: string; rows: Row[] } | null; showQr: boolean; choice: Choice | null };

type Stage = "colour" | "customize" | "pickColour" | "leaveOut" | "copies" | "moreCopies" | "sides" | "confirm" | "change" | "pay" | "done" | "closed";
type State = {
  /** Goes up with every reply, so old buttons can be recognised. */
  step: number;
  stage: Stage;
  /** What can be tapped now. */
  options: string[];
  pages: number[];
  /** Null until the student chooses. The other pages are black and white. */
  colour: number[] | null;
  /** While picking: the colour pages, or the pages that stay. */
  draft: number[];
  copies: number;
  twoSided: boolean;
  /** The student has seen the summary, so a change goes straight back to it. */
  summed: boolean;
  orderId: number | null;
  total: number | null; // the price the student saw
};
/** What an earlier version saved. */
type OldState = { step: number; stage: string; colour: number[]; bw: number[]; open: number[]; copies: number; twoSided: boolean; orderId: number | null };

const tapLimit = 9; // one row for each page, and "Done"
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0 })}`;
const sorted = (pages: Iterable<number>) => [...new Set(pages)].sort((a, b) => a - b);
const copiesText = (n: number) => `${n} ${n === 1 ? "copy" : "copies"}`;
const upper = (text: string) => text[0]!.toUpperCase() + text.slice(1);
const allPages = (file: FileRow) => Array.from({ length: file.page_count }, (_, i) => i + 1);

/** A new chat. The file may come with it or later. */
export function startChat(shop: Shop, input: Record<string, unknown>): { id: string; replies: Reply[] } {
  const { customer, phone } = shop.contact(input);
  // Trusted is set by the shop. Nothing in a message can change it.
  const chat: WaitingChat = { id: randomUUID(), customer, phone, trusted: input.trusted === true ? 1 : 0 };
  const text = messageText(input.text);
  if (input.fileId !== undefined) return { id: chat.id, replies: [addFile(shop, chat, input.fileId)] };
  shop.saveWaitingChat(chat);
  return { id: chat.id, replies: text.trim() ? [askFile()] : [] };
}

const askFile = (): Reply => ({
  text: "Please send the file you want to print. If you have sent it, wait a moment while I read it. Then you can tap what you want.",
  buttons: [], list: null, showQr: false, choice: null,
});

/** Text sent before the file or with it is not read: the student taps instead. */
function addFile(shop: Shop, waiting: WaitingChat, fileId: unknown): Reply {
  const file = shop.file(typeof fileId === "string" ? fileId : "");
  const reply = new Chat(shop, { ...waiting, file_id: file.id, state: "" }, file, firstState(file)).ask();
  shop.deleteWaitingChat(waiting.id);
  return reply;
}

const firstState = (file: FileRow): State => ({
  step: 0, stage: "colour", options: [], pages: allPages(file), colour: null, draft: [], copies: 1, twoSided: false,
  summed: false, orderId: null, total: null,
});

function readState(json: string, file: FileRow): State {
  const saved = JSON.parse(json) as State | OldState;
  if ("pages" in saved) return saved;
  // From an earlier version: its buttons do not work any more, so the next reply shows the current step.
  const pages = sorted([...saved.colour, ...saved.bw]);
  const decided = pages.length > 0 && !saved.open.length;
  const stage = saved.stage === "closed" || saved.stage === "pay" || saved.stage === "done" ? saved.stage : decided ? "confirm" : "colour";
  return {
    ...firstState(file), step: saved.step, stage, copies: saved.copies, twoSided: saved.twoSided, orderId: saved.orderId,
    ...(decided && { pages, colour: saved.colour }),
  };
}

/** The student typed something, tapped something or sent a file. */
export function answer(shop: Shop, id: string, input: Record<string, unknown>): { replies: Reply[] } {
  const text = messageText(input.text);
  const waiting = shop.waitingChat(id);
  if (waiting) return { replies: [input.fileId !== undefined ? addFile(shop, waiting, input.fileId) : askFile()] };
  const row = shop.chat(id);
  const file = shop.file(row.file_id);
  const chat = new Chat(shop, row, file, readState(row.state, file));
  if (input.fileId !== undefined) return { replies: [chat.ask("I already have a file in this chat. Please start a new chat for another file.")] };
  return { replies: [typeof input.button === "string" ? chat.tapped(input.button) : chat.typed(text)] };
}

function messageText(value: unknown): string {
  if (value !== undefined && typeof value !== "string") throw new UserError("The message is not valid");
  return value ?? "";
}

class Chat {
  private readonly shop: Shop;
  private readonly row: ChatRow;
  private readonly file: FileRow;
  private state: State;
  constructor(shop: Shop, row: ChatRow, file: FileRow, state: State) {
    this.shop = shop;
    this.row = row;
    this.file = file;
    this.state = state;
  }

  // ---- What the student did ----

  tapped(id: string): Reply {
    const [step, action = ""] = id.split(":");
    // An old button, or a second tap: change nothing and show where we are.
    if (Number(step) !== this.state.step || !this.state.options.includes(action)) return this.ask("That button is from an earlier message.");
    return this.act(action);
  }

  /** Never chooses, confirms, pays or cancels, except that it can name pages when we ask for them. */
  typed(text: string): Reply {
    const s = this.state;
    if (this.typesPages()) return this.typedPages(text);
    return this.ask(s.stage === "done" || s.stage === "closed" ? "" : "Please tap one of the options below.");
  }

  private act(action: string): Reply {
    const s = this.state;
    const [name, number] = action.split("-");
    switch (name) {
      case "allBw": return this.setColour([]);
      case "allColour": return this.setColour(s.pages);
      case "front": return this.setColour([1]);
      case "found": return this.setColour(this.found());
      case "customize": return this.go("customize");
      case "pickColour":
        s.draft = (s.colour ?? []).filter((page) => s.pages.includes(page));
        return this.go("pickColour");
      case "leaveOut":
        s.draft = s.pages;
        return this.go("leaveOut");
      case "page": return this.togglePage(Number(number));
      case "pagesDone": return s.stage === "pickColour" ? this.setColour(s.draft) : this.setPages(s.draft);
      case "everyPage": return this.setPages(allPages(this.file));
      case "back": return this.go(s.stage === "customize" ? "colour" : s.stage === "change" ? "confirm" : "customize");
      case "more": return this.go("moreCopies");
      case "copies":
        s.copies = Number(number);
        return this.go(!s.summed && this.canChooseSides() ? "sides" : "confirm");
      case "oneSide": case "bothSides":
        s.twoSided = name === "bothSides";
        return this.go("confirm");
      case "yes": return this.makeOrder();
      case "change": return this.go("change");
      case "changePages": return this.go("colour");
      case "changeCopies": return this.go("copies");
      case "changeSides": return this.go("sides");
      case "cancel": return this.cancel();
      case "upi": case "counter": return this.pay(name);
      default: throw new Error(`Unknown action ${action}`);
    }
  }

  private go(stage: Stage, note = ""): Reply {
    this.state.stage = stage;
    return this.ask(note);
  }

  // ---- Pages and colour ----

  private setColour(colour: number[]): Reply {
    this.state.colour = colour;
    return this.go(this.state.summed ? "confirm" : "copies");
  }

  /** Other pages can change what should be colour, so that is asked again. */
  private setPages(pages: number[]): Reply {
    this.state.pages = pages;
    this.state.colour = null;
    return this.go("colour");
  }

  private togglePage(page: number): Reply {
    const s = this.state;
    const draft = s.draft.includes(page) ? s.draft.filter((other) => other !== page) : sorted([...s.draft, page]);
    if (s.stage === "leaveOut" && !draft.length) return this.ask("At least one page must stay.");
    s.draft = draft;
    return this.ask();
  }

  /** Too many pages for a list, so the student types the numbers. */
  private typesPages(): boolean {
    const s = this.state;
    return (s.stage === "pickColour" && s.pages.length > tapLimit) || (s.stage === "leaveOut" && this.file.page_count > tapLimit);
  }

  private typedPages(text: string): Reply {
    const s = this.state;
    const read = readPages(text, this.file.page_count);
    if (s.stage === "pickColour") {
      const colour = read && !read.skip.length ? (read.colour.length ? read.colour : read.bw.length ? [] : read.plain) : [];
      if (colour.length && colour.every((page) => s.pages.includes(page))) return this.setColour(colour);
    } else if (read && !read.colour.length && !read.bw.length && !(read.skip.length && read.plain.length)) {
      const left = [...read.skip, ...read.plain];
      const pages = allPages(this.file).filter((page) => !left.includes(page));
      if (left.length && pages.length) return this.setPages(pages);
      if (left.length) return this.ask("At least one page must stay.");
    }
    return this.ask("I could not use that, so nothing has changed.");
  }

  /** The pages to print that seem to have colour. Empty if there are none or it is not known. */
  private found(): number[] {
    if (!this.file.colour_found) return [];
    const found = new Set(parsePages(this.file.colour_found, this.file.page_count));
    return this.state.pages.filter((page) => found.has(page));
  }

  private price(colour: number[], copies = this.state.copies): number {
    return this.shop.quote({ fileId: this.file.id, pages: formatPages(this.state.pages), colourPages: formatPages(colour), copies }).total;
  }

  private canChooseSides(): boolean {
    const s = this.state;
    return s.pages.length > 1 && this.shop.canPrintTwoSided(s.colour!.length > 0);
  }

  // ---- What we ask ----

  /** Asks the current question. The note comes before it. */
  ask(note = ""): Reply {
    const s = this.state;
    if (s.orderId !== null) {
      const order = this.shop.order(s.orderId);
      if (s.stage !== "pay" || order.state !== "waiting") return this.say([note, this.progress(order)]);
    }
    switch (s.stage) {
      case "colour": return this.askColour(note);
      case "customize": return this.askCustom(note);
      case "pickColour": case "leaveOut": return this.typesPages() ? this.askNumbers(note) : this.askTaps(note);
      case "copies": return this.say([note, `How many copies? One copy is ${rupees(this.price(s.colour!, 1))}.`], [["copies-1", "1 copy"], ["copies-2", "2 copies"], ["more", "More"]]);
      case "moreCopies": return this.sayList([note, "How many copies? For any other number, ask at the counter."], "Choose copies",
        [3, 4, 5, 6, 7, 8, 9, 10, 20, 50].map((n) => [`copies-${n}`, copiesText(n), rupees(this.price(s.colour!, n))]));
      case "sides": return this.say([note, "Print on one side of the paper, or on both sides? The price is the same."], [["oneSide", "One side"], ["bothSides", "Both sides"]]);
      case "confirm": return this.askConfirm(note);
      case "change": return this.askChange(note);
      case "pay": return this.askPayment(note);
      default: return this.say([note, "This chat was cancelled. Send the file again to start over."]);
    }
  }

  private askColour(note: string): Reply {
    const s = this.state;
    const count = this.file.page_count, found = this.found();
    const lines = [note, `${this.file.name.slice(-60)} has ${count} page${count === 1 ? "" : "s"}.`];
    if (s.pages.length < count) lines.push(`I will print ${namePages(s.pages)}.`);
    if (this.file.colour_found !== null) {
      lines.push(!found.length ? "I found no colour." : found.length === s.pages.length ? (found.length === 1 ? "It has colour." : "All of these pages have colour.")
        : `${upper(namePages(found))} ${found.length === 1 ? "has" : "have"} colour.`);
    }
    lines.push(`All black and white: ${rupees(this.price([]))}`, `All colour: ${rupees(this.price(s.pages))}`);
    if (s.copies > 1) lines.push(`These prices are for ${copiesText(s.copies)}.`);
    lines.push(count > 1 ? "To mix them or leave out pages, tap Customize." : "Which one do you want?");
    return this.say(lines, [["allBw", "All black and white"], ["allColour", "All colour"], ...(count > 1 ? [["customize", "Customize"] as const] : [])]);
  }

  private askCustom(note: string): Reply {
    const s = this.state;
    const found = this.found(), rest = "the rest black and white";
    const rows: [string, string, string][] = [];
    if (s.pages.length > 1) {
      if (s.pages[0] === 1) rows.push(["front", "Front page in colour", `Page 1 in colour, ${rest}. ${rupees(this.price([1]))}`]);
      if (found.length && found.length < s.pages.length && !(found.length === 1 && found[0] === 1)) {
        const names = namePages(found).length <= 24 ? upper(namePages(found)) : `${found.length} pages`;
        rows.push(["found", "Colour pages in colour", `${names} in colour, ${rest}. ${rupees(this.price(found))}`]);
      }
      rows.push(["pickColour", "Choose colour pages", s.pages.length > tapLimit ? "Type the page numbers you want in colour" : "Tap the pages you want in colour"]);
    }
    rows.push(["leaveOut", "Leave out pages", "Do not print some of the pages"], ["back", "Go back", "All black and white, or all colour"]);
    return this.sayList([note, "How should I print it?"], "See options", rows);
  }

  private askTaps(note: string): Reply {
    const s = this.state;
    if (s.stage === "leaveOut") {
      const left = allPages(this.file).filter((page) => !s.draft.includes(page));
      return this.sayList([note, `Print: ${namePages(s.draft)}`, left.length && `Leave out: ${namePages(left)}`, "Tap a page to change it. Tap Done when it is right."], "Choose pages", [
        ...allPages(this.file).map((page): [string, string, string] => (s.draft.includes(page)
          ? [`page-${page}`, `Page ${page}: print`, "Tap to leave it out"] : [`page-${page}`, `Page ${page}: left out`, "Tap to print it"])),
        ["pagesDone", "Done", `Print ${namePages(s.draft)}`]]);
    }
    const bw = s.pages.filter((page) => !s.draft.includes(page));
    return this.sayList([note, s.draft.length && `Colour: ${namePages(s.draft)}`, bw.length && `Black and white: ${namePages(bw)}`, "Tap a page to change it. Tap Done when it is right."], "Choose pages", [
      ...s.pages.map((page): [string, string, string] => (s.draft.includes(page)
        ? [`page-${page}`, `Page ${page}: colour`, "Tap for black and white"] : [`page-${page}`, `Page ${page}: black`, "Tap for colour"])),
      ["pagesDone", "Done", `${s.draft.length || "No"} ${s.draft.length === 1 ? "page" : "pages"} in colour. ${rupees(this.price(s.draft))}`]]);
  }

  private askNumbers(note: string): Reply {
    const s = this.state;
    const colour = s.stage === "pickColour", count = this.file.page_count;
    const from = colour ? s.pages : allPages(this.file); // more than 9, so the example always fits
    const example = formatPages([from[0]!, from[1]!, from[2]!, from[6]!]).replaceAll(",", ", ");
    return this.say([
      note, `Your file has ${count} pages.`, colour && s.pages.length < count && `I will print ${namePages(s.pages)}.`,
      `Type the numbers of the pages ${colour ? "you want in colour" : "to leave out"}, such as "${example}".`,
      colour && "The rest will be black and white.",
    ], [...(!colour && s.pages.length < count ? [["everyPage", "Print all pages"] as const] : []), ["back", "Go back"]]);
  }

  private askConfirm(note: string): Reply {
    const s = this.state;
    const colour = s.colour!, bw = s.pages.filter((page) => !colour.includes(page));
    const lines = [note];
    if (s.twoSided && !this.canChooseSides()) {
      s.twoSided = false;
      if (s.pages.length > 1) lines.push("This shop cannot print these pages on both sides, so they are on one side.");
    }
    s.summed = true;
    s.total = this.price(colour);
    const left = allPages(this.file).filter((page) => !s.pages.includes(page));
    if (colour.length) lines.push(`Colour: ${namePages(colour)}`);
    if (bw.length) lines.push(`Black and white: ${namePages(bw)}`);
    if (left.length) lines.push(`Not printed: ${namePages(left)}`);
    lines.push(`${copiesText(s.copies)}, ${s.twoSided ? "both sides" : "one side"}`, `Total: ${rupees(s.total)}`, "Is this right?");
    return this.say(lines, [["yes", "Yes, correct"], ["change", "Change"], ["cancel", "Cancel"]]);
  }

  private askChange(note: string): Reply {
    const s = this.state;
    return this.sayList([note, "What do you want to change?"], "See options", [
      ["changePages", "Colour and pages", "Choose colour again, or leave out pages"], ["changeCopies", "Copies", `Now ${copiesText(s.copies)}`],
      ...(this.canChooseSides() ? [["changeSides", "Sides", `Now ${s.twoSided ? "both sides" : "one side"}`] as [string, string, string]] : []),
      ["back", "Change nothing", "Go back to the total"]]);
  }

  private askPayment(note: string): Reply {
    const order = this.shop.order(this.state.orderId!);
    return this.say([note, `This is order #${order.id}.`, `How will you pay ${rupees(order.total)}?`], [["upi", "UPI QR"], ["counter", "Pay at counter"], ["cancel", "Cancel"]]);
  }

  // ---- The order ----

  private makeOrder(): Reply {
    const s = this.state;
    if (this.price(s.colour!) !== s.total) return this.ask("The shop changed its prices.");
    const order = this.shop.createOrder({
      fileId: this.file.id, customer: this.row.customer, phone: this.row.phone, trusted: !!this.row.trusted,
      pages: formatPages(s.pages), colourPages: formatPages(s.colour!), copies: s.copies, twoSided: s.twoSided && this.canChooseSides(),
    }, Date.now(), true);
    s.orderId = order.id;
    return this.go("pay", "Thank you.");
  }

  private pay(how: "upi" | "counter"): Reply {
    const s = this.state;
    const order = this.shop.choosePayment(s.orderId!, how);
    s.stage = "done";
    if (order.state !== "waiting") {
      return this.say([order.state === "printing" && !order.paid_at ? `We are printing order #${order.id} now. Pay ${rupees(order.total)} when you collect it.` : this.progress(order)]);
    }
    if (how === "counter") return this.say([`Please pay ${rupees(order.total)} at the counter and say order #${order.id}. We print it after that.`]);
    if (!this.shop.settings().qr_type) return this.say([`Please ask for the UPI QR at the counter and pay ${rupees(order.total)} for order #${order.id}. We print it after that.`]);
    return { ...this.say([`Pay ${rupees(order.total)} with this QR for order #${order.id}. The shop checks the payment, then prints.`]), showQr: true };
  }

  private cancel(): Reply {
    const s = this.state;
    if (s.orderId !== null) {
      if (this.shop.order(s.orderId).state !== "waiting") return this.ask();
      this.shop.cancel(s.orderId);
    }
    s.stage = "closed";
    return this.say(["Cancelled. Nothing will be printed. Send the file again to start over."]);
  }

  private progress(order: OrderRow): string {
    return {
      waiting: `Order #${order.id} is saved. We print it after you pay ${rupees(order.total)}.`,
      printing: `Order #${order.id} is printing.`,
      hold: `Order #${order.id} is delayed at the printer. The shop is looking at it.`,
      ready: `Order #${order.id} is ready to collect.`,
      completed: `Order #${order.id} is finished.`,
      cancelled: `Order #${order.id} was cancelled. Send the file again to start over.`,
    }[order.state] + (order.state === "cancelled" || order.state === "completed" ? "" : " To change it, ask at the counter.");
  }

  // ---- Replies ----

  private say(lines: (string | false | 0)[], buttons: (readonly [string, string])[] = [], list: Reply["list"] = null): Reply {
    const s = this.state;
    s.step++;
    s.options = [...buttons.map(([action]) => action), ...(list?.rows ?? []).map((row) => row.id)];
    this.shop.saveChat({ ...this.row, state: JSON.stringify(s) });
    const id = (action: string) => `${s.step}:${action}`;
    return {
      text: lines.filter(Boolean).join("\n"), buttons: buttons.map(([action, title]) => ({ id: id(action), title })),
      list: list && { ...list, rows: list.rows.map((row) => ({ ...row, id: id(row.id) })) }, showQr: false, choice: this.choice(),
    };
  }

  /** Each row is an action, a title and a description. */
  private sayList(lines: (string | false | 0)[], button: string, rows: [string, string, string][]): Reply {
    return this.say(lines, [], { button, rows: rows.map(([id, title, description]) => ({ id, title, description })) });
  }

  private choice(): Choice | null {
    const s = this.state;
    if (s.stage === "closed") return null;
    const pages = s.stage === "leaveOut" ? s.draft : s.pages;
    const picked = s.stage === "leaveOut" ? null : s.stage === "pickColour" && !this.typesPages() ? s.draft : s.colour;
    const list = (some: number[]) => (some.length ? formatPages(some) : "");
    const shown = {
      file: this.file.name, pageCount: this.file.page_count, copies: s.copies, twoSided: s.twoSided,
      colour: list(picked ?? []), bw: picked ? list(pages.filter((page) => !picked.includes(page))) : "", open: picked ? "" : list(pages),
    };
    if (s.orderId !== null) { // an order keeps the price it was made with
      const o = this.shop.order(s.orderId);
      return { ...shown, price: { bwCount: o.bw_count, colourCount: o.colour_count, bw: o.bw_count * o.bw_price, colour: o.colour_count * o.colour_price, total: o.total } };
    }
    if (!picked) return { ...shown, price: null };
    const q = this.shop.quote({ fileId: this.file.id, pages: formatPages(pages), colourPages: list(picked), copies: s.copies });
    return { ...shown, price: { bwCount: q.bwCount, colourCount: q.colourCount, bw: q.bwCount * q.bwPrice, colour: q.colourCount * q.colourPrice, total: q.total } };
  }
}
