// The steps of a chat with a student: choose, confirm, pay. It knows nothing
// about the dashboard, so WhatsApp can use it later. Texts and buttons stay
// within WhatsApp's limits: 1024 characters, 3 buttons, 20 characters each.
// https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-reply-buttons-messages/
import { randomUUID } from "node:crypto";
import { UserError } from "../errors.ts";
import { formatPages, parsePages } from "../pages.ts";
import type { ChatRow, FileRow, OrderRow, Shop, WaitingChat } from "../shop.ts";
import { maxLength, namePages, readMessage, type Known, type Mode, type Reading } from "./read.ts";

export type Button = { id: string; title: string };
/** What the shop understood so far, for a screen that can show it. The counts and prices are for all copies. */
export type Choice = {
  file: string; pageCount: number; colour: string; bw: string;
  /** Pages that still need colour or black and white. */
  open: string;
  copies: number; twoSided: boolean;
  /** Null until every page is decided. */
  price: { bwCount: number; colourCount: number; bw: number; colour: number; total: number } | null;
};
export type Reply = { text: string; buttons: Button[]; showQr: boolean; choice?: Choice | null };

type Action = "allBw" | "allColour" | "customize" | "found" | "type" | "yes" | "change" | "cancel"
  | "upi" | "counter" | "pageNumber" | "answerColour" | "answerBw" | "answerSkip";
type State = {
  /** Goes up whenever the buttons change, so old buttons can be recognised. */
  step: number;
  stage: "choose" | "customize" | "type" | "confirm" | "change" | "pay" | "done" | "closed";
  buttons: { action: Action; title: string }[];
  /** Page numbers. "open" pages still need colour or black and white. */
  colour: number[]; bw: number[]; open: number[];
  /** False while the student has not named any pages: then it is the whole file. */
  named: boolean;
  copies: number;
  twoSided: boolean;
  /** An unclear message that waits for an answer. */
  pending: { text: string; known: Known; missing: keyof Known } | null;
  orderId: number | null;
  total: number | null; // the price the student saw
};
type Change = Extract<Reading, { kind: "change" }>;

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0 })}`;
const sorted = (pages: Iterable<number>) => [...new Set(pages)].sort((a, b) => a - b);
const copiesText = (n: number) => `${n} ${n === 1 ? "copy" : "copies"}`;
const typeHelp = 'Type the pages, for example: "1-3 colour, rest black, 2 copies"';

/**
 * A new chat. The file and the text are both optional: a message may come before
 * the file, or while the file is still being read.
 */
export function startChat(shop: Shop, input: Record<string, unknown>): { id: string; replies: Reply[] } {
  const { customer, phone } = shop.contact(input);
  // Trusted is set by the shop. Nothing in a message can change it.
  const chat: WaitingChat = { id: randomUUID(), customer, phone, trusted: input.trusted === true ? 1 : 0, text: "" };
  const text = messageText(input.text);
  if (input.fileId !== undefined) return { id: chat.id, replies: [addFile(shop, chat, input.fileId, text)] };
  shop.saveWaitingChat(chat);
  return { id: chat.id, replies: text.trim() ? [keepForFile(shop, chat, text)] : [] };
}

/** Reads everything the student wrote before the file was ready as one message. */
function addFile(shop: Shop, waiting: WaitingChat, fileId: unknown, caption: string): Reply {
  const file = shop.file(typeof fileId === "string" ? fileId : "");
  const { text: earlier, ...contact } = waiting;
  const chat = new Chat(shop, { ...contact, file_id: file.id, state: "" }, file, {
    step: 0, stage: "choose", buttons: [], colour: [], bw: [], open: allPages(file), named: false,
    copies: 1, twoSided: false, pending: null, orderId: null, total: null,
  });
  const text = [caption, earlier].filter((part) => part.trim()).join("\n");
  const reply = text ? chat.typed(text) : chat.askNext();
  shop.deleteWaitingChat(waiting.id);
  return reply;
}

function keepForFile(shop: Shop, chat: WaitingChat, text: string): Reply {
  const say = (reply: string): Reply => ({ text: reply, buttons: [], showQr: false });
  const { kind } = readMessage(text, 1); // the page count is not known yet, so only simple words count here
  if (kind === "cancel") {
    shop.saveWaitingChat({ ...chat, text: "" });
    return say("Cancelled. Send a file when you want to print.");
  }
  if (kind === "yes" || kind === "no" || kind === "nothing") return say("Please send the file you want to print.");
  const all = chat.text ? `${chat.text}\n${text}` : text;
  if (all.length > maxLength) return say("That is too long, so I did not keep your last message. Please send the file first.");
  shop.saveWaitingChat({ ...chat, text: all });
  return say("Noted. I will use this as soon as I have read your file. If you have not sent the file yet, please send it now.");
}

/** The student typed something or tapped a button. */
export function answer(shop: Shop, id: string, input: Record<string, unknown>): { replies: Reply[] } {
  const waiting = shop.waitingChat(id);
  if (waiting) {
    const text = messageText(input.text);
    return { replies: [input.fileId !== undefined ? addFile(shop, waiting, input.fileId, text) : keepForFile(shop, waiting, text)] };
  }
  const row = shop.chat(id);
  const chat = new Chat(shop, row, shop.file(row.file_id), JSON.parse(row.state) as State);
  if (input.fileId !== undefined) return { replies: [chat.again("I already have a file in this chat. Please start a new chat for another file.")] };
  return { replies: [typeof input.button === "string" ? chat.tapped(input.button) : chat.typed(messageText(input.text))] };
}

function messageText(value: unknown): string {
  if (value !== undefined && typeof value !== "string") throw new UserError("The message is not valid");
  return value ?? "";
}
const allPages = (file: FileRow) => Array.from({ length: file.page_count }, (_, i) => i + 1);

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
    const [step, action] = id.split(":");
    const button = this.state.buttons.find((b) => b.action === action);
    // An old button, or a second tap: change nothing and show where we are.
    if (!button || Number(step) !== this.state.step) return this.again("That button is from an earlier message.");
    return this.act(button.action);
  }

  typed(text: string): Reply {
    const s = this.state;
    const plain = text.trim().toLowerCase().replace(/[.,!]+$/, "");
    const button = s.buttons.find((b) => b.title.toLowerCase() === plain);
    if (button) return this.act(button.action);
    if (s.stage === "pay") return this.typedPayment(plain);
    if (s.stage === "done" || s.stage === "closed") {
      return s.stage === "done" && readMessage(text, this.file.page_count).kind === "cancel" ? this.act("cancel") : this.again("");
    }
    if (/^customi[sz]e$/.test(plain) && s.stage === "choose") return this.act("customize");

    let reading = readMessage(text, this.file.page_count);
    // A short answer to our question: read the earlier message again with it.
    if (s.pending && s.pending.missing !== "numbersArePages" && reading.kind === "change" && reading.mode && !reading.copies && reading.twoSided === undefined) {
      return this.settle({ [s.pending.missing]: reading.mode });
    }
    return this.follow(text, reading, {});
  }

  private follow(text: string, reading: Reading, known: Known): Reply {
    const s = this.state;
    switch (reading.kind) {
      case "cancel": return this.act("cancel");
      case "yes": return s.stage === "confirm" ? this.act("yes") : this.again("");
      case "no": return s.stage === "confirm" ? this.act("change") : this.again("");
      case "nothing": return this.again("");
      case "ask": {
        if (!reading.missing) return this.again(reading.question, false);
        s.pending = { text, known, missing: reading.missing };
        return this.say(reading.question, reading.missing === "numbersArePages"
          ? [["pageNumber", `Page ${reading.page}`]] : [["answerColour", "Colour"], ["answerBw", "Black and white"], ["answerSkip", "Not printed"]]);
      }
      case "change": {
        const p = reading.pages;
        // "Print all pages", then "front page": what should happen to that page?
        if (p?.plain.length && !p.only && !p.colour.length && !p.bw.length && !p.skip.length && s.named && !s.colour.length && !s.bw.length
          && p.plain.length < s.open.length && p.plain.every((page) => s.open.includes(page))) {
          s.pending = { text, known, missing: "plain" };
          return this.say(`You already chose ${namePages(s.open)}. How should I print ${namePages(p.plain)}? To print nothing else, write "only ${namePages(p.plain)}".`,
            [["answerColour", "Colour"], ["answerBw", "Black and white"], ["answerSkip", "Not printed"]]);
        }
        s.pending = null;
        return this.apply(reading);
      }
    }
  }

  private settle(more: Known): Reply {
    const { text, known } = this.state.pending!;
    const all = { ...known, ...more };
    return this.follow(text, readMessage(text, this.file.page_count, all), all);
  }

  private act(action: Action): Reply {
    const s = this.state;
    switch (action) {
      case "allBw": return this.apply({ kind: "change", mode: "bw" });
      case "allColour": return this.apply({ kind: "change", mode: "colour" });
      case "found": return this.useFound();
      case "customize": {
        s.stage = "customize";
        return this.askCustom();
      }
      case "type": {
        s.stage = "type";
        return this.say(`${typeHelp}.`, []);
      }
      case "pageNumber": return this.settle({ numbersArePages: true });
      case "answerColour": return this.answerMode("colour");
      case "answerBw": return this.answerMode("bw");
      case "answerSkip": return this.answerMode("skip");
      case "yes": return this.makeOrder();
      case "change": {
        s.stage = "change";
        return this.say('What should I change? For example: "page 4 colour", "dont print 5" or "3 copies".', []);
      }
      case "cancel": return this.cancel();
      case "upi": case "counter": return this.pay(action);
    }
  }

  private answerMode(mode: Mode): Reply {
    return this.state.pending ? this.settle({ [this.state.pending.missing]: mode }) : this.apply({ kind: "change", mode });
  }

  // ---- Choosing pages ----

  private apply(change: Change): Reply {
    const s = this.state;
    if (change.onlyColour && this.found().length && this.found().length < s.open.length) return this.useFound(change);
    if (change.copies !== undefined) s.copies = change.copies;
    if (change.twoSided !== undefined) s.twoSided = change.twoSided;
    let colour = new Set(s.colour), bw = new Set(s.bw), open = new Set(s.open);
    const put = (page: number, mode: Mode | "open") => {
      for (const set of [colour, bw, open]) set.delete(page);
      if (mode !== "skip") ({ colour, bw, open })[mode].add(page);
    };
    if (change.mode) {
      // Only the pages that still wait for an answer, or else every chosen page.
      const pages = open.size ? [...open] : [...colour, ...bw];
      if (change.mode === "skip" && (pages.length === colour.size + bw.size + open.size)) return this.again(`Which pages should I leave out? ${typeHelp}.`, false);
      for (const page of pages) put(page, change.mode);
    }
    if (change.rest) {
      const known = new Set([...colour, ...bw]);
      for (const page of allPages(this.file)) if (!known.has(page)) put(page, change.rest);
      s.named = true;
    }
    const p = change.pages;
    const everyPage = p && s.open.length && s.colour.length + s.bw.length ? [p.colour, p.bw].findIndex((pages) => pages.length === this.file.page_count) : -1;
    if (everyPage >= 0) { // "all black" as the answer to "What about pages 2-10?"
      for (const page of s.open) put(page, everyPage ? "bw" : "colour");
    } else if (p) {
      const named = [...p.colour, ...p.bw, ...p.plain];
      // "Print all pages" and "front page colour" in two messages mean the same as in one.
      const wasPlain = s.named && !p.only && !s.colour.length && !s.bw.length ? s.open : p.plain;
      if (named.length && (p.only || !s.named)) { colour = new Set(); bw = new Set(); open = new Set(); }
      const before = new Set([...colour, ...bw]);
      for (const page of p.plain) if (!before.has(page)) put(page, p.colour.length ? "bw" : "open"); // "print 1-10, colour 3"
      for (const page of p.bw) put(page, "bw");
      for (const page of p.colour) put(page, "colour");
      for (const page of p.skip) put(page, "skip");
      if (colour.size && [...colour, ...bw].every((page) => wasPlain.includes(page))) for (const page of [...open]) put(page, "bw");
      // "Front page colour" and nothing else: ask about the other pages.
      if (p.alone && !s.named && p.colour.length + p.bw.length) for (const page of allPages(this.file)) if (!colour.has(page) && !bw.has(page) && !p.skip.includes(page)) put(page, "open");
      s.named = true;
    }
    if (!colour.size && !bw.size && !open.size) return this.again("Then nothing is left to print. Which pages do you want?", false);
    [s.colour, s.bw, s.open] = [sorted(colour), sorted(bw), sorted(open)];
    return this.askNext(p?.twice.length ? `You listed ${namePages(p.twice)} twice, so ${p.twice.length === 1 ? "it is" : "they are"} in colour.` : "");
  }

  /** The chosen pages that seem to have colour. Empty if there are none or it is not known. */
  private found(): number[] {
    if (!this.file.colour_found) return [];
    const found = new Set(parsePages(this.file.colour_found, this.file.page_count));
    return this.state.open.filter((page) => found.has(page));
  }

  private useFound(change?: Change): Reply {
    const colour = this.found();
    return this.apply({
      ...change, kind: "change", mode: undefined!, onlyColour: false,
      pages: { colour, bw: this.state.open.filter((page) => !colour.includes(page)), skip: [], plain: [], twice: [], only: false, alone: false },
    });
  }

  private price(colour: number[], pages: number[]): number {
    return this.shop.quote({ fileId: this.file.id, pages: formatPages(pages), colourPages: formatPages(colour), copies: this.state.copies }).total;
  }

  /** Asks whatever is still missing. */
  askNext(note = ""): Reply {
    const s = this.state;
    if (s.open.length && (s.colour.length || s.bw.length)) {
      s.stage = "choose";
      const chosen = [note, s.colour.length && `Colour: ${namePages(s.colour)}`, s.bw.length && `Black and white: ${namePages(s.bw)}`].filter(Boolean);
      return this.say(`${chosen.join("\n")}\nWhat about ${namePages(s.open)}?`, [["answerColour", "Colour"], ["answerBw", "Black and white"], ["answerSkip", "Not printed"]]);
    }
    if (s.open.length) {
      s.stage = "choose";
      return this.askColour(note);
    }
    s.stage = "confirm";
    return this.askConfirm(note);
  }

  private askColour(note: string): Reply {
    const s = this.state;
    const count = this.file.page_count;
    const found = this.found();
    const lines = [note, `${this.file.name.slice(-60)} has ${count} page${count === 1 ? "" : "s"}.`];
    if (s.named || s.copies > 1 || s.twoSided) {
      lines.push(`You chose ${namePages(s.open)}, ${copiesText(s.copies)}${s.twoSided ? ", both sides" : ""}.`);
    }
    if (this.file.colour_found !== null) {
      lines.push(!found.length ? "I found no colour in it." : found.length === s.open.length ? `${found.length === 1 ? "The page has" : "All of these pages have"} colour.`
        : `${upper(namePages(found))} ${found.length === 1 ? "has" : "have"} colour.`);
    }
    lines.push(`All black and white: ${rupees(this.price([], s.open))}`, `All colour: ${rupees(this.price(s.open, s.open))}`, "Or choose Customize.");
    return this.say(lines.join("\n"), [["allBw", "All black and white"], ["allColour", "All colour"], ["customize", "Customize"]]);
  }

  private askCustom(): Reply {
    const s = this.state;
    const found = this.found();
    if (!found.length || found.length === s.open.length) { // then "colour pages only" is the same as a button before
      s.stage = "type";
      return this.say(`${typeHelp}.`, []);
    }
    return this.say(`Colour pages only: ${namePages(found)} in colour and the rest black and white, ${rupees(this.price(found, s.open))}.\nOr type your own choice.`,
      [["found", "Colour pages only"], ["type", "Type my choice"]]);
  }

  private askConfirm(note: string): Reply {
    const s = this.state;
    const pages = sorted([...s.colour, ...s.bw]);
    const lines = [note];
    if (s.twoSided && pages.length > 1 && !this.shop.canPrintTwoSided(s.colour.length > 0)) {
      s.twoSided = false;
      lines.push("Sorry, this shop cannot print these pages on both sides, so they are on one side.");
    }
    s.total = this.price(s.colour, pages);
    const left = allPages(this.file).filter((page) => !pages.includes(page));
    if (s.colour.length) lines.push(`Colour: ${namePages(s.colour)}`);
    if (s.bw.length) lines.push(`Black and white: ${namePages(s.bw)}`);
    if (left.length) lines.push(`Not printed: ${namePages(left)}`);
    lines.push(`${copiesText(s.copies)}, ${s.twoSided ? "both sides" : "one side"}`, `Total: ${rupees(s.total)}`, "Is this right?");
    return this.say(lines.join("\n"), [["yes", "Yes, correct"], ["change", "Change"], ["cancel", "Cancel"]]);
  }

  // ---- The order ----

  private makeOrder(): Reply {
    const s = this.state;
    const pages = sorted([...s.colour, ...s.bw]);
    if (this.price(s.colour, pages) !== s.total) return this.askConfirm("The shop changed its prices.");
    const order = this.shop.createOrder({
      fileId: this.file.id, customer: this.row.customer, phone: this.row.phone, trusted: !!this.row.trusted,
      pages: formatPages(pages), colourPages: formatPages(s.colour), copies: s.copies, twoSided: s.twoSided && pages.length > 1,
    }, Date.now(), true);
    s.orderId = order.id;
    s.stage = "pay";
    return this.askPayment(order, `Thank you. This is order #${order.id}.`);
  }

  private askPayment(order: OrderRow, note: string): Reply {
    return this.say(`${note}\nHow will you pay ${rupees(order.total)}?`, [["upi", "UPI QR"], ["counter", "Pay at counter"]]);
  }

  private typedPayment(plain: string): Reply {
    if (readMessage(plain, this.file.page_count).kind === "cancel") return this.act("cancel");
    const words = plain.split(/[^\p{L}]+/u);
    const upi = words.some((w) => ["upi", "qr", "online", "gpay", "phonepe", "paytm", "bhim"].includes(w));
    const counter = words.some((w) => ["counter", "cash", "nakad"].includes(w));
    // Words such as "already" or "not" mean that this is not a simple choice.
    const other = words.some((w) => ["paid", "done", "not", "no", "nahi", "dont", "free"].includes(w));
    return upi !== counter && !other ? this.act(upi ? "upi" : "counter") : this.again("");
  }

  private pay(how: "upi" | "counter"): Reply {
    const s = this.state;
    const order = this.shop.choosePayment(s.orderId!, how);
    s.stage = "done";
    if (order.state !== "waiting") {
      return this.say(order.state === "printing" && !order.paid_at ? `We are printing order #${order.id} now. Pay ${rupees(order.total)} when you collect it.` : this.progress(order), []);
    }
    if (how === "counter") return this.say(`Please pay ${rupees(order.total)} at the counter and say order #${order.id}. We print it after that.`, []);
    if (!this.shop.settings().qr_type) return this.say(`Please ask for the UPI QR at the counter and pay ${rupees(order.total)} for order #${order.id}. We print it after that.`, []);
    return this.say(`Pay ${rupees(order.total)} with this QR for order #${order.id}. The shop checks the payment, then prints.`, [], true);
  }

  private cancel(): Reply {
    const s = this.state;
    if (s.orderId !== null) {
      const order = this.shop.order(s.orderId);
      if (order.state !== "waiting") return this.again("");
      this.shop.cancel(order.id);
    }
    s.stage = "closed";
    return this.say("Cancelled. Nothing will be printed. Send the file again to start over.", []);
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

  /** Repeats the current question, without changing anything the student chose. */
  again(note: string, repeat = true): Reply {
    const s = this.state;
    const order = s.orderId === null ? null : this.shop.order(s.orderId);
    if (order && (s.stage === "done" || order.state === "cancelled")) return this.say(`${note}\n${this.progress(order)}`, []);
    if (order) return this.askPayment(order, `${note}\nThis is order #${order.id}.`);
    if (s.stage === "closed") return this.say(`${note}\nThis chat was cancelled. Send the file again to start over.`, []);
    if (!repeat) return this.say(note, s.buttons.map((b) => [b.action, b.title])); // the question says what is needed
    if (s.pending) return this.settle({});
    switch (s.stage) {
      case "customize": return this.askCustom();
      case "type": return this.say(`${note}\n${typeHelp}.`, []);
      default: return this.askNext(note); // also shows the choice again after "Change"
    }
  }

  private say(text: string, buttons: [Action, string][], showQr = false): Reply {
    const s = this.state;
    s.step++;
    s.buttons = buttons.map(([action, title]) => ({ action, title }));
    this.shop.saveChat({ ...this.row, state: JSON.stringify(s) });
    return { text: text.trim(), buttons: s.buttons.map((b) => ({ id: `${s.step}:${b.action}`, title: b.title })), showQr, choice: s.stage === "closed" ? null : this.choice() };
  }

  private choice(): Choice {
    const s = this.state;
    const pages = sorted([...s.colour, ...s.bw]);
    // An order keeps the price it was made with.
    const q = s.orderId !== null ? this.shop.order(s.orderId)
      : pages.length && !s.open.length ? this.shop.quote({ fileId: this.file.id, pages: formatPages(pages), colourPages: formatPages(s.colour), copies: s.copies }) : null;
    const price = q && ("bw_count" in q
      ? { bwCount: q.bw_count, colourCount: q.colour_count, bw: q.bw_count * q.bw_price, colour: q.colour_count * q.colour_price, total: q.total }
      : { bwCount: q.bwCount, colourCount: q.colourCount, bw: q.bwCount * q.bwPrice, colour: q.colourCount * q.colourPrice, total: q.total });
    const list = (some: number[]) => (some.length ? formatPages(some) : "");
    return {
      file: this.file.name, pageCount: this.file.page_count, colour: list(s.colour), bw: list(s.bw), open: list(s.open),
      copies: s.copies, twoSided: s.twoSided, price,
    };
  }
}

const upper = (text: string) => text[0]!.toUpperCase() + text.slice(1);
