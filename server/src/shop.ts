// The rules of the shop: prices, payment and the life of an order.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./db.ts";
import { UserError } from "./errors.ts";
import { formatPages, parsePages } from "./pages.ts";
import { maxPapers, normalName, paperKey, paperSizes, paperWords, type PaperRow } from "./papers.ts";

export type ShopRow = {
  id: number; name: string; bw_price: number; colour_price: number; trusted_limit: number;
  bw_printer: string; bw_two_sided: number; colour_printer: string; colour_two_sided: number; qr_type: string | null;
  phone: string; hours: string; address: string;
};
export type FileRow = { id: string; shop_id: number; name: string; page_count: number; created_at: number; deleted_at: number | null; colour_found: string | null };
export type OrderState = "waiting" | "printing" | "hold" | "ready" | "completed" | "cancelled";
export type OrderRow = {
  id: number; shop_id: number; file_id: string; customer: string; phone: string;
  pages: string; colour_pages: string; copies: number; two_sided: number; trusted: number;
  bw_count: number; colour_count: number; bw_price: number; colour_price: number; total: number;
  state: OrderState; problem: string | null; created_at: number; paid_at: number | null; closed_at: number | null; pay_by: PayBy | null;
  /** When the shop checked the prints. Before that, state 'ready' means only that they were printed. */
  ready_at: number | null;
  /** All empty for normal A4. */
  paper_name: string; paper_size: string; paper_key: string; paper_colour_printer: number;
};
/** What to put in the printer before this order can print. */
export type PaperWait = { paper: string; sheets: number; orders: number; printer: string; printerName: string };
export type PayBy = "upi" | "counter";
type JobRow = { id: number; shop_id: number; order_id: number; state: string };
export type ChatRow = { id: string; file_id: string; customer: string; phone: string; trusted: number; state: string };
export type WaitingChat = Omit<ChatRow, "file_id" | "state">;
export type ChatMessage = { id: number; sender: "student" | "shop"; body: Record<string, unknown>; created_at: number };
type Input = Record<string, unknown>;

/** Finds the chat that made the order o. A file has one order at most. */
const chatOfOrder = "(SELECT c.id FROM chats c WHERE c.file_id = o.file_id AND json_extract(c.state, '$.orderId') = o.id)";

const day = 24 * 60 * 60 * 1000;
const maxCopies = 99;

function phoneNumber(input: Input): string {
  const phone = text(input, "phone", "The phone number", 20);
  if (phone && !/^\+?[\d ]{6,20}$/.test(phone)) throw new UserError("The phone number is not valid");
  return phone;
}

function text(input: Input, name: string, label: string, max: number): string {
  const value = input[name] ?? "";
  if (typeof value !== "string" || value.trim().length > max) throw new UserError(`${label} is too long or not valid`);
  return value.trim();
}

function rupees(input: Input, name: string, label: string): number {
  const value = input[name];
  const paise = typeof value === "number" ? Math.round(value * 100) : NaN;
  if (!(paise >= 0 && paise <= 10_000_000)) throw new UserError(`${label} must be from 0 to 100000 rupees`);
  return paise;
}

export class Shop {
  private readonly db: DatabaseSync;
  readonly id: number;
  /** What the print program says. The paper that is loaded in test mode is only pretended. */
  testMode = true;
  constructor(db: DatabaseSync, id: number) {
    this.db = db;
    this.id = id;
  }

  settings(): ShopRow {
    return this.db.prepare("SELECT * FROM shops WHERE id = ?").get(this.id) as ShopRow;
  }

  /** Checks typed settings, without saving them. */
  readSettings(input: Input) {
    const name = text(input, "name", "The shop name", 80);
    if (!name) throw new UserError("Enter the shop name");
    return {
      name, bw_price: rupees(input, "bwPrice", "The black-and-white price"), colour_price: rupees(input, "colourPrice", "The colour price"),
      trusted_limit: rupees(input, "trustedLimit", "The trusted limit"),
      bw_printer: text(input, "bwPrinter", "The printer name", 260), bw_two_sided: input.bwTwoSided === true ? 1 : 0,
      colour_printer: text(input, "colourPrinter", "The printer name", 260), colour_two_sided: input.colourTwoSided === true ? 1 : 0,
      phone: phoneNumber(input), hours: text(input, "hours", "The opening hours", 80).replace(/\s+/g, " "),
      address: text(input, "address", "The address", 160).replace(/\s+/g, " "),
    };
  }

  saveSettings(input: Input) {
    const s = this.readSettings(input);
    this.db.prepare(`UPDATE shops SET name = ?, bw_price = ?, colour_price = ?, trusted_limit = ?,
      bw_printer = ?, bw_two_sided = ?, colour_printer = ?, colour_two_sided = ?, phone = ?, hours = ?, address = ? WHERE id = ?`).run(
      s.name, s.bw_price, s.colour_price, s.trusted_limit, s.bw_printer, s.bw_two_sided, s.colour_printer, s.colour_two_sided, s.phone, s.hours, s.address, this.id);
  }

  setQrType(type: string) {
    this.db.prepare("UPDATE shops SET qr_type = ? WHERE id = ?").run(type, this.id);
  }

  addFile(id: string, name: string, pageCount: number, now = Date.now(), colourFound: string | null = null) {
    this.db.prepare("INSERT INTO files (id, shop_id, name, page_count, created_at, colour_found) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, this.id, name, pageCount, now, colourFound);
  }

  file(id: string): FileRow {
    const file = this.db.prepare("SELECT * FROM files WHERE id = ? AND shop_id = ?").get(id, this.id) as FileRow | undefined;
    if (!file) throw new UserError("The file was not found", 404);
    if (file.deleted_at) throw new UserError("The file was already deleted", 410);
    return file;
  }

  order(id: number): OrderRow {
    const order = this.db.prepare("SELECT * FROM orders WHERE id = ? AND shop_id = ?").get(id, this.id) as OrderRow | undefined;
    if (!order) throw new UserError("The order was not found", 404);
    return order;
  }

  /** With any colour page, the whole order goes to the colour printer. */
  canPrintTwoSided(withColour: boolean, paper: Pick<PaperRow, "two_sided" | "colour_printer"> | null = null): boolean {
    const shop = this.settings();
    return !!(withColour || paper?.colour_printer ? shop.colour_two_sided : shop.bw_two_sided) && (!paper || !!paper.two_sided);
  }

  /** A customer at the counter does not need a name. */
  contact(input: Input, nameNeeded = true): { customer: string; phone: string } {
    const customer = text(input, "customer", "The name", 80);
    if (!customer && nameNeeded) throw new UserError("Enter the student's name");
    return { customer, phone: phoneNumber(input) };
  }

  // ---- Papers ----

  papers(): PaperRow[] {
    return this.db.prepare("SELECT * FROM papers WHERE shop_id = ? ORDER BY id").all(this.id) as PaperRow[];
  }
  availablePapers(): PaperRow[] {
    return this.papers().filter((paper) => paper.available);
  }

  private paperText(input: Input): { name: string; size: string } {
    const name = text(input, "name", "The paper name", 24).replace(/\s+/g, " "), size = text(input, "size", "The paper size", 10);
    if (!name) throw new UserError("Enter the name of the paper");
    if (name.toLowerCase() === normalName.toLowerCase()) throw new UserError(`${normalName} is always there. Use another name`);
    if (!paperSizes.includes(size)) throw new UserError("Choose the size of the paper");
    return { name, size };
  }

  /** Adds a paper, or changes the one with this id. */
  savePaper(input: Input, id: number | null = null): PaperRow {
    return transaction(this.db, () => {
      const papers = this.papers();
      if (id !== null && !papers.some((paper) => paper.id === id)) throw new UserError("This paper was removed", 404);
      if (id === null && papers.length >= maxPapers) throw new UserError(`You can add up to ${maxPapers} papers. Remove one first`);
      const { name, size } = this.paperText(input);
      if (papers.some((paper) => paper.id !== id && paper.name.toLowerCase() === name.toLowerCase())) throw new UserError(`You already have a paper called ${name}`);
      const values = [name, size, rupees(input, "bwPrice", "The black-and-white price"), rupees(input, "colourPrice", "The colour price"),
        input.twoSided === true ? 1 : 0, input.colourPrinter === true ? 1 : 0, input.available === false ? 0 : 1];
      if (id !== null) {
        this.db.prepare("UPDATE papers SET name = ?, size = ?, bw_price = ?, colour_price = ?, two_sided = ?, colour_printer = ?, available = ? WHERE id = ?").run(...values, id);
      } else {
        id = Number(this.db.prepare(`INSERT INTO papers (name, size, bw_price, colour_price, two_sided, colour_printer, available, shop_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(...values, this.id).lastInsertRowid);
      }
      return this.papers().find((paper) => paper.id === id)!;
    });
  }

  /** Orders keep their copy of it. */
  removePaper(id: number) {
    this.db.prepare("DELETE FROM papers WHERE id = ? AND shop_id = ?").run(id, this.id);
  }

  /** The paper of an order: nothing for normal A4, a paper of the shop, or one that is typed for this order only. */
  private readPaper(input: Input): (Omit<PaperRow, "id" | "shop_id" | "available"> & { key: string }) | null {
    if (input.otherPaper !== undefined && input.otherPaper !== null) {
      if (typeof input.otherPaper !== "object") throw new UserError("The paper is not valid");
      const other = input.otherPaper as Input, price = rupees(other, "price", "The price per page");
      // Paper that a student brings is not the paper of the next student, so it never matches what is loaded.
      return { ...this.paperText(other), bw_price: price, colour_price: price, two_sided: 1, colour_printer: 0, key: `order:${randomUUID()}` };
    }
    if (input.paperId === undefined || input.paperId === null) return null;
    const paper = this.availablePapers().find((one) => one.id === input.paperId);
    if (!paper) throw new UserError("This paper is not available now. Choose another one", 409);
    return { ...paper, key: paperKey(paper) };
  }

  /** The printer that takes the whole order. */
  private printerOf(order: OrderRow): { name: string; words: string } {
    const { bw_printer: bw, colour_printer: colour } = this.settings();
    const inColour = !!order.colour_pages || !!order.paper_colour_printer;
    return { name: inColour ? colour : bw, words: bw === colour ? "printer" : inColour ? "colour printer" : "black-and-white printer" };
  }
  private loadedIn(printer: string): string {
    const row = this.db.prepare("SELECT paper_key FROM loaded_papers WHERE shop_id = ? AND printer = ? AND test_mode = ?").get(this.id, printer, this.testMode ? 1 : 0);
    return (row?.paper_key as string | undefined) ?? "";
  }
  private queued(): OrderRow[] {
    return this.db.prepare(`SELECT o.* FROM print_jobs j JOIN orders o ON o.id = j.order_id
      WHERE j.shop_id = ? AND j.state = 'queued' ORDER BY j.id`).all(this.id) as OrderRow[];
  }

  /** Orders that must wait until somebody changes the paper. One change can be for several orders. */
  paperWaits(): Map<number, PaperWait> {
    const waits = new Map<number, PaperWait>(), groups = new Map<string, PaperWait>();
    for (const order of this.queued()) {
      const printer = this.printerOf(order);
      if (!printer.name || this.loadedIn(printer.name) === order.paper_key) continue;
      const group = JSON.stringify([printer.name, order.paper_key]);
      const wait = groups.get(group) ?? { paper: paperWords(order), sheets: 0, orders: 0, printer: printer.words, printerName: printer.name };
      const pages = (order.bw_count + order.colour_count) / order.copies;
      wait.sheets += Math.ceil(pages / (order.two_sided ? 2 : 1)) * order.copies;
      wait.orders++;
      groups.set(group, wait);
      waits.set(order.id, wait);
    }
    return waits;
  }

  /** The shopkeeper has put the paper of this order in the printer. Everything that waits for it can print. */
  paperIsIn(id: number, printerName: unknown) {
    transaction(this.db, () => {
      const wait = this.paperWaits().get(id), order = this.order(id);
      if (!wait || wait.printerName !== printerName) throw new UserError("This order has already changed. Look at the list again", 409);
      const busy = (this.db.prepare("SELECT o.* FROM print_jobs j JOIN orders o ON o.id = j.order_id WHERE j.shop_id = ? AND j.state = 'sent'").all(this.id) as OrderRow[])
        .find((other) => this.printerOf(other).name === wait.printerName);
      if (busy) throw new UserError(`Order ${busy.id} is printing there now. Change the paper when it has finished`, 409);
      this.db.prepare(`INSERT INTO loaded_papers (shop_id, printer, test_mode, paper_key) VALUES (?, ?, ?, ?)
        ON CONFLICT DO UPDATE SET paper_key = excluded.paper_key`).run(this.id, wait.printerName, this.testMode ? 1 : 0, order.paper_key);
    });
  }

  /** Checks the choices and works out the price, without saving anything. */
  quote(input: Input) {
    const file = this.file(text(input, "fileId", "The file", 64));
    const shop = this.settings(), paper = this.readPaper(input), prices = paper ?? shop;
    const pages = parsePages(text(input, "pages", "The page list", 2000) || `1-${file.page_count}`, file.page_count);
    const colourText = text(input, "colourPages", "The colour page list", 2000);
    const colour = colourText ? parsePages(colourText, file.page_count) : [];
    const outside = colour.filter((page) => !pages.includes(page));
    if (outside.length) throw new UserError(`Colour page ${formatPages(outside)} is not one of the pages to print`);
    const copies = input.copies;
    if (typeof copies !== "number" || !Number.isInteger(copies) || copies < 1 || copies > maxCopies) {
      throw new UserError(`Copies must be from 1 to ${maxCopies}`);
    }
    const twoSided = input.twoSided === true;
    if (twoSided && pages.length > 1 && !this.canPrintTwoSided(colour.length > 0, paper)) {
      throw new UserError(paper && !paper.two_sided ? `${paper.name} is printed on one side only`
        : `The ${colour.length || paper?.colour_printer ? "colour" : "black-and-white"} printer is not set up for two-sided printing`);
    }
    const bwCount = (pages.length - colour.length) * copies;
    const colourCount = colour.length * copies;
    const total = bwCount * prices.bw_price + colourCount * prices.colour_price;
    const trusted = input.trusted === true;
    return {
      file, pages: formatPages(pages), colourPages: formatPages(colour), copies, twoSided, trusted, bwCount, colourCount,
      bwPrice: prices.bw_price, colourPrice: prices.colour_price, total, paper,
      printsNow: trusted && total <= shop.trusted_limit,
    };
  }

  /**
   * With askPayment, nothing prints before choosePayment, also for a trusted student. With input.paid, the customer
   * has just paid input.total at the counter, so the order prints at once.
   */
  createOrder(input: Input, now = Date.now(), askPayment = false): OrderRow {
    return transaction(this.db, () => {
      const q = this.quote(input);
      const { customer, phone } = this.contact(input, askPayment), paid = input.paid === true && !askPayment;
      if (paid && input.total !== q.total) throw new UserError("The price has changed. Check it, then press the button again", 409);
      if (this.db.prepare("SELECT 1 FROM orders WHERE file_id = ?").get(q.file.id)) {
        throw new UserError("This file already has an order. Upload it again for a new one", 409);
      }
      const { lastInsertRowid } = this.db.prepare(`INSERT INTO orders (shop_id, file_id, customer, phone, pages, colour_pages, copies,
        two_sided, trusted, bw_count, colour_count, bw_price, colour_price, total,
        paper_name, paper_size, paper_key, paper_colour_printer, state, created_at, paid_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`).run(
        this.id, q.file.id, customer, phone, q.pages, q.colourPages, q.copies, q.twoSided ? 1 : 0, q.trusted ? 1 : 0,
        q.bwCount, q.colourCount, q.bwPrice, q.colourPrice, q.total,
        q.paper?.name ?? "", q.paper?.size ?? "", q.paper?.key ?? "", q.paper?.colour_printer ?? 0, now, paid ? now : null);
      const id = Number(lastInsertRowid);
      if (paid || (q.printsNow && !askPayment)) this.queuePrint(id, now);
      return this.order(id);
    });
  }

  /** The student says how they will pay. This never marks the order as paid. */
  choosePayment(id: number, payBy: PayBy, now = Date.now()): OrderRow {
    return transaction(this.db, () => {
      const order = this.order(id);
      this.db.prepare("UPDATE orders SET pay_by = ? WHERE id = ?").run(payBy, id);
      const printsNow = order.state === "waiting" && !!order.trusted && payBy === "counter" && order.total <= this.settings().trusted_limit;
      if (printsNow) this.queuePrint(id, now);
      return this.order(id);
    });
  }

  /** Must run inside a transaction. */
  private queuePrint(orderId: number, now: number) {
    this.db.prepare("UPDATE orders SET state = 'printing', problem = NULL, ready_at = NULL WHERE id = ?").run(orderId);
    this.db.prepare("INSERT INTO print_jobs (shop_id, order_id, state, created_at) VALUES (?, ?, 'queued', ?)").run(this.id, orderId, now);
  }

  private expect(order: OrderRow, ...states: OrderState[]) {
    if (!states.includes(order.state)) throw new UserError("This order has already changed. Look at the list again", 409);
  }

  markPaid(id: number, now = Date.now()) {
    transaction(this.db, () => {
      this.expect(this.order(id), "waiting");
      this.db.prepare("UPDATE orders SET paid_at = ? WHERE id = ?").run(now, id);
      this.queuePrint(id, now);
    });
  }

  /** The shop has checked the prints. Works once for each print. tell gets the chat of the order, if there is one. */
  markReady(id: number, tell: (order: OrderRow, chatId: string) => void, now = Date.now()) {
    transaction(this.db, () => {
      const order = this.order(id);
      this.expect(order, "ready");
      if (order.ready_at) throw new UserError("This order has already changed. Look at the list again", 409);
      this.db.prepare("UPDATE orders SET ready_at = ? WHERE id = ?").run(now, id);
      const chat = this.db.prepare(`SELECT ${chatOfOrder} AS id FROM orders o WHERE o.id = ?`).get(id) as { id: string | null };
      if (chat.id) tell(this.order(id), chat.id);
    });
  }

  /** paid must be true when a trusted student pays at collection. */
  handOver(id: number, paid: boolean, now = Date.now()) {
    transaction(this.db, () => {
      const order = this.order(id);
      this.expect(order, "ready");
      if (!order.ready_at) throw new UserError("Check the prints first, then press Ready", 409);
      if (!order.paid_at && !paid) throw new UserError("This order is not paid yet", 409);
      this.db.prepare("UPDATE orders SET state = 'completed', paid_at = COALESCE(paid_at, ?), closed_at = ? WHERE id = ?").run(now, now, id);
    });
  }

  printAgain(id: number, now = Date.now()) {
    transaction(this.db, () => {
      this.expect(this.order(id), "ready", "hold");
      this.queuePrint(id, now);
    });
  }

  cancel(id: number, now = Date.now()) {
    transaction(this.db, () => {
      const order = this.order(id);
      this.expect(order, "waiting", "printing", "hold");
      if (this.db.prepare("SELECT 1 FROM print_jobs WHERE order_id = ? AND state = 'sent'").get(id)) {
        throw new UserError("This order is at the printer now. Wait until it finishes", 409);
      }
      this.db.prepare("UPDATE print_jobs SET state = 'cancelled', finished_at = ? WHERE order_id = ? AND state = 'queued'").run(now, id);
      this.db.prepare("UPDATE orders SET state = 'cancelled', closed_at = ? WHERE id = ?").run(now, id);
    });
  }

  /**
   * Gives the print program its next job. It handles one job at a time, so a
   * job it took earlier and never reported on was interrupted. That job is not
   * sent again by itself: some pages may already be on paper. A job whose paper
   * is not in its printer waits, and the jobs behind it go first.
   */
  claimJob(now = Date.now(), knowsPaper = true) {
    return transaction(this.db, () => {
      for (const lost of this.db.prepare("SELECT * FROM print_jobs WHERE shop_id = ? AND state = 'sent'").all(this.id) as JobRow[]) {
        this.finish(lost, "The print program stopped before it finished. Check the paper tray, then print again", now);
      }
      const waits = this.paperWaits();
      const job = (this.db.prepare("SELECT * FROM print_jobs WHERE shop_id = ? AND state = 'queued' ORDER BY id").all(this.id) as JobRow[]).find((one) => !waits.has(one.order_id));
      if (!job) return null;
      const shop = this.settings();
      if (!shop.bw_printer || !shop.colour_printer) {
        this.finish(job, "No printers are chosen yet. Choose them in Settings, then print again", now);
        return null;
      }
      const order = this.order(job.order_id);
      if (order.paper_key && !knowsPaper) { // it would print on the usual size without a word
        this.finish(job, "The print program is too old for this paper. Run start.ps1 again, then print again", now);
        return null;
      }
      this.db.prepare("UPDATE print_jobs SET state = 'sent' WHERE id = ?").run(job.id);
      const colour = { name: shop.colour_printer, twoSided: !!shop.colour_two_sided };
      return {
        id: job.id, orderId: order.id, pages: order.pages, colourPages: order.colour_pages, copies: order.copies, twoSided: !!order.two_sided,
        paper: order.paper_size, // empty: whatever the printer uses normally
        blackAndWhite: order.paper_colour_printer ? colour : { name: shop.bw_printer, twoSided: !!shop.bw_two_sided }, colour,
      };
    });
  }

  sentJob(id: number): JobRow {
    const job = this.db.prepare("SELECT * FROM print_jobs WHERE id = ? AND shop_id = ? AND state = 'sent'").get(id, this.id) as JobRow | undefined;
    if (!job) throw new UserError("This print job is not active", 409);
    return job;
  }

  finishJob(id: number, problem: string | null, now = Date.now()) {
    transaction(this.db, () => this.finish(this.sentJob(id), problem, now));
  }

  private finish(job: JobRow, problem: string | null, now: number) {
    this.db.prepare("UPDATE print_jobs SET state = ?, finished_at = ? WHERE id = ?").run(problem ? "failed" : "done", now, job.id);
    this.db.prepare("UPDATE orders SET state = ?, problem = ? WHERE id = ?").run(problem ? "hold" : "ready", problem, job.order_id);
  }

  overview(now = Date.now()) {
    const today = new Date(now).setHours(0, 0, 0, 0);
    const orders = this.db.prepare(`SELECT o.*, f.name AS file_name, f.deleted_at AS file_deleted, ${chatOfOrder} AS chat_id,
        EXISTS (SELECT 1 FROM print_jobs j WHERE j.order_id = o.id AND j.state = 'sent') AS at_printer
      FROM orders o JOIN files f ON f.id = o.file_id
      WHERE o.shop_id = ? AND (o.state IN ('waiting','printing','hold','ready') OR (o.state = 'completed' AND o.closed_at >= ?))
      ORDER BY o.id`).all(this.id, today) as (OrderRow & { file_name: string; file_deleted: number | null; chat_id: string | null; at_printer: number })[];
    const waits = this.paperWaits();
    const totals = this.db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN paid_at >= ?1 AND state <> 'cancelled' THEN total END), 0) AS received,
        COUNT(CASE WHEN created_at >= ?1 AND state <> 'cancelled' THEN 1 END) AS orders,
        COALESCE(SUM(CASE WHEN paid_at IS NULL AND state <> 'cancelled' THEN total END), 0) AS unpaid
      FROM orders WHERE shop_id = ?2`).get(today, this.id) as { received: number; orders: number; unpaid: number };
    const { printed } = this.db.prepare(`SELECT COALESCE(SUM(o.bw_count + o.colour_count), 0) AS printed
      FROM print_jobs j JOIN orders o ON o.id = j.order_id
      WHERE j.shop_id = ? AND j.state = 'done' AND j.finished_at >= ?`).get(this.id, today) as { printed: number };
    return { orders: orders.map((order) => ({ ...order, paper: order.paper_name && paperWords(order), paper_wait: waits.get(order.id) ?? null })), today: { ...totals, printed } };
  }

  /** Files to delete: a day after collection or cancelling, or never ordered. */
  expiredFiles(now = Date.now()): string[] {
    const rows = this.db.prepare(`SELECT f.id FROM files f LEFT JOIN orders o ON o.file_id = f.id
      WHERE f.shop_id = ?1 AND f.deleted_at IS NULL
        AND ((o.id IS NULL AND f.created_at <= ?2) OR (o.state IN ('completed','cancelled') AND o.closed_at <= ?2))`
      ).all(this.id, now - day) as { id: string }[];
    return rows.map((row) => row.id);
  }

  fileDeleted(id: string, now = Date.now()) {
    this.db.prepare("DELETE FROM chat_messages WHERE chat_id IN (SELECT id FROM chats WHERE file_id = ?)").run(id);
    this.db.prepare("DELETE FROM chats WHERE file_id = ?").run(id);
    this.db.prepare("UPDATE files SET deleted_at = ?, name = 'deleted' WHERE id = ?").run(now, id);
  }

  saveWaitingChat(chat: WaitingChat, now = Date.now()) {
    this.db.prepare(`INSERT INTO waiting_chats (id, shop_id, customer, phone, trusted, text, created_at) VALUES (?, ?, ?, ?, ?, '', ?)`)
      .run(chat.id, this.id, chat.customer, chat.phone, chat.trusted, now);
  }
  waitingChat(id: string): WaitingChat | undefined {
    return this.db.prepare("SELECT id, customer, phone, trusted FROM waiting_chats WHERE id = ? AND shop_id = ?").get(id, this.id) as WaitingChat | undefined;
  }
  deleteWaitingChat(id: string) {
    this.db.prepare("DELETE FROM waiting_chats WHERE id = ? AND shop_id = ?").run(id, this.id);
  }
  /** Chats that never got a file. */
  deleteOldWaitingChats(now = Date.now()) {
    this.db.prepare("DELETE FROM chat_messages WHERE chat_id IN (SELECT id FROM waiting_chats WHERE shop_id = ? AND created_at <= ?)").run(this.id, now - day);
    this.db.prepare("DELETE FROM waiting_chats WHERE shop_id = ? AND created_at <= ?").run(this.id, now - day);
  }

  saveMessage(chatId: string, sender: ChatMessage["sender"], body: object, now = Date.now()): number {
    return Number(this.db.prepare("INSERT INTO chat_messages (chat_id, sender, body, created_at) VALUES (?, ?, ?, ?)").run(chatId, sender, JSON.stringify(body), now).lastInsertRowid);
  }
  /** The messages of a chat, the oldest first. */
  messages(chatId: string, after = 0): ChatMessage[] {
    const rows = this.db.prepare("SELECT id, sender, body, created_at FROM chat_messages WHERE chat_id = ? AND id > ? ORDER BY id").all(chatId, after);
    return rows.map((row) => ({ ...row, body: JSON.parse(row.body as string) }) as ChatMessage);
  }
  saveChat(chat: ChatRow) {
    this.db.prepare(`INSERT INTO chats (id, shop_id, file_id, customer, phone, trusted, state) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET state = excluded.state`)
      .run(chat.id, this.id, chat.file_id, chat.customer, chat.phone, chat.trusted, chat.state);
  }

  chat(id: string): ChatRow {
    const chat = this.db.prepare("SELECT * FROM chats WHERE id = ? AND shop_id = ?").get(id, this.id) as ChatRow | undefined;
    if (!chat) throw new UserError("This chat is over. Send the file again", 404);
    return chat;
  }
}
