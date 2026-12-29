// The steps of a chat with a student: pages and colour, copies, paper, sides, confirm, pay.
// The student taps. Typed text counts only in Customize, where the student writes
// how to print the pages. It knows nothing about the dashboard, so WhatsApp can use it later. WhatsApp allows 1024
// characters, and then 3 buttons (20 characters each) or one list: a menu button
// (20) that opens at most 10 rows (title 24, description 72). One tap, one choice.
// https://developers.facebook.com/docs/whatsapp/cloud-api/messages/interactive-list-messages/
import { randomUUID } from "node:crypto";
import { UserError } from "../errors.ts";
import { formatPages, parsePages } from "../pages.ts";
import { nameAndSize, normalName, type PaperRow } from "../papers.ts";
import type { ChatRow, FileRow, OrderRow, Shop, ShopRow, WaitingChat } from "../shop.ts";
import { findQuestions } from "./questions.ts";
import { namePages, readMessage, type Known, type Mode, type Reading } from "./read.ts";

export type Button = { id: string; title: string };
export type Row = Button & { description: string };
/** What the shop understood so far, for a screen that can show it. The counts and prices are for all copies. */
export type Choice = {
  file: string; fileId: string; pageCount: number; colour: string; bw: string;
  /** Pages that still need colour or black and white. */
  open: string;
  copies: number; twoSided: boolean;
  /** Empty for normal A4. */
  paper: string;
  /** Null until every page is decided. */
  price: { bwCount: number; colourCount: number; bw: number; colour: number; total: number } | null;
};
/** Either buttons or a list, never both. */
export type Reply = {
  text: string; buttons: Button[]; list: { button: string; rows: Row[] } | null; showQr: boolean;
  /** Not there if this message does not change it. */
  choice?: Choice | null;
  /** The student can type now. */
  typing: boolean;
};

type Stage = "colour" | "customize" | "question" | "copies" | "moreCopies" | "paper" | "sides" | "confirm" | "change" | "pay" | "done" | "closed";
type State = {
  /** Goes up with every reply, so old buttons can be recognised. */
  step: number;
  stage: Stage;
  /** What can be tapped now. */
  options: string[];
  pages: number[];
  /** Null until the student chooses. The other pages are black and white. */
  colour: number[] | null;
  /** A question about what the student typed. The answer is used to read the text again. */
  pending: { text: string; known: Known; missing: keyof Known | null; question: string; buttons: [string, string][] } | null;
  copies: number;
  twoSided: boolean;
  /** As it was when the student chose it. Null is normal A4. */
  paper: PaperRow | null;
  /** "lost": the shop changed or removed the chosen paper, so it is asked again. */
  paperAsked: boolean | "lost";
  /** The student typed it, so it is not asked. */
  copiesSet: boolean;
  sidesSet: boolean;
  /** The student has seen the summary, so a change goes straight back to it. */
  summed: boolean;
  orderId: number | null;
  total: number | null; // the price the student saw
};
/** What earlier versions saved. */
type TapState = Omit<State, "stage" | "pending" | "copiesSet" | "sidesSet" | "paper" | "paperAsked"> & { stage: string };
type OldState = { step: number; stage: string; colour: number[]; bw: number[]; open: number[]; copies: number; twoSided: boolean; orderId: number | null };

type Change = Extract<Reading, { kind: "change" }>;

const maxText = 1024; // of one message on WhatsApp
const nothingChanged = "Nothing has changed.";
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0 })}`;
const sorted = (pages: Iterable<number>) => [...new Set(pages)].sort((a, b) => a - b);
const copiesText = (n: number) => `${n} ${n === 1 ? "copy" : "copies"}`;
const upper = (text: string) => text[0]!.toUpperCase() + text.slice(1);
const allPages = (file: FileRow) => Array.from({ length: file.page_count }, (_, i) => i + 1);

/** A new chat. The file may come with it or later. */
export function startChat(shop: Shop, input: Record<string, unknown>): { id: string; replies: Reply[]; ids: number[] } {
  const { customer, phone } = shop.contact(input);
  // Trusted is set by the shop. Nothing in a message can change it.
  const chat: WaitingChat = { id: randomUUID(), customer, phone, trusted: input.trusted === true ? 1 : 0 };
  const text = messageText(input.text);
  if (input.fileId !== undefined) {
    const reply = addFile(shop, chat, input.fileId);
    return { id: chat.id, ...record(shop, chat.id, { text, file: shop.file(input.fileId as string).name }, reply) };
  }
  shop.saveWaitingChat(chat);
  return { id: chat.id, ...(text.trim() ? record(shop, chat.id, { text }, askFile(shop, text)) : { replies: [], ids: [] }) };
}

const plain = (text: string): Reply => ({ text, buttons: [], list: null, showQr: false, typing: false });

function askFile(shop: Shop, text: string): Reply {
  const answer = answerQuestions(shop, text, "You have no order yet.") ?? (isAboutPrinting(text, 1) ? "" : offTopic(shop));
  const ask = "Please send the file you want to print. If you have sent it, wait a moment while I read it. Then you can tap what you want.";
  return { ...plain([answer, ask].filter(Boolean).join("\n")), choice: null };
}

/** Keeps the messages, so the chat can be opened again. A reply that is too long for WhatsApp becomes two. */
function record(shop: Shop, chatId: string, student: { text: string; file?: string; tapped?: true }, reply: Reply): { replies: Reply[]; ids: number[] } {
  const lines = reply.text.split("\n"), first: string[] = [];
  while (lines.join("\n").length > maxText) first.push(lines.shift()!);
  const replies = [...(first.length ? [plain(first.join("\n"))] : []), { ...reply, text: lines.join("\n") }];
  const ids = [shop.saveMessage(chatId, "student", { ...student, text: student.text.slice(0, 4096) }), ...replies.map((one) => shop.saveMessage(chatId, "shop", one))];
  return { replies, ids };
}

// ---- Questions, and messages that are not about printing ----

type Details = Pick<ShopRow, "bw_price" | "colour_price" | "phone" | "hours" | "address">;
const askShop = ({ phone }: Details) => (phone ? `please call the shop: ${phone}.` : "please ask at the counter.");
const offTopic = (shop: Shop) => `I can only take print orders here. For anything else, ${askShop(shop.settings())}`;

/** Null if the text has no question that we know. Status is what to say about this student's own order. */
function answerQuestions(shop: Shop, text: string, status: string): string | null {
  return answersFor(shop.settings(), text, status, shop.availablePapers());
}
const askOther = "For any other paper, ask at the counter.";
function paperPrices(s: Details, papers: PaperRow[]): string {
  if (!papers.length) return `I have normal A4 paper only. ${askOther}`;
  const line = (name: string, p: Pick<ShopRow, "bw_price" | "colour_price">) => `${name}: ${rupees(p.bw_price)} black and white, ${rupees(p.colour_price)} colour`;
  return ["Our papers, with the price per page:", line(normalName, s), ...papers.map((p) => line(nameAndSize(p.name, p.size), p)), askOther].join("\n");
}
function answersFor(s: Details, text: string, status: string, papers: PaperRow[] = []): string | null {
  const topics = findQuestions(text);
  if (!topics.length) return null;
  const detail = (name: string, value: string) => (value ? `${upper(name)}: ${value}` : `I do not have the ${name}, so ${askShop(s)}`);
  // The list of papers has all the prices.
  return topics.filter((topic) => topic !== "prices" || !papers.length || !topics.includes("papers")).map((topic) => ({
    status, prices: `Black and white: ${rupees(s.bw_price)} per page. Colour: ${rupees(s.colour_price)} per page.`,
    hours: detail("opening hours", s.hours), address: detail("shop's address", s.address),
    papers: paperPrices(s, papers),
  })[topic]).filter(Boolean).join("\n");
}

/** What students would read with these settings, for the settings page. */
export const previewAnswers = (details: Details) => ["rate kya hai", "when do you close?"].map((question) => ({ question, answer: answersFor(details, question, "") }));

/** True for "yes", "all colour" or "page 99": the student should tap. */
function isAboutPrinting(text: string, pageCount: number): boolean {
  const reading = readMessage(text, pageCount);
  return reading.kind !== "ask" || !reading.unknown;
}

// ---- Messages that the shop starts ----

const readyText = (shop: Shop, order: OrderRow) =>
  `Your order #${order.id} is ready. Please collect it from ${shop.settings().name}.${order.paid_at ? "" : ` Pay ${rupees(order.total)} when you collect it.`}`;

/** The only way to a student who has not just written. For now it only saves to the test chat. WhatsApp can go here later. */
function tellStudent(shop: Shop, chatId: string, text: string) {
  shop.saveMessage(chatId, "shop", plain(text));
}

/** The shopkeeper has checked the prints. */
export function orderReady(shop: Shop, orderId: number) {
  shop.markReady(orderId, (order, chatId) => tellStudent(shop, chatId, readyText(shop, order)));
}

/** A saved chat, for a screen that shows it. */
export function openChat(shop: Shop, id: string, after: number) {
  const waiting = shop.waitingChat(id), { customer, phone, trusted } = waiting ?? shop.chat(id);
  return { customer, phone, trusted: !!trusted, hasFile: !waiting, messages: shop.messages(id, after) };
}

/** Text sent before the file or with it is not read: the student taps instead. */
function addFile(shop: Shop, waiting: WaitingChat, fileId: unknown): Reply {
  const file = shop.file(typeof fileId === "string" ? fileId : "");
  const reply = new Chat(shop, { ...waiting, file_id: file.id, state: "" }, file, firstState(file)).ask();
  shop.deleteWaitingChat(waiting.id);
  return reply;
}

const firstState = (file: FileRow): State => ({
  step: 0, stage: "colour", options: [], pages: allPages(file), colour: null, pending: null, copies: 1, twoSided: false, paper: null, paperAsked: false, copiesSet: false, sidesSet: false,
  summed: false, orderId: null, total: null,
});

function readState(json: string, file: FileRow): State {
  const saved = JSON.parse(json) as State | TapState | OldState;
  if ("copiesSet" in saved) return { ...firstState(file), ...saved }; // an earlier version had no papers
  if ("pages" in saved) { // from the version where pages were tapped in Customize
    const gone = /^(customize|pickColour|leaveOut)$/.test(saved.stage);
    return { ...firstState(file), ...saved, stage: gone ? "customize" : saved.stage as Stage, options: gone ? [] : saved.options };
  }
  // From an even earlier version: its buttons do not work any more, so the next reply shows the current step.
  const pages = sorted([...saved.colour, ...saved.bw]);
  const decided = pages.length > 0 && !saved.open.length;
  const stage = saved.stage === "closed" || saved.stage === "pay" || saved.stage === "done" ? saved.stage : decided ? "confirm" : "colour";
  return {
    ...firstState(file), step: saved.step, stage, copies: saved.copies, twoSided: saved.twoSided, orderId: saved.orderId,
    ...(decided && { pages, colour: saved.colour }),
  };
}

/** The student typed something, tapped something or sent a file. */
export function answer(shop: Shop, id: string, input: Record<string, unknown>): { replies: Reply[]; ids: number[] } {
  const text = messageText(input.text);
  const waiting = shop.waitingChat(id);
  if (waiting) {
    const reply = input.fileId !== undefined ? addFile(shop, waiting, input.fileId) : askFile(shop, text);
    return record(shop, id, { text, ...(input.fileId !== undefined && { file: shop.file(input.fileId as string).name }) }, reply);
  }
  const row = shop.chat(id);
  const file = shop.file(row.file_id);
  const chat = new Chat(shop, row, file, readState(row.state, file));
  if (input.fileId !== undefined) return record(shop, id, { text, file: "Another file" }, chat.ask("I already have a file in this chat. Please start a new chat for another file."));
  const offered = shop.messages(id).flatMap(({ sender, body }) => (sender === "shop" ? [...(body as Reply).buttons, ...((body as Reply).list?.rows ?? [])] : []));
  if (typeof input.button === "string") {
    const title = offered.find((button) => button.id === input.button)?.title ?? "An old button";
    return record(shop, id, { text: title, tapped: true }, chat.tapped(input.button));
  }
  const isTitle = offered.some((button) => button.title.toLowerCase() === text.trim().toLowerCase());
  return record(shop, id, { text }, chat.typed(text, isTitle));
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
  /** To see if a message changed anything. */
  private readonly before: string;
  constructor(shop: Shop, row: ChatRow, file: FileRow, state: State) {
    this.shop = shop;
    this.row = row;
    this.file = file;
    this.state = state;
    this.before = JSON.stringify(state);
  }

  // ---- What the student did ----

  tapped(id: string): Reply {
    const lost = this.checkPaper();
    if (lost) return lost;
    const [step, action = ""] = id.split(":");
    // An old button, or a second tap: change nothing and show where we are.
    if (Number(step) !== this.state.step || !this.state.options.includes(action)) return this.ask("That button is from an earlier message.");
    return this.act(action);
  }

  /** Counts only in Customize. It never confirms, pays or cancels. */
  typed(text: string, isTitle: boolean): Reply {
    const s = this.state, lost = this.checkPaper();
    if (lost) return lost;
    if (s.stage === "customize") return this.read(text, {});
    const answers = answerQuestions(this.shop, text, this.orderStatus());
    if (answers !== null) return this.ask(answers);
    const about = isTitle || isAboutPrinting(text, this.file.page_count) || /\b(cash|upi|qr|gpay|phonepe|paytm|pay|paid)\b/i.test(text);
    if (!about) return this.ask(offTopic(this.shop));
    return this.ask(s.stage === "done" || s.stage === "closed" ? "" : "Please tap one of the options below.");
  }

  /** Only this chat's own order. Empty if the next lines say it anyway. */
  private orderStatus(): string {
    const s = this.state;
    if (s.orderId === null) return s.stage === "closed" ? "" : "You have no order yet. It starts when you finish these steps.";
    const order = this.shop.order(s.orderId);
    return s.stage === "pay" && order.state === "waiting" ? this.progress(order) : "";
  }

  /** If the shop changed or removed the chosen paper, asks again. Never takes another paper without a word. */
  private checkPaper(): Reply | null {
    const s = this.state;
    if (!s.paper || s.orderId !== null || s.stage === "closed") return null;
    const { id, name } = s.paper;
    if (JSON.stringify(this.shop.availablePapers().find((paper) => paper.id === id)) === JSON.stringify(s.paper)) return null;
    [s.paper, s.paperAsked] = [null, "lost"];
    const note = `The shop has changed or removed ${name}, so please choose the paper again.`;
    return s.colour ? this.go("paper", note) : this.go("colour", `The shop has changed or removed ${name}. I will ask you for the paper again.`);
  }

  private act(action: string): Reply {
    const s = this.state;
    const [name, value] = action.split("-");
    switch (name) {
      case "allBw": return this.setColour([]);
      case "allColour": return this.setColour(s.pages);
      case "front": return this.setColour([1], "", true);
      case "found": return this.setColour(this.found(), "", true);
      case "customize": return this.go("customize");
      case "answer": return this.read(s.pending!.text, { ...s.pending!.known, [s.pending!.missing!]: value });
      case "back": return this.go(s.stage === "customize" ? "colour" : s.stage === "change" ? "confirm" : "customize");
      case "more": return this.go("moreCopies");
      case "copies":
        s.copies = Number(value);
        s.copiesSet = true;
        return this.next();
      case "paper": {
        const paper = value === "normal" ? null : this.shop.availablePapers().find((one) => String(one.id) === value);
        if (paper === undefined) return this.go("paper", "The shop does not have that paper now.");
        [s.paper, s.paperAsked] = [paper, true];
        return this.next();
      }
      case "oneSide": case "bothSides":
        s.twoSided = name === "bothSides";
        return this.go("confirm");
      case "yes": return this.makeOrder();
      case "change": return this.go("change");
      case "changePages": return this.go("colour");
      case "changeCopies": return this.go("copies");
      case "changePaper": return this.go("paper");
      case "changeSides": return this.go("sides");
      case "cancel": return this.cancel();
      case "upi": case "counter": return this.pay(name);
      default: throw new Error(`Unknown action ${action}`);
    }
  }

  private go(stage: Stage, note = ""): Reply {
    this.state.stage = stage;
    if (stage !== "question") this.state.pending = null;
    return this.ask(note);
  }

  // ---- Pages and colour ----

  private setColour(colour: number[], note = "", repeat = false): Reply {
    this.state.colour = colour;
    return this.next(note, repeat);
  }

  /** Asks for copies, paper and sides if they are not known yet, then shows the total. Can first repeat what the student chose. */
  private next(note = "", repeat = false): Reply {
    const s = this.state;
    const stage = !s.summed && !s.copiesSet ? "copies" : this.mustAskPaper() ? "paper" : !s.summed && !s.sidesSet && this.canChooseSides() ? "sides" : "confirm";
    const chosen = repeat && stage !== "confirm" ? [...this.describe(), s.copiesSet && copiesText(s.copies)] : [];
    return this.go(stage, [note, ...chosen].filter(Boolean).join("\n"));
  }

  /** Only a shop with several papers asks. */
  private mustAskPaper(): boolean {
    const { paperAsked, summed } = this.state;
    return paperAsked === "lost" || (!paperAsked && !summed && this.shop.availablePapers().length > 0);
  }

  /** Other pages can change what should be colour, so that is asked again. */
  private setPages(pages: number[], note: string): Reply {
    this.state.pages = pages;
    this.state.colour = null;
    return this.go("colour", note);
  }

  /** Reads what the student typed in Customize. Known holds the answers to our questions about it. */
  private read(text: string, known: Known): Reply {
    const s = this.state;
    const unclear = (why: string) => {
      const answers = answerQuestions(this.shop, text, this.orderStatus()); // only for text that is no page choice
      return this.go("customize", answers === null ? `${why} ${nothingChanged}` : /\d/.test(text) ? `${answers}\nI did not use the rest of your message. ${nothingChanged}` : answers);
    };
    if (/^\s*(go )?back\W*$/i.test(text)) return unclear("To go back, tap the button.");
    const reading = readMessage(text, this.file.page_count, known, this.leftOut());
    if (reading.kind === "ask") {
      const { question, missing, count } = reading;
      if (!missing) return unclear(question);
      return missing === "count" ? this.question(text, known, missing, question, [["answer-page", `Page ${count}`], ["answer-pages", `Pages 1 to ${count}`], ["back", "Go back"]])
        : this.askMode(text, known, missing, question);
    }
    if (reading.kind !== "change") return unclear("I did not understand which pages you want.");
    const p = reading.pages;
    if (reading.rest) return unclear("I do not know which pages are the rest.");
    if (!p) {
      if (reading.mode === "skip") return unclear("I do not know which pages to leave out.");
      this.take(reading);
      if (!reading.mode) return this.go("customize", `I noted ${copiesText(s.copies)}, ${s.twoSided ? "both sides" : "one side"}. Now the pages.`);
      const found = this.found();
      if (reading.onlyColour && found.length && found.length < s.pages.length) {
        return this.question(text, known, null, `Do you mean everything in colour, or only ${namePages(found)}?`, [["allColour", "All colour"], ["found", "Colour pages only"], ["back", "Go back"]]);
      }
      return this.setColour(reading.mode === "colour" ? s.pages : [], "", true);
    }
    const note = p.twice.length ? `You named ${namePages(p.twice)} twice, so I put ${p.twice.length === 1 ? "it" : "them"} in colour.` : "";
    const put: Record<Mode, number[]> = { colour: p.colour, bw: p.bw, skip: p.skip };
    if (!put.colour.length && !put.bw.length) { // only which pages: "leave out 5" or "print 1-4"
      const pages = p.plain.length ? p.plain : s.pages.filter((page) => !p.skip.includes(page));
      if (!pages.length) return unclear("At least one page must stay.");
      this.take(reading);
      return this.setPages(pages, note);
    }
    // "Print 1-10, colour 3": the others of these pages are black and white. "1-3 colour": ask about the others.
    const missing = p.plain.length ? "plain" : "others";
    const rest = p.plain.length ? p.plain : s.pages.filter((page) => !Object.values(put).some((pages) => pages.includes(page)));
    if (rest.length) {
      const mode = known[missing] ?? (p.plain.length && put.colour.length ? "bw" : null);
      if (!mode) return this.askMode(text, known, missing, [note, `What about ${namePages(rest)}?`].filter(Boolean).join("\n"));
      put[mode] = [...put[mode], ...rest];
    }
    this.take(reading);
    s.pages = sorted([...put.colour, ...put.bw]);
    return this.setColour(sorted(put.colour), note, true);
  }

  private take({ copies, twoSided }: Change) {
    const s = this.state;
    if (copies !== undefined) [s.copies, s.copiesSet] = [copies, true];
    if (twoSided !== undefined) [s.twoSided, s.sidesSet] = [twoSided, true];
  }

  private askMode(text: string, known: Known, missing: "plain" | "others", question: string): Reply {
    return this.question(text, known, missing, question, [["answer-bw", "Black and white"], ["answer-colour", "Colour"], ["answer-skip", "Don't print"]]);
  }

  private question(text: string, known: Known, missing: keyof Known | null, question: string, buttons: [string, string][]): Reply {
    this.state.pending = { text, known, missing, question, buttons };
    return this.go("question");
  }

  private leftOut(): number[] {
    return allPages(this.file).filter((page) => !this.state.pages.includes(page));
  }

  /** The pages to print that seem to have colour. Empty if there are none or it is not known. */
  private found(): number[] {
    if (!this.file.colour_found) return [];
    const found = new Set(parsePages(this.file.colour_found, this.file.page_count));
    return this.state.pages.filter((page) => found.has(page));
  }

  private price(colour: number[], copies = this.state.copies, paper = this.state.paper): number {
    return this.shop.quote({ fileId: this.file.id, pages: formatPages(this.state.pages), colourPages: formatPages(colour), copies, paperId: paper?.id }).total;
  }

  private canChooseSides(): boolean {
    const s = this.state;
    return s.pages.length > 1 && this.shop.canPrintTwoSided(s.colour!.length > 0, s.paper);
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
      case "question": return this.say([note, s.pending!.question], s.pending!.buttons);
      case "copies": return this.say([note, `How many copies? One copy is ${rupees(this.price(s.colour!, 1))}.`], [["copies-1", "1 copy"], ["copies-2", "2 copies"], ["more", "More"]]);
      case "moreCopies": return this.sayList([note, "How many copies? For any other number, ask at the counter."], "Choose copies",
        [3, 4, 5, 6, 7, 8, 9, 10, 20, 50].map((n) => [`copies-${n}`, copiesText(n), rupees(this.price(s.colour!, n))]));
      case "paper": return this.askPaper(note);
      case "sides": return this.say([note, "Print on one side of the paper, or on both sides? The price is the same."], [["oneSide", "One side"], ["bothSides", "Both sides"]]);
      case "confirm": return this.askConfirm(note);
      case "change": return this.askChange(note);
      case "pay": return this.askPayment(note);
      default: return this.say([note, "This chat was cancelled. Send the file again to start over."]);
    }
  }

  private askPaper(note: string): Reply {
    const price = (paper: PaperRow | null) => `${rupees(this.price(this.state.colour!, this.state.copies, paper))} for this order`;
    return this.sayList([note, `Which paper? ${askOther}`], "Choose paper", [
      ["paper-normal", normalName, price(null)],
      ...this.shop.availablePapers().map((paper): [string, string, string] => [`paper-${paper.id}`, paper.name, `${paper.size}, ${price(paper)}`]),
    ]);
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
    if (s.copies > 1 || s.twoSided) lines.push(`These prices are for ${copiesText(s.copies)}${s.twoSided ? ", both sides" : ""}.`);
    lines.push(count > 1 ? "To mix them or leave out pages, tap Customize and type it." : "Which one do you want?");
    return this.say(lines, [["allBw", "All black and white"], ["allColour", "All colour"], ...(count > 1 ? [["customize", "Customize"] as const] : [])]);
  }

  /** The student types here. Every example fits this file. */
  private askCustom(note: string): Reply {
    const s = this.state;
    const count = this.file.page_count, found = this.found(), left = this.leftOut();
    const several = s.pages.length > 1;
    const front = several && s.pages[0] === 1;
    const some = found.length > 0 && found.length < s.pages.length && !(front && found.length === 1 && found[0] === 1);
    const examples = several ? [
      `${formatPages(s.pages.slice(0, Math.min(3, s.pages.length - 1))).replaceAll(",", ", ")} colour, rest black`,
      front && "front page colour, rest black, 2 copies",
      `leave out ${s.pages[4] ?? s.pages.at(-1)}`,
    ] : [`page ${s.pages[0]} colour, 2 copies`];
    if (left.length) examples.push(`print 1-${count}`);
    return this.say([
      note, `Your file has ${count} pages.`, left.length > 0 && `Not printed now: ${namePages(left)}`,
      "Type how you want it. For example:", ...examples.map((example) => example && `"${example}"`),
      (front || some) && "Or tap a button. The other pages are then black and white.",
      front && `Front page colour: ${rupees(this.price([1]))}`, some && `Colour pages only (${namePages(found)}): ${rupees(this.price(found))}`,
    ], [...(front ? [["front", "Front page colour"] as const] : []), ...(some ? [["found", "Colour pages only"] as const] : []), ["back", "Go back"]]);
  }

  /** Which pages are colour, black and white, and not printed. */
  private describe(): string[] {
    const { pages, colour } = this.state;
    const bw = pages.filter((page) => !colour!.includes(page)), left = this.leftOut();
    return [
      ...(colour!.length ? [`Colour: ${namePages(colour!)}`] : []), ...(bw.length ? [`Black and white: ${namePages(bw)}`] : []),
      ...(left.length ? [`Not printed: ${namePages(left)}`] : []),
    ];
  }

  private askConfirm(note: string): Reply {
    const s = this.state;
    const lines: (string | false | null)[] = [note];
    if (s.twoSided && !this.canChooseSides()) {
      s.twoSided = false;
      if (s.pages.length > 1) lines.push(`This shop cannot print these pages on both sides${s.paper ? " of this paper" : ""}, so they are on one side.`);
    }
    s.summed = true;
    s.total = this.price(s.colour!);
    lines.push(...this.describe(), s.paper && `Paper: ${nameAndSize(s.paper.name, s.paper.size)}`, `${copiesText(s.copies)}, ${s.twoSided ? "both sides" : "one side"}`, `Total: ${rupees(s.total)}`, "Is this right?");
    return this.say(lines, [["yes", "Yes, correct"], ["change", "Change"], ["cancel", "Cancel"]]);
  }

  private askChange(note: string): Reply {
    const s = this.state;
    return this.sayList([note, "What do you want to change?"], "See options", [
      ["changePages", "Colour and pages", "Choose colour again, or type what you want"], ["changeCopies", "Copies", `Now ${copiesText(s.copies)}`],
      ...(s.paper || this.shop.availablePapers().length ? [["changePaper", "Paper", `Now ${s.paper ? nameAndSize(s.paper.name, s.paper.size) : "normal A4"}`] as [string, string, string]] : []),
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
      pages: formatPages(s.pages), colourPages: formatPages(s.colour!), copies: s.copies, twoSided: s.twoSided && this.canChooseSides(), paperId: s.paper?.id,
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
      printing: `Order #${order.id} is printing. I will tell you here when you can collect it.`,
      hold: `Order #${order.id} is delayed at the printer. The shop is looking at it.`,
      ready: order.ready_at ? readyText(this.shop, order) : `Order #${order.id} is being prepared. I will tell you here when you can collect it.`,
      completed: `Order #${order.id} is finished.`,
      cancelled: `Order #${order.id} was cancelled. Send the file again to start over.`,
    }[order.state] + (order.state === "cancelled" || order.state === "completed" ? "" : " To change it, ask at the counter.");
  }

  // ---- Replies ----

  private say(lines: (string | false | 0 | null)[], buttons: (readonly [string, string])[] = [], list: Reply["list"] = null): Reply {
    const s = this.state;
    s.options = [...buttons.map(([action]) => action), ...(list?.rows ?? []).map((row) => row.id)];
    if (JSON.stringify(s) !== this.before || !s.step) s.step++; // if nothing changed, the buttons shown before still work
    this.shop.saveChat({ ...this.row, state: JSON.stringify(s) });
    const id = (action: string) => `${s.step}:${action}`;
    return {
      text: lines.filter(Boolean).join("\n"), buttons: buttons.map(([action, title]) => ({ id: id(action), title })),
      list: list && { ...list, rows: list.rows.map((row) => ({ ...row, id: id(row.id) })) }, showQr: false, choice: this.choice(),
      typing: s.stage === "customize",
    };
  }

  /** Each row is an action, a title and a description. */
  private sayList(lines: (string | false | 0)[], button: string, rows: [string, string, string][]): Reply {
    return this.say(lines, [], { button, rows: rows.map(([id, title, description]) => ({ id, title, description })) });
  }

  private choice(): Choice | null {
    const s = this.state;
    if (s.stage === "closed") return null;
    const { pages, colour: picked } = s;
    const list = (some: number[]) => (some.length ? formatPages(some) : "");
    const shown = {
      file: this.file.name, fileId: this.file.id, pageCount: this.file.page_count, copies: s.copies, twoSided: s.twoSided, paper: s.paper ? nameAndSize(s.paper.name, s.paper.size) : "",
      colour: list(picked ?? []), bw: picked ? list(pages.filter((page) => !picked.includes(page))) : "", open: picked ? "" : list(pages),
    };
    if (s.orderId !== null) { // an order keeps the price it was made with
      const o = this.shop.order(s.orderId);
      return { ...shown, price: { bwCount: o.bw_count, colourCount: o.colour_count, bw: o.bw_count * o.bw_price, colour: o.colour_count * o.colour_price, total: o.total } };
    }
    if (!picked) return { ...shown, price: null };
    const q = this.shop.quote({ fileId: this.file.id, pages: formatPages(pages), colourPages: list(picked), copies: s.copies, paperId: s.paper?.id });
    return { ...shown, price: { bwCount: q.bwCount, colourCount: q.colourCount, bw: q.bwCount * q.bwPrice, colour: q.colourCount * q.colourPrice, total: q.total } };
  }
}
