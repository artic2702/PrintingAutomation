const $ = (selector) => document.querySelector(selector);
const money = (paise) => "₹" + (paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: paise % 100 ? 2 : 0 });
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clock = (time) => new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const isToday = (time) => new Date(time).toDateString() === new Date().toDateString();
const when = (time) => `${isToday(time) ? "" : `${new Date(time).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}, `}${clock(time)}`;
const capital = (text) => text && text[0].toUpperCase() + text.slice(1);
const sentence = (text) => capital(text).replace(/\.?$/, ".");

/** Builds an element. Text is always set as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children.filter((child) => child !== null && child !== undefined && child !== false && child !== ""));
  return element;
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.append(document.createElementNS("http://www.w3.org/2000/svg", "use"));
  svg.firstChild.setAttribute("href", `#${name}`);
  return svg;
}
const button = (label, onclick, className = "") => h("button", { type: "button", textContent: label, onclick, className });

async function api(method, path, body, headers = {}) {
  const isJson = body !== undefined && !(body instanceof Blob);
  let response;
  try {
    response = await fetch(path, { method, body: isJson ? JSON.stringify(body) : body, headers: isJson ? { "content-type": "application/json" } : headers });
  } catch { throw new Error("The server is not answering. Is it running?"); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error ?? "Something went wrong. Try again"), { status: response.status });
  return result;
}
const upload = (file) => api("POST", "/api/files", file, { "x-file-name": encodeURIComponent(file.name), "content-type": "application/octet-stream" });

// ---- Pages and sheets ----

function pageSet(text, max = Infinity) {
  const pages = new Set();
  for (const part of text.split(",")) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (match) for (let p = +match[1]; p <= Math.min(+(match[2] ?? match[1]), max); p++) pages.add(p);
  }
  return pages;
}
const spaced = (pages) => pages.replaceAll(",", ", ");

/** One small sheet for each page, with ink on the colour ones. "open" pages are not decided yet. */
function sheets(pages, colour, { open = "", big = false, max = 8 } = {}) {
  const all = [...pageSet([pages, open].filter(Boolean).join(","))].sort((a, b) => a - b), ink = pageSet(colour), unknown = pageSet(open);
  const row = h("div", { className: big ? "sheets big" : "sheets" });
  row.setAttribute("role", "img");
  row.setAttribute("aria-label", `${count(all.length, "page")}, ${colour ? `colour: ${spaced(colour)}` : "none in colour"}`);
  const shown = all.length <= max + 1 ? all : all.slice(0, max); // one sheet more is shorter than "+1"
  row.append(...shown.map((page) => h("i", { className: unknown.has(page) ? "unknown" : ink.has(page) ? "ink" : "" })));
  if (shown.length < all.length) row.append(h("span", { textContent: `+${all.length - shown.length}` }));
  return row;
}
function pageWords(o) {
  const pages = pageSet(o.pages).size, colour = pageSet(o.colour_pages).size;
  return [`${count(pages, "page")}${colour === pages ? " in colour" : ""}`, colour > 0 && colour < pages && `${colour} in colour`,
    o.copies > 1 && `${o.copies} copies`, o.two_sided && "both sides"].filter(Boolean).join(", ");
}
/** Lines with a label on the left and a value on the right. */
const rows = (...list) => h("dl", { className: "rows" }, ...list.filter((row) => row && row[1]).map(([label, value, className = ""]) =>
  h("div", { className }, h("dt", { textContent: label }), h("dd", { textContent: value }))));
const bwRow = (n, price) => n > 0 && [count(n, "black-and-white page"), money(price)];
const colourRow = (n, price) => n > 0 && [count(n, "colour page"), money(price)];
const copiesRow = (copies, twoSided) => ["Copies", `${copies}, ${twoSided ? "both sides" : "one side"}`];

// ---- State ----

let data = null;
let lastText = "";
let offline = "";
let openId = null; // the order at the side
let showCompleted = false;
let shownLane = "waiting";
const busy = new Set();

const toCheck = (o) => o.state === "ready" && !o.ready_at; // printed, but nobody has looked at the paper yet
const lanes = [
  { key: "waiting", title: "Waiting for payment", has: (o) => o.state === "waiting", empty: "No one is waiting to pay. Press “Add an order” when a student brings a file." },
  { key: "printing", title: "Printing and checking", has: (o) => ["hold", "printing"].includes(o.state) || toCheck(o), empty: "Nothing to print or check. Orders come here when you mark them paid." },
  { key: "ready", title: "Ready to collect", has: (o) => o.state === "ready" && !toCheck(o), empty: "Nothing to collect. Orders come here when you have checked the prints and press “Ready”." },
];

async function refresh() {
  try {
    const fresh = await api("GET", "/api/overview");
    const text = JSON.stringify(fresh);
    data = fresh;
    offline = "";
    // Redraw only after a change, so a button never moves under the mouse.
    if (text !== lastText) { lastText = text; draw(); }
  } catch (error) { offline = error.message; }
  showNotice();
}

let noticeText = "";
/** One problem at a time, the most serious first, with what to do. */
function showNotice() {
  let text = "", go = null;
  const held = data ? data.orders.filter((o) => o.state === "hold") : [];
  if (offline) text = offline;
  else if (!data.agent.connected) text = "The print program is not running, so nothing will print. Run start.ps1.";
  else if (held.length && $("#view-orders").hidden) {
    text = held.length === 1 ? `Order ${held[0].id} is on hold.` : `${held.length} orders are on hold.`;
    go = button("Show orders", () => { location.hash = "orders"; });
  }
  if (text === noticeText) return;
  noticeText = text;
  $("#notice").hidden = !text;
  $("#notice").replaceChildren(...(text ? [icon("i-warning"), h("span", { textContent: text }), ...(go ? [go] : [])] : []));
}

let toastTimer;
function toast(text) {
  $("#toast").hidden = false;
  $("#toast").textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("#toast").hidden = true; }, 6000);
}

/** Makes the list match the items. Unchanged elements stay, so scroll and focus stay too. */
function sync(list, items, build) {
  const old = new Map([...list.children].map((element) => [element.key, element]));
  const wanted = items.map((item) => {
    const before = old.get(item.id), text = JSON.stringify(item);
    if (before?.text === text) return before;
    const focused = before?.contains(document.activeElement) ? document.activeElement.className : null;
    const element = Object.assign(build(item), { key: item.id, text });
    if (before) {
      before.replaceWith(element);
      if (focused !== null) [...element.querySelectorAll("button")].find((b) => b.className === focused)?.focus();
    }
    return element;
  });
  for (const element of [...list.children]) if (!wanted.includes(element)) element.remove();
  wanted.forEach((element, i) => { if (list.children[i] !== element) list.insertBefore(element, list.children[i] ?? null); });
}

// ---- Orders ----

const searchText = () => $("#search").value.trim().toLowerCase();
const matches = (o, text) => !text || [`#${o.id}`, `order ${o.id}`, o.customer, o.phone, o.file_name].some((v) => v.toLowerCase().includes(text));

for (const lane of lanes) {
  lane.count = h("span");
  lane.list = h("div", { className: "lane-list", tabIndex: -1 });
  lane.none = h("p", { className: "empty" });
  lane.tab = h("button", { type: "button", onclick: () => { shownLane = lane.key; showLane(); } }, lane.title, h("span"));
  lane.section = h("section", { className: `lane ${lane.key}` }, h("h2", {}, h("i"), lane.title, lane.count), lane.list);
  lane.section.setAttribute("aria-label", lane.title);
}
$("#lanes").append(...lanes.map((lane) => lane.section));
$("#lane-tabs").append(...lanes.map((lane) => lane.tab));
function showLane() {
  for (const lane of lanes) {
    lane.section.classList.toggle("shown", lane.key === shownLane);
    lane.tab.setAttribute("aria-pressed", lane.key === shownLane);
  }
}
showLane();
lanes[0].list.append(h("p", { className: "empty", textContent: "Loading orders…" }));

let earlier = null; // where each order was, to show which one has just moved
function draw() {
  const { orders, today, settings, agent } = data;
  document.title = $("#shop-name").textContent = settings.name;
  $("#numbers").replaceChildren(...[
    [money(today.received), "received today"], [today.orders, "orders today"], [money(today.unpaid), "not paid yet"], [today.printed, "pages printed"],
  ].map(([value, label]) => h("div", {}, h("dt", { textContent: label }), h("dd", { textContent: value }))));
  $("#printer-state").replaceChildren(
    h("div", { className: agent.connected ? "" : "off" }, icon(agent.connected ? "i-printer" : "i-warning"), agent.connected ? "Printing is connected" : "Printing is not connected"),
    agent.testMode ? h("p", { textContent: "Test mode: finished pages are saved to a folder. No paper is used." }) : "");

  const text = searchText(), now = new Map();
  for (const lane of lanes) {
    const all = orders.filter(lane.has);
    // Problems come first, then prints to check, and then the oldest.
    const list = all.filter((o) => matches(o, text)).sort((a, b) => (b.state === "hold") - (a.state === "hold") || toCheck(b) - toCheck(a) || a.id - b.id);
    for (const o of all) now.set(o.id, lane.key);
    lane.count.textContent = lane.tab.lastChild.textContent = text ? `${list.length} of ${all.length}` : all.length;
    lane.none.remove();
    sync(lane.list, list, card);
    if (!list.length) { lane.none.textContent = text && all.length ? "No order here matches your search." : lane.empty; lane.list.append(lane.none); }
    if (earlier) for (const element of lane.list.children) if (element.key && earlier.get(element.key) !== lane.key) element.classList.add("moved");
  }
  earlier = now;
  drawCompleted();
  drawPanel();
  markOpen();
  drawSetup();
  fillPrinters();
}

/** What can be done with an order: one main action, and the others. */
function actions(o) {
  const cancel = { label: "Cancel", run: () => askFirst(`Cancel order ${o.id}?`, `${o.customer}, ${o.file_name}.${o.paid_at ? ` ${money(o.total)} was paid. Give it back to the student.` : ""}`, "Cancel order", () => act(o, "cancel", {}, `Cancelled: order ${o.id}`)) };
  const again = { label: "Print again", run: () => askFirst(`Print order ${o.id} again?`, "It uses paper again.", "Print again", () => act(o, "print-again", {}, `Printing again: order ${o.id}`), false) };
  const paid = { label: "Mark paid and print", run: () => act(o, "paid", {}, data.agent.connected ? `Paid and printing: ${o.customer}, order ${o.id}` : `Paid: order ${o.id}. It prints when the print program is running.`) };
  const qr = data.settings.qr_type && { label: "Show QR", run: () => showQr(o, paid) };
  const chat = o.chat_id && { label: "Show chat", run: () => { openChat(o.chat_id); location.hash = "messages"; } };
  const ready = o.chat_id ? { label: "Ready, tell student", run: () => act(o, "ready", {}, `Ready: order ${o.id}. Told in the test chat only.`) }
    : { label: "Ready", run: () => act(o, "ready", {}, `Ready: order ${o.id}`) };
  return {
    waiting: { main: paid, others: [qr, chat, cancel] },
    printing: { others: [chat, !o.at_printer && cancel] },
    hold: { main: { label: "Print again", run: () => act(o, "print-again", {}, `Printing again: order ${o.id}`) }, others: [chat, cancel] },
    ready: toCheck(o) ? { main: ready, others: [again, chat] } : {
      main: o.paid_at ? { label: "Handed over", run: () => act(o, "handed-over", {}, `Handed over: order ${o.id}`) }
        : { label: `${money(o.total)} paid and handed over`, run: () => act(o, "handed-over", { paid: true }, `Paid and handed over: order ${o.id}`) },
      others: [again, chat],
    },
    completed: { others: [chat] },
  }[o.state];
}

async function act(o, action, body, done) {
  if (busy.has(o.id)) return;
  busy.add(o.id);
  try {
    await api("POST", `/api/orders/${o.id}/${action}`, body);
    toast(done);
  } catch (error) { toast(error.message); }
  busy.delete(o.id);
  await refresh();
}

/** What the shop should know about this order now, or null. */
function stateLine(o) {
  if (o.state === "hold") return h("p", { className: "state held", textContent: `On hold. ${sentence(o.problem)}` });
  // An order with any colour page is printed on the colour printer.
  if (o.state === "printing") return h("p", { className: "state now", textContent: o.at_printer ? `Printing on the ${o.colour_pages ? "colour" : "black-and-white"} printer` : "Waiting for the printer" });
  if (toCheck(o)) return h("p", { className: "state now", textContent: "Printed. Check the paper" });
  if (o.state === "ready" && (o.chat_id || !o.paid_at)) {
    return h("p", { className: "state", textContent: [!o.paid_at && "Not paid yet", o.chat_id && "Student told in the test chat only"].filter(Boolean).join(". ") });
  }
  return null;
}
function placed(o) {
  const pay = o.state === "waiting" ? { upi: "UPI", counter: "at the counter" }[o.pay_by] : o.paid_at ? "paid" : o.trusted ? "trusted" : "";
  return `Order ${o.id} ${isToday(o.created_at) ? "at" : "on"} ${when(o.created_at)}${pay ? `, ${pay}` : ""}`;
}
const fileName = (o) => (o.file_deleted ? "File deleted" : o.file_name);

function card(o) {
  const { main, others } = actions(o), more = others.filter(Boolean);
  const moreButton = more.length > 0 && h("button", { type: "button", className: main ? "icon" : "icon alone", title: "More actions", onclick: (event) => showMenu(event.currentTarget, more) }, icon("i-more"));
  if (moreButton) moreButton.setAttribute("aria-label", `More actions for order ${o.id}`);
  return h("article", { className: "order" },
    h("div", { className: "who" }, h("button", { type: "button", className: "name", textContent: o.customer, title: o.customer, onclick: () => openPanel(o.id) }), h("strong", { textContent: money(o.total) })),
    h("div", { className: "meta" }, h("p", { className: "cut", textContent: placed(o) }), h("p", { className: "cut", textContent: fileName(o), title: fileName(o) })),
    h("div", { className: "pages" }, sheets(o.pages, o.colour_pages), h("span", { textContent: pageWords(o) })),
    stateLine(o),
    (main || moreButton) && h("div", { className: "do" }, main && button(main.label, main.run, "main"), moreButton));
}

const menu = $("#menu");
function showMenu(from, items) {
  menu.replaceChildren(...items.map((item) => {
    const row = h("button", { type: "button", onclick: () => { menu.hidePopover(); item.run(); } }, h("span", { textContent: item.label }), item.note && h("small", { textContent: item.note }));
    row.setAttribute("role", "menuitem");
    return row;
  }));
  menu.showPopover();
  const at = from.getBoundingClientRect();
  menu.style.left = `${Math.max(8, at.right - menu.offsetWidth)}px`;
  const top = at.bottom + 4 + menu.offsetHeight > innerHeight ? at.top - menu.offsetHeight - 4 : at.bottom + 4;
  menu.style.top = `${Math.max(8, top)}px`; // a long list may cover its button
  menu.firstChild.focus();
}
menu.onkeydown = (event) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const all = [...menu.children];
  all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus();
};

function askFirst(title, text, yes, run, danger = true) {
  $("#ask-title").textContent = title;
  $("#ask-text").textContent = text;
  $("#ask-no").textContent = danger ? "Keep the order" : "Close";
  $("#ask-yes").textContent = yes;
  $("#ask-yes").className = danger ? "danger" : "main";
  $("#ask-yes").onclick = () => { $("#ask-dialog").close(); run(); };
  $("#ask-dialog").showModal();
}

function showQr(o, paid) {
  $("#qr-title").textContent = `Order ${o.id}: pay ${money(o.total)}`;
  $("#qr-big").src = `/api/qr?${Date.now()}`;
  $("#qr-paid").onclick = () => { $("#qr-dialog").close(); paid.run(); };
  $("#qr-dialog").showModal();
}

// ---- One order at the side ----

let panelText = "", panelPages = "";
const openable = () => [...lanes.flatMap((lane) => [...lane.list.children]), ...document.querySelectorAll("#completed tbody tr")];
function markOpen() { for (const element of openable()) element.classList.toggle("open", !!element.key && element.key === openId); }

function openPanel(id) {
  openId = id;
  panelText = "";
  drawPanel();
  markOpen();
  $("#panel .scroll").scrollTop = 0;
  openable().find((element) => element.key === id)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  $("#panel-close").focus({ preventScroll: true });
}
function closePanel() {
  if (openId === null) return;
  const inside = $("#panel").contains(document.activeElement), last = openId;
  openId = null;
  $("#panel").hidden = true;
  markOpen();
  if (inside) openable().find((element) => element.key === last)?.querySelector(".name").focus();
}

function drawPanel() {
  if (openId === null) return;
  const o = data.orders.find((order) => order.id === openId);
  if (!o) return closePanel(); // cancelled, or from an earlier day
  const text = JSON.stringify([o, data.settings.qr_type]);
  if (text === panelText) return;
  panelText = text;
  $("#panel").hidden = false;
  $("#panel-head").replaceChildren(h("h2", { id: "panel-name", textContent: o.customer }), h("p", { className: "soft", textContent: `Order ${o.id} ${isToday(o.created_at) ? "at" : "on"} ${when(o.created_at)}` }));
  const cash = o.pay_by === "counter";
  $("#panel-facts").replaceChildren(...[
    rows(bwRow(o.bw_count, o.bw_count * o.bw_price), colourRow(o.colour_count, o.colour_count * o.colour_price), copiesRow(o.copies, o.two_sided),
      ["Pages", spaced(o.pages)],
      o.paid_at ? ["Paid", `at ${when(o.paid_at)}`] : ["Paying by", { upi: "UPI QR", counter: "At the counter" }[o.pay_by] ?? "Not paid yet"],
      o.trusted && ["Student", "Trusted, can pay at collection"], ["Phone", o.phone], o.ready_at && ["Ready", `at ${when(o.ready_at)}`], o.closed_at && ["Handed over", `at ${when(o.closed_at)}`],
      ["Total", money(o.total), "total"]),
    stateLine(o),
    o.state === "waiting" && h("p", { textContent: cash ? `Take ${money(o.total)} at the counter before you print.` : `Check that ${money(o.total)} has arrived in your UPI app before you print.` }),
  ].filter(Boolean));
  // The page pictures are drawn once, so the scroll position stays.
  const key = [o.id, o.file_deleted].join();
  if (key !== panelPages) {
    panelPages = key;
    const ink = pageSet(o.colour_pages);
    const thumb = (page) => {
      const isInk = ink.has(page), src = `/api/files/${o.file_id}/pages/${page}`, words = `Page ${page}, ${isInk ? "colour" : "black and white"}`;
      const picture = h("button", { type: "button", className: isInk ? "ink" : "bw", title: `${words}. Click to see it larger.`, onclick: () => showPage(words, src, isInk) },
        h("span", {}, h("img", { loading: "lazy", alt: "", src }), isInk && h("b", { className: "ink-strip" })), isInk ? `${page}, colour` : String(page));
      picture.setAttribute("aria-label", words);
      return picture;
    };
    $("#panel-pages").replaceChildren(h("h3", { textContent: fileName(o) }), o.file_deleted
      ? h("p", { className: "soft", textContent: "Files are deleted a day after the order is finished, so there are no page pictures." })
      : h("div", { className: "thumbs" }, ...[...pageSet(o.pages)].map(thumb)));
  }
  const { main, others } = actions(o);
  $("#panel-actions").replaceChildren(...(main ? [button(main.label, main.run, "main")] : []), ...others.filter(Boolean).map((item) => button(item.label, item.run)));
}
function showPage(title, src, isInk) {
  $("#page-title").textContent = title;
  $("#page-big").src = src;
  $("#page-dialog").classList.toggle("bw", !isInk);
  $("#page-dialog").showModal();
}
$("#panel-close").onclick = closePanel;
addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("dialog[open]") && !menu.matches(":popover-open")) closePanel();
});

// ---- Completed orders ----

function drawCompleted() {
  const text = searchText();
  const all = data.orders.filter((o) => o.state === "completed");
  const list = all.filter((o) => matches(o, text)).sort((a, b) => b.closed_at - a.closed_at);
  $("#show-completed").textContent = showCompleted ? "Back to orders" : `Show ${count(all.length, "completed order")}`;
  $("#completed-bar").hidden = !showCompleted && !all.length;
  $("#completed").hidden = !showCompleted;
  $("#lanes").hidden = $("#lane-tabs").hidden = showCompleted;
  const box = $("#completed"), title = h("h2", { textContent: `Completed today ${text ? `(${list.length} of ${all.length})` : ""}` });
  if (!list.length) return box.replaceChildren(title, h("p", { className: "empty", textContent: all.length ? "No completed order matches your search." : "Nothing is completed yet today. Orders come here when you press “Handed over”." }));
  let body = box.querySelector("tbody");
  if (!body) {
    body = h("tbody");
    const th = (label, className = "") => h("th", { scope: "col", textContent: label, className });
    box.replaceChildren(title, h("table", {}, h("thead", {}, h("tr", {}, th("Order", "w-num"), th("Student"), th("File", "col-file"), th("Pages", "w-pages"), th("Collected", "w-time"), th("Amount", "w-money num"))), body));
  } else box.firstChild.replaceWith(title);
  sync(body, list, (o) => h("tr", { onclick: () => { if (openId !== o.id) openPanel(o.id); } },
    h("td", { textContent: o.id }),
    h("td", {}, h("button", { type: "button", className: "name", textContent: o.customer, title: o.customer })),
    h("td", { className: "cut col-file", textContent: fileName(o), title: fileName(o) }),
    h("td", { className: "w-pages" }, sheets(o.pages, o.colour_pages)),
    h("td", { className: "w-time", textContent: clock(o.closed_at) }),
    h("td", { className: "num", textContent: money(o.total) })));
}
$("#show-completed").onclick = () => { showCompleted = !showCompleted; closePanel(); drawCompleted(); };

// ---- First steps ----

const noQrKey = "no-qr-needed";
function drawSetup() {
  const { settings } = data, box = $("#setup");
  const steps = [
    { done: !!(settings.bw_printer && settings.colour_printer), text: "Choose the printers", help: "Orders cannot print before this.", go: ["Choose printers", "printers"] },
    { done: !!settings.qr_type || !!localStorage.getItem(noQrKey), text: "Add your UPI QR", help: "Students scan it to pay you.", go: ["Add QR", "qr"], skip: true },
  ];
  box.hidden = steps.every((step) => step.done);
  const key = steps.map((step) => step.done).join();
  if (box.hidden || box.key === key) return;
  box.key = key;
  box.replaceChildren(...steps.filter((step) => !step.done).map((step) => h("li", {},
    h("p", {}, h("strong", { textContent: step.text }), `. ${step.help}`),
    step.skip && button("I only take cash", () => { localStorage.setItem(noQrKey, "1"); drawSetup(); }),
    button(step.go[0], () => { location.hash = `settings-${step.go[1]}`; }, "main"))));
}

// ---- Add an order ----

const orderForm = $("#order-form");
let file = null;
let uploadNumber = 0;
let quoteNumber = 0;

const choices = () => {
  const f = orderForm.elements;
  return {
    fileId: file.id, customer: f.customer.value, phone: f.phone.value, pages: f.pages.value, colourPages: f.colourPages.value,
    copies: Number(f.copies.value), twoSided: f.twoSided.checked, trusted: f.trusted.checked,
  };
};
const orderError = (text) => { orderForm.querySelector(".error").textContent = text; };
function fileStatus(title, text) {
  $("#file-title").textContent = title;
  $("#file-status").textContent = text;
  $("#drop").classList.toggle("filled", !!file);
}

function clearOrder() {
  file = null;
  uploadNumber++;
  quoteNumber++;
  $("#previews").replaceChildren();
  $("#page-help").hidden = true;
  $("#choices").disabled = $("#save-order").disabled = true;
  $("#quote").textContent = $("#quote-total").textContent = "";
  orderError("");
  fileStatus("Choose the student's file", "PDF, Word, JPG or PNG, up to 25 MB");
}

$("#add").onclick = () => { orderForm.reset(); clearOrder(); $("#order-dialog").showModal(); $("#file").focus(); };

$("#file").onchange = async (event) => {
  clearOrder();
  const chosen = event.target.files[0];
  if (!chosen) return;
  const mine = uploadNumber;
  fileStatus(chosen.name, "Opening the file…");
  try {
    const uploaded = await upload(chosen);
    if (mine !== uploadNumber) return; // another file was chosen meanwhile
    file = uploaded;
    fileStatus(file.name, `${count(file.pageCount, "page")}. Click here to choose another file.`);
    $("#choices").disabled = false;
    $("#page-help").hidden = false;
    $("#previews").replaceChildren(...Array.from({ length: file.pageCount }, (_, i) => previewPage(i + 1)));
    updateQuote();
    orderForm.elements.customer.focus({ preventScroll: true });
  } catch (error) {
    if (mine !== uploadNumber) return;
    fileStatus("Choose another file", "PDF, Word, JPG or PNG, up to 25 MB");
    orderError(error.message);
  }
};

function previewPage(page) {
  return h("button", {
    type: "button",
    onclick: () => {
      const colour = pageSet(orderForm.elements.colourPages.value, file.pageCount);
      if (!colour.delete(page)) colour.add(page);
      orderForm.elements.colourPages.value = [...colour].sort((a, b) => a - b).join(",");
      updateQuote();
    },
  }, h("span", { className: "page" }, h("img", { loading: "lazy", alt: "", src: `/api/files/${file.id}/pages/${page}` }), h("b", { className: "ink-strip" })), h("span"));
}

async function updateQuote() {
  if (!file) return;
  const mine = ++quoteNumber;
  const pagesText = orderForm.elements.pages.value.trim();
  const selected = pageSet(pagesText || `1-${file.pageCount}`, file.pageCount), colour = pageSet(orderForm.elements.colourPages.value, file.pageCount);
  [...$("#previews").children].forEach((button, i) => {
    const page = i + 1, isColour = colour.has(page);
    button.className = !selected.has(page) ? "off bw" : isColour ? "colour" : "bw";
    button.setAttribute("aria-pressed", isColour);
    button.querySelector(".ink-strip").hidden = !isColour || !selected.has(page);
    button.lastChild.textContent = `${page}, ${!selected.has(page) ? "not printed" : isColour ? "colour" : "black"}`;
  });
  try {
    const q = await api("POST", "/api/quote", choices());
    if (mine !== quoteNumber) return;
    orderError("");
    $("#quote-total").textContent = money(q.total);
    $("#quote").textContent = `${[q.bwCount && `${q.bwCount} black and white × ${money(q.bwPrice)}`, q.colourCount && `${q.colourCount} colour × ${money(q.colourPrice)}`].filter(Boolean).join(", ")}. `
      + (q.printsNow ? "Prints now, pays at collection." : q.trusted ? `Above the ${money(data.settings.trusted_limit)} limit, so it must be paid first.` : "Prints after payment.");
    $("#save-order").disabled = false;
  } catch (problem) {
    if (mine !== quoteNumber) return;
    $("#quote").textContent = $("#quote-total").textContent = "";
    orderError(problem.message);
    $("#save-order").disabled = true;
  }
}
$("#choices").oninput = updateQuote;

orderForm.onsubmit = async (event) => {
  event.preventDefault();
  if (!file || $("#save-order").disabled) return;
  $("#save-order").disabled = true;
  try {
    const order = await api("POST", "/api/orders", choices());
    $("#order-dialog").close();
    toast(`Added: order ${order.id} for ${order.customer}, ${money(order.total)}`);
    refresh();
  } catch (error) {
    orderError(error.message);
    $("#save-order").disabled = false;
  }
};

// ---- Student messages ----

const chatStart = $("#chat-start");
const chatLog = $("#chat-log");
const chatPicker = $("#chat-file input");
let chatId = null;
let chatBusy = false;
let chatSending = 0; // requests that will bring their own answers
let chatLast = 0; // the last message that the server gave us
const chatSeen = new Set(); // messages that are on the screen already
const chatKey = "chat"; // the chat to show again after a reload
let chatPicked = null; // a file that is chosen but not sent
const chatError = (text) => { $("#chat .error").textContent = text; };

function pickFile(chosen) {
  chatPicked = chosen;
  chatPicker.value = "";
  $("#chat-picked").hidden = !chosen;
  $("#chat-picked span").textContent = chosen?.name ?? "";
  if (chosen) $("#chat-text").focus();
}
chatPicker.onchange = () => { if (chatPicker.files[0]) pickFile(chatPicker.files[0]); };
$("#chat-picked button").onclick = () => { pickFile(null); $("#chat-text").focus(); };

function newChat() {
  chatId = null;
  chatLast = 0;
  chatSeen.clear();
  localStorage.removeItem(chatKey);
  chatBusy = false;
  pickFile(null);
  $("#chat-text").value = "";
  chatError("");
  chatStart.classList.remove("started");
  $("#chat-start-help").textContent = "Fill this in before the first message.";
  $("#chat-file").hidden = false;
  for (const input of chatStart.querySelectorAll("input")) input.disabled = false;
  chatLog.replaceChildren(h("p", { className: "empty", textContent: "Send a PDF, Word file or photo, as a student would. The shop answers with choices to tap. After “Customize”, type what you want, for example “front page colour, rest black”." }));
  showChoice(null);
}
$("#chat-again").onclick = () => { newChat(); $("#chat-text").focus(); };

/** What the server says it understood so far. Nothing here is guessed on this screen. */
function showChoice(c) {
  const box = $("#understood");
  if (!c) return box.replaceChildren(h("p", { className: "soft", textContent: "The pages, colours and price show here when the shop has read a file." }));
  const decided = [c.colour, c.bw].filter(Boolean).join(","), open = pageSet(c.open).size;
  box.replaceChildren(...[
    h("strong", { textContent: c.file }),
    sheets(decided, c.colour, { open: c.open, big: true, max: 26 }),
    open > 0 && h("p", { className: "soft", textContent: "Colour or black and white is not chosen yet." }),
    rows(c.price && colourRow(c.price.colourCount, c.price.colour), c.price && bwRow(c.price.bwCount, c.price.bw), copiesRow(c.copies, c.twoSided), c.price && ["Total", money(c.price.total), "total"]),
    h("p", { className: "soft", textContent: "Nothing prints until the student confirms and the order is paid. Students you trust can print first and pay at the counter, up to your limit." }),
  ].filter(Boolean));
}

const toEnd = () => { chatLog.scrollTop = chatLog.scrollHeight; };
// Stay at the last message when the chat gets shorter, such as when a notice appears above it.
let atEnd = true, chatHeight = 0;
chatLog.addEventListener("scroll", () => {
  // With a new height, the observer below comes next and needs the answer from before.
  if (chatLog.clientHeight === chatHeight) atEnd = chatLog.scrollHeight - chatHeight - chatLog.scrollTop < 4;
});
new ResizeObserver(() => { chatHeight = chatLog.clientHeight; if (atEnd) toEnd(); }).observe(chatLog);
function addMessage(who, at, ...content) {
  chatLog.querySelector(".empty")?.remove();
  const bubble = h("div", { className: "bubble" }, ...content, h("time", { textContent: clock(at) }));
  const message = h("div", { className: `message ${who}` }, bubble);
  chatLog.append(message);
  toEnd();
  return message;
}
/** The total stands out, as in the approved design. */
const say = (text) => h("p", {}, ...text.split(/^(Total: .*)$/m).map((part, i) => (i % 2 ? h("strong", { textContent: part }) : part)));

function showReplies(replies, tapped = false, at = Date.now()) {
  for (const reply of replies) {
    for (const old of chatLog.querySelectorAll(".choices")) old.classList.add("old");
    const message = addMessage("shop", at, say(reply.text), reply.showQr && h("img", { src: `/api/qr?${Date.now()}`, alt: "UPI QR code of the shop", onload: toEnd }));
    // Old buttons stay, as they do on a phone. The server ignores them safely.
    const send = (choice) => sendChat({ button: choice.id }, choice.title);
    const choices = h("div", { className: "choices" }, ...reply.buttons.map((b) => button(b.title, () => send(b))));
    if (reply.list) { // as in WhatsApp: one button that opens the rows
      const open = h("button", { type: "button", onclick: () => showMenu(open, reply.list.rows.map((row) => ({ label: row.title, note: row.description, run: () => send(row) }))) }, icon("i-list"), reply.list.button);
      open.setAttribute("aria-haspopup", "menu");
      choices.append(open);
    }
    if (choices.children.length) message.append(choices);
    if (tapped) ((!reply.typing && choices.children[0]) || $("#chat-text")).focus({ preventScroll: true }); // the next choice, also with the keyboard
    if (reply.choice !== undefined) showChoice(reply.choice);
    toEnd();
  }
}

/** Sends for this chat, and remembers which messages are on the screen. */
async function post(path, body) {
  chatSending++;
  try {
    const result = await api("POST", path, body);
    for (const id of result.ids) chatSeen.add(id);
    return result;
  } finally { chatSending--; }
}
function lockStudent() {
  for (const input of chatStart.querySelectorAll("input")) input.disabled = true;
  $("#chat-start-help").textContent = "Press “New chat” to change this.";
  chatStart.classList.add("started");
}
function openChat(id) {
  newChat();
  chatId = id;
  localStorage.setItem(chatKey, id);
  chatLog.replaceChildren(h("p", { className: "empty", textContent: "No messages are saved for this chat yet." }));
  return updateChat();
}
/** Shows messages that did not come as an answer, such as "your order is ready", and a whole chat after a reload. */
async function updateChat() {
  if (chatId === null || chatSending) return;
  const id = chatId;
  let chat;
  try { chat = await api("GET", `/api/chats/${id}?after=${chatLast}`); }
  catch (problem) { if (id === chatId && problem.status === 404) newChat(); return; }
  if (id !== chatId || chatSending) return;
  if (!chatStart.classList.contains("started")) {
    const f = chatStart.elements;
    [f.customer.value, f.phone.value, f.trusted.checked] = [chat.customer, chat.phone, chat.trusted];
    $("#chat-file").hidden = chat.hasFile;
    lockStudent();
  }
  for (const { id: number, sender, body, created_at: at } of chat.messages) {
    chatLast = number;
    if (chatSeen.has(number)) continue;
    chatSeen.add(number);
    if (sender === "shop") showReplies([body], false, at);
    else addMessage("student", at, body.file && fileTag(body.file), body.text && say(body.text));
  }
}
const fileTag = (name) => h("div", { className: "doc" }, icon("i-file"), name);

/** The first message or file starts the chat with the student's details. */
async function startChat(text) {
  if (!chatStart.reportValidity()) return null;
  const f = chatStart.elements;
  const started = await post("/api/chats", { customer: f.customer.value, phone: f.phone.value, trusted: f.trusted.checked, text });
  chatId = started.id;
  localStorage.setItem(chatKey, chatId);
  lockStudent();
  return started;
}

async function sendChat(body, shown) {
  if (chatBusy) return;
  chatBusy = true;
  chatError("");
  const id = chatId;
  addMessage("student", Date.now(), say(shown));
  try {
    const { replies } = await post(`/api/chats/${id}/messages`, body);
    if (id === chatId) showReplies(replies, "button" in body);
    refresh();
  } catch (problem) { if (id === chatId) chatError(problem.message); }
  finally { if (id === chatId) chatBusy = false; }
}

/** The student can go on typing while the file is being read. */
async function sendFile(chosen, text) {
  const id = chatId;
  $("#chat-file").hidden = true;
  const status = h("p", { className: "soft", textContent: "Reading the file…" });
  addMessage("student", Date.now(), fileTag(chosen.name), text && say(text), status);
  try {
    const uploaded = await upload(chosen);
    const { replies } = await post(`/api/chats/${id}/messages`, { fileId: uploaded.id, text });
    if (id === chatId) showReplies(replies);
  } catch (problem) {
    if (id !== chatId) return;
    addMessage("shop", Date.now(), say(`${problem.message}. Please send another file.`));
    $("#chat-file").hidden = false;
  } finally { status.remove(); }
}

$("#chat-form").onsubmit = async (event) => {
  event.preventDefault();
  const text = $("#chat-text").value.trim(), chosen = chatPicked;
  if ((!text && !chosen) || chatBusy) return;
  if (chatId === null) {
    chatBusy = true;
    chatError("");
    try {
      // With a file, its message goes along with it. Without one, the message comes first.
      const started = await startChat(chosen ? "" : text);
      if (!started) return;
      if (!chosen) { addMessage("student", Date.now(), say(text)); showReplies(started.replies); }
    } catch (problem) { return chatError(problem.message); }
    finally { chatBusy = false; }
  } else if (!chosen) sendChat({ text }, text);
  $("#chat-text").value = "";
  if (chosen) { pickFile(null); sendFile(chosen, text); }
  $("#chat-text").focus();
};
chatStart.onsubmit = (event) => { event.preventDefault(); $("#chat-text").focus(); };
const lastChat = localStorage.getItem(chatKey);
if (lastChat) openChat(lastChat); else newChat();

// ---- Settings ----

const settingsForm = $("#settings-form");
let changed = false; // typed but not saved: a refresh must not touch it
let printersText = "";
const settingsError = (text) => { settingsForm.querySelector(".error").textContent = text; };
function setChanged(value, note = "") {
  changed = value;
  $("#undo-settings").hidden = !value;
  $("#settings-state").textContent = value ? "Not saved yet" : note;
}

function fillSettings() {
  if (!data) return;
  settingsError("");
  const s = data.settings, f = settingsForm.elements;
  for (const name of ["name", "phone", "hours", "address"]) f[name].value = s[name];
  f.bwPrice.value = s.bw_price / 100;
  f.colourPrice.value = s.colour_price / 100;
  f.trustedLimit.value = s.trusted_limit / 100;
  f.bwTwoSided.checked = !!s.bw_two_sided;
  f.colourTwoSided.checked = !!s.colour_two_sided;
  $("#qr-file").value = $("#qr-picked").textContent = "";
  $("#qr-now").hidden = !s.qr_type;
  $("#qr-none").hidden = !!s.qr_type;
  if (s.qr_type) $("#qr-now").src = `/api/qr?${Date.now()}`;
  printersText = "";
  fillPrinters(true);
  setChanged(false);
}

/** The printer list may come later than the page. It keeps what is chosen. */
function fillPrinters(fresh = false) {
  const { settings: s, agent } = data, f = settingsForm.elements;
  const text = JSON.stringify([agent.connected, agent.printers, s.bw_printer, s.colour_printer]);
  if (text === printersText) return;
  printersText = text;
  $("#printer-help").textContent = agent.connected ? "Choose which printer to use for each kind of page." : "Start the print program to see the printers of this computer.";
  for (const [select, saved] of [[f.bwPrinter, s.bw_printer], [f.colourPrinter, s.colour_printer]]) {
    const current = fresh || !changed ? saved : select.value;
    const options = agent.printers.map((p) => h("option", { value: p.name, textContent: p.name }));
    if (current && !agent.printers.some((p) => p.name === current)) options.push(h("option", { value: current, textContent: `${current} (not found now)` }));
    select.replaceChildren(h("option", { value: "", textContent: "Not chosen" }), ...options);
    select.value = current;
  }
  printerHints();
}
function printerHints() {
  const f = settingsForm.elements;
  for (const [select, hint] of [[f.bwPrinter, "#bw-hint"], [f.colourPrinter, "#colour-hint"]]) {
    const p = data.agent.printers.find((printer) => printer.name === select.value);
    $(hint).textContent = p ? `Windows says: colour ${p.colour}, both sides ${p.twoSided}. This can be wrong, so check with a real print.` : "";
  }
}
settingsForm.oninput = (event) => {
  if (event.target.name === "theme") return theme.set(event.target.value); // not a shop setting
  if (event.target.id === "qr-file") $("#qr-picked").textContent = event.target.files[0] ? `${event.target.files[0].name}. Press Save to use it.` : "";
  setChanged(true);
  settingsError("");
  if (data) printerHints();
};
for (const choice of settingsForm.querySelectorAll("[name=theme]")) choice.checked = choice.value === theme.get();
$("#undo-settings").onclick = fillSettings;

settingsForm.onsubmit = async (event) => {
  event.preventDefault();
  const f = settingsForm.elements;
  try {
    await api("PUT", "/api/settings", {
      name: f.name.value, phone: f.phone.value, hours: f.hours.value, address: f.address.value, bwPrice: Number(f.bwPrice.value), colourPrice: Number(f.colourPrice.value), trustedLimit: Number(f.trustedLimit.value),
      bwPrinter: f.bwPrinter.value, bwTwoSided: f.bwTwoSided.checked, colourPrinter: f.colourPrinter.value, colourTwoSided: f.colourTwoSided.checked,
    });
    if ($("#qr-file").files[0]) await api("PUT", "/api/qr", $("#qr-file").files[0]);
    setChanged(false);
    await refresh();
    fillSettings();
    setChanged(false, "Saved");
  } catch (error) { settingsError(error.message); }
};

// ---- Moving around ----

function route() {
  const [view, part] = location.hash.slice(1).split("-");
  const name = ["orders", "messages", "settings"].includes(view) ? view : "orders";
  for (const section of document.querySelectorAll(".view")) section.hidden = section.id !== `view-${name}`;
  for (const link of document.querySelectorAll("#side a")) {
    if (link.hash === `#${name}`) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
  }
  if (name === "settings" && !changed) fillSettings();
  if (name === "settings" && part) {
    const group = $(`#set-${part}`);
    group?.scrollIntoView({ block: "nearest" });
    group?.querySelector("select, input")?.focus({ preventScroll: true });
  }
  if (name === "messages") { toEnd(); $("#chat-text").focus(); } // a message may have come while it was hidden
  if (data) showNotice();
}
addEventListener("hashchange", route);

for (const close of document.querySelectorAll("[data-close]")) close.onclick = () => close.closest("dialog").close();
$("#search").oninput = () => data && draw();

let first = true;
(async function poll() {
  await refresh();
  await updateChat();
  if (first && data) { first = false; route(); }
  setTimeout(poll, 2000);
})();
