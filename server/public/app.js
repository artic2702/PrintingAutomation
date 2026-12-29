const $ = (selector) => document.querySelector(selector);
const money = (paise) => "₹" + (paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: paise % 100 ? 2 : 0 });
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clock = (time) => new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const isToday = (time) => new Date(time).toDateString() === new Date().toDateString();
const when = (time) => `${isToday(time) ? "" : `${new Date(time).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}, `}${clock(time)}`;
const nameOf = (o) => o.customer || "Walk-in"; // a customer at the counter does not need a name
const capital = (text) => text && text[0].toUpperCase() + text.slice(1);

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

// ---- Pages ----

function pageSet(text, max = Infinity) {
  const pages = new Set();
  for (const part of text.split(",")) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (match) for (let p = +match[1]; p <= Math.min(+(match[2] ?? match[1]), max); p++) pages.add(p);
  }
  return pages;
}

/* The server draws each page picture when it is asked for. Only pictures on the screen
   are asked for, two at a time, so a long file or a full list never holds up a button. */
const drawn = new Set(); // these come from the browser's own store
const onScreen = new Set();
let drawing = 0;
const watcher = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) { if (isIntersecting) onScreen.add(target); else onScreen.delete(target); }
  drawNext();
}, { rootMargin: "150px" });
function drawNext() {
  while (drawing < 2 && onScreen.size) {
    const all = [...onScreen], img = all.find((one) => one.closest("#panel, #previews, #understood")) ?? all[0];
    onScreen.delete(img);
    watcher.unobserve(img);
    if (!img.isConnected) continue;
    drawing++;
    const end = () => { drawing--; drawNext(); };
    img.onload = () => { drawn.add(img.from); end(); };
    img.onerror = () => { end(); if (img.tries-- > 0) setTimeout(() => watcher.observe(img), 4000); };
    img.src = img.from;
  }
}
const pageUrl = (fileId, page) => `/api/files/${fileId}/pages/${page}`;
function picture(fileId, page, isInk) {
  const img = h("img", { className: isInk ? "sheet" : "sheet bw", alt: "", from: pageUrl(fileId, page), tries: 2 });
  if (drawn.has(img.from)) img.src = img.from; else watcher.observe(img);
  return img;
}
/** The first pages of an order, as small pictures. */
function sheets(o, max) {
  if (o.file_deleted) return null;
  const ink = pageSet(o.colour_pages);
  return h("div", { className: "sheets" }, ...[...pageSet(o.pages)].slice(0, max).map((page) => picture(o.file_id, page, ink.has(page))));
}
/** Every page with its number. A click shows it larger. */
function figures(fileId, pages, colour) {
  const ink = pageSet(colour);
  return h("div", { className: "figures" }, ...[...pages].sort((a, b) => a - b).map((page) => {
    const isInk = ink.has(page), words = `Page ${page}, ${isInk ? "colour" : "black and white"}`;
    const figure = h("button", { type: "button", className: isInk ? "figure ink" : "figure", title: "See it larger", onclick: () => showPage(words, pageUrl(fileId, page), isInk) },
      picture(fileId, page, isInk), isInk ? `${page}, colour` : String(page));
    figure.setAttribute("aria-label", words);
    return figure;
  }));
}
const copyWords = (copies, twoSided) => [copies === 1 ? "One copy" : `${copies} copies`, twoSided && "both sides"].filter(Boolean).join(", ");
function pageWords(o) {
  const pages = pageSet(o.pages).size, colour = pageSet(o.colour_pages).size;
  return [colour === pages ? count(pages, "colour page") : count(pages, "page"), colour > 0 && colour < pages && `${colour} in colour`,
    o.copies > 1 && `${o.copies} copies`, o.two_sided && "both sides", o.paper && `on ${o.paper}`].filter(Boolean).join(", ");
}
/** Lines with a label on the left and a value on the right. */
const rows = (...list) => h("dl", { className: "rows" }, ...list.filter(Boolean).map(([label, value, className = ""]) =>
  h("div", { className }, h("dt", { textContent: label }), h("dd", { textContent: value }))));
const bwRow = (n, price) => n > 0 && [count(n, "black and white page"), money(price)];
const colourRow = (n, price) => n > 0 && [count(n, "colour page"), money(price)];

// ---- State ----

let data = null;
let lastText = "";
let offline = "";
let openId = null; // the order at the side
let openView = "orders"; // the page it was opened on
const busy = new Set();
const sum = (orders) => orders.reduce((total, o) => total + o.total, 0);
const unpaid = (orders) => orders.filter((o) => !o.paid_at);

const toCheck = (o) => o.state === "ready" && !o.ready_at; // printed, but nobody has looked at the paper yet
const lanes = [
  { key: "waiting", title: "Take payment", has: (o) => o.state === "waiting", money: (list) => money(sum(list)), empty: "No one is waiting to pay. Press “Add an order” when a student brings a file." },
  { key: "printing", title: "Print and check", has: (o) => ["hold", "printing"].includes(o.state) || toCheck(o), money: () => "", empty: "Nothing to print or check. Orders come here when you mark them paid." },
  { key: "ready", title: "Hand over", has: (o) => o.state === "ready" && !toCheck(o), money: (list) => unpaid(list).length && `${money(sum(unpaid(list)))} to take`, empty: "Nothing to hand over. Orders come here when you have checked the prints and press “Ready”." },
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
  const held = data ? data.orders.filter((o) => o.state === "hold") : [], noPaper = data ? data.orders.filter((o) => o.paper_wait) : [];
  if (offline) text = offline;
  else if (!data.agent.connected) text = "The print program is not running, so nothing will print. Run start.ps1.";
  else if (held.length && $("#view-orders").hidden) {
    text = held.length === 1 ? `Order ${held[0].id} is on hold.` : `${held.length} orders are on hold.`;
  } else if (noPaper.length && $("#view-orders").hidden) {
    const { orders } = noPaper[0].paper_wait;
    text = `${paperTask(noPaper[0])}.${orders === 1 ? ` Order ${noPaper[0].id} waits for it.` : noPaper[0].paper ? "" : ` ${orders} orders wait for it.`}`;
  }
  if (text && $("#view-orders").hidden && !offline && data.agent.connected) go = button("Show orders", () => { location.hash = "orders"; });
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

const matches = (o, text) => !text || [`#${o.id}`, `order ${o.id}`, nameOf(o), o.phone, o.file_name].some((v) => v.toLowerCase().includes(text));
const typed = (selector) => $(selector).value.trim().toLowerCase();

for (const lane of lanes) {
  lane.about = h("p");
  lane.list = h("div", { className: "lane-list" });
  lane.none = h("p", { className: "empty" });
  lane.section = h("section", { className: "lane" }, h("div", { className: "lane-head" }, h("h2", { textContent: lane.title }), lane.about), lane.list);
  lane.section.setAttribute("aria-label", lane.title);
}
$("#lanes").append(...lanes.map((lane) => lane.section));
lanes[0].list.append(h("p", { className: "empty", textContent: "Loading orders…" }));

function showName(name) {
  document.title = name;
  $("#shop-name").textContent = name;
  $("#shop-name").className = name.length > 44 ? "longer" : name.length > 24 || name.split(/\s+/).some((word) => word.length > 11) ? "long" : "";
}

let earlier = null; // where each order was, to show which one has just moved
function draw() {
  const { orders, today, settings, agent } = data;
  showName(settings.name || "My print shop");
  $("#numbers").replaceChildren(...[
    [money(today.received), "received today"], [money(today.unpaid), "not paid yet"], [today.orders, "orders today"], [today.printed, "pages printed"],
  ].map(([value, label]) => h("div", {}, h("dt", { textContent: label }), h("dd", { textContent: value }))));
  $("#printer-state").replaceChildren(
    agent.connected ? h("div", { textContent: "Printing is connected" }) : h("div", { className: "off" }, icon("i-warning"), "Printing is not connected"),
    agent.testMode ? h("p", { textContent: "Test mode: prints go to a folder. No paper is used." }) : "");

  const text = typed("#search"), now = new Map();
  for (const lane of lanes) {
    const all = orders.filter(lane.has);
    // Problems come first, then orders that need other paper, then prints to check, and then the oldest.
    const list = all.filter((o) => matches(o, text)).sort((a, b) => (b.state === "hold") - (a.state === "hold") || !!b.paper_wait - !!a.paper_wait || toCheck(b) - toCheck(a) || a.id - b.id);
    for (const o of all) now.set(o.id, lane.key);
    lane.about.textContent = !all.length ? "No orders" : text ? `${list.length} of ${count(all.length, "order")}` : [count(all.length, "order"), lane.money(all)].filter(Boolean).join(", ");
    lane.none.remove();
    sync(lane.list, list, card);
    if (!list.length) { lane.none.textContent = text && all.length ? "No order here matches your search." : lane.empty; lane.list.append(lane.none); }
    if (earlier) for (const element of lane.list.children) if (element.key && earlier.get(element.key) !== lane.key) element.classList.add("moved");
  }
  earlier = now;
  drawToday();
  drawPanel();
  markOpen();
  drawSetup();
  fillPrinters();
  drawPapers();
  const papers = JSON.stringify(data.papers);
  if (papers !== papersText) { papersText = papers; fillPapers(); updateQuote(); }
}
let papersText = "";

/** What can be done with an order: one main action, and the others. */
function actions(o) {
  const cancel = { label: "Cancel order", run: () => askFirst(`Cancel order ${o.id}?`, `${nameOf(o)}, ${o.file_name}.${o.paid_at ? ` ${money(o.total)} was paid. Give it back to the student.` : ""}`, "Cancel order", () => act(o, "cancel", {}, `Cancelled: order ${o.id}`)) };
  const again = { label: "Print again", run: () => askFirst(`Print order ${o.id} again?`, "It uses paper again.", "Print again", () => act(o, "print-again", {}, printing("Printing again")), false) };
  const paid = { label: "Mark paid and print", run: () => act(o, "paid", {}, printing("Paid and printing", "Paid")) };
  const load = o.paper_wait && { label: `${o.paper ? "Paper" : "Normal A4"} is in, print`, run: () => act(o, "paper-in", { printer: o.paper_wait.printerName }, printing("Printing")) };
  const qr = data.settings.qr_type && { label: "Show QR", run: () => showQr(o, paid) };
  const chat = o.chat_id && { label: "Show chat", run: () => { openChat(o.chat_id); location.hash = "messages"; } };
  const ready = o.chat_id ? { label: "Ready, tell student", run: () => act(o, "ready", {}, `Ready: order ${o.id}. Told in the test chat only.`) }
    : { label: "Ready", run: () => act(o, "ready", {}, `Ready: order ${o.id}`) };
  return {
    waiting: { main: paid, others: [qr, chat, cancel] },
    printing: { main: load, others: [chat, !o.at_printer && cancel] },
    hold: { main: { label: "Print again", run: () => act(o, "print-again", {}, printing("Printing again")) }, others: [chat, cancel] },
    ready: toCheck(o) ? { main: ready, others: [again, chat] } : {
      main: o.paid_at ? { label: "Hand over", run: () => act(o, "handed-over", {}, `Handed over: order ${o.id}`) }
        : { label: `${money(o.total)} paid, hand over`, run: () => act(o, "handed-over", { paid: true }, `Paid and handed over: order ${o.id}`) },
      others: [again, chat],
    },
    completed: { others: [chat] },
  }[o.state];
}

/** What happens now with an order that should print. */
const printing = (words, first = words) => (o) => (o.paper_wait ? `Order ${o.id} needs paper first. ${paperTask(o)}`
  : data.agent.connected ? `${words}: ${nameOf(o)}, order ${o.id}` : `${first}: order ${o.id}. It prints when the print program is running.`);

/** done is a text, or makes one from the order as it is after this. */
async function act(o, action, body, done) {
  if (busy.has(o.id)) return;
  busy.add(o.id);
  try {
    await api("POST", `/api/orders/${o.id}/${action}`, body);
    await refresh();
    toast(typeof done === "string" ? done : done(data.orders.find((one) => one.id === o.id) ?? o));
  } catch (error) { toast(error.message); await refresh(); }
  busy.delete(o.id);
}

/** What to put in which printer. One change of paper can be for several orders. */
function paperTask(o) {
  const { paper, sheets, orders, printer } = o.paper_wait;
  return o.paper ? `When the ${printer} has stopped, put in ${paper}, ${count(sheets, "sheet")}${orders > 1 ? ` for ${orders} orders` : ""}` : `When the ${printer} has stopped, put normal A4 back in`;
}

/** What the shop should know about this order now, or null. */
function stateLine(o) {
  if (o.state === "hold") return h("p", { className: "state held", textContent: capital(o.problem).replace(/\.$/, "") });
  if (o.paper_wait) return h("p", { className: "state load", textContent: paperTask(o) });
  // An order with any colour page is printed on the colour printer, and so are some papers.
  if (o.state === "printing") return h("p", { className: "state now", textContent: o.at_printer ? `Printing on the ${o.colour_pages || o.paper_colour_printer ? "colour" : "black-and-white"} printer` : "Waiting for the printer" });
  if (toCheck(o)) return h("p", { className: "state now", textContent: `Printed. Check the paper${o.paid_at ? "" : ". Not paid yet"}` });
  if (o.state === "ready" && !o.paid_at) return h("p", { className: "state", textContent: "Not paid yet" });
  return null;
}
function placed(o) {
  const pay = o.paid_at ? "paid" : o.trusted && o.state !== "waiting" ? "trusted student" : { upi: "paying by UPI", counter: "paying at the counter" }[o.pay_by];
  return [`Order ${o.id}`, when(o.created_at), pay].filter(Boolean).join(", ");
}
const fileName = (o) => (o.file_deleted ? "File deleted" : o.file_name);
/** The name opens the order at the side. */
function nameButton(o) {
  const name = button(nameOf(o), () => openPanel(o.id), "name");
  name.setAttribute("aria-expanded", o.id === openId);
  return name;
}
const pagesAndFile = (o) => h("div", {}, h("p", { textContent: pageWords(o) }), h("p", { className: "soft clip", textContent: fileName(o), title: fileName(o) }));

function card(o) {
  const { main } = actions(o);
  return h("article", { className: "order" },
    h("div", { className: "who" }, nameButton(o), h("strong", { textContent: money(o.total) })),
    h("p", { className: "soft", textContent: placed(o) }),
    h("div", { className: "what" }, sheets(o, 3), pagesAndFile(o)),
    stateLine(o), main && button(main.label, main.run, "main"));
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
const openable = () => [...lanes.flatMap((lane) => [...lane.list.children]), ...$("#handed tbody").children].filter((element) => element.key);
function markOpen() {
  for (const element of openable()) {
    element.classList.toggle("open", element.key === openId);
    element.querySelector(".name").setAttribute("aria-expanded", element.key === openId);
  }
}
const narrow = matchMedia("(max-width: 900px)"); // the order is then above the list

function openPanel(id) {
  if (id === openId) return closePanel();
  openId = id;
  openView = view;
  $(`#view-${view} .split`).append($("#panel"));
  panelText = "";
  drawPanel();
  markOpen();
  $("#panel").scrollTop = 0;
  if (narrow.matches) $("#panel").scrollIntoView();
  else openable().find((element) => element.key === id)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  $("#panel-close").focus({ preventScroll: true });
}
function closePanel() {
  if (openId === null) return;
  const inside = $("#panel").contains(document.activeElement), last = openId;
  openId = null;
  $("#panel").hidden = true;
  markOpen();
  if (inside || narrow.matches) openable().find((element) => element.key === last)?.querySelector(".name").focus();
}

function drawPanel() {
  if (openId === null) return;
  const o = data.orders.find((order) => order.id === openId);
  if (!o) return closePanel(); // cancelled, or from an earlier day
  const text = JSON.stringify([o, data.settings.qr_type, data.agent.connected]);
  if (text === panelText) return;
  panelText = text;
  $("#panel").hidden = false;
  $("#panel-head").replaceChildren(h("h2", { id: "panel-name", textContent: nameOf(o) }), h("p", { textContent: placed(o) }), o.phone && h("p", { textContent: o.phone }));
  const facts = [o.paid_at && `Paid at ${when(o.paid_at)}.`, o.trusted && !o.paid_at && "Trusted student, can pay at collection.",
    o.ready_at && `Ready at ${when(o.ready_at)}${o.chat_id ? ", told in the test chat only" : ""}.`, o.closed_at && `Handed over at ${when(o.closed_at)}.`].filter(Boolean).join(" ");
  $("#panel-facts").replaceChildren(...[
    rows(bwRow(o.bw_count, o.bw_count * o.bw_price), colourRow(o.colour_count, o.colour_count * o.colour_price),
      (o.copies > 1 || o.two_sided) && ["Copies", copyWords(o.copies, o.two_sided)], o.paper && ["Paper", o.paper], ["Total", money(o.total), "total"]),
    stateLine(o),
    o.state === "waiting" && h("p", { textContent: o.pay_by === "upi" ? `Check that ${money(o.total)} has arrived in your UPI app before you print.` : o.pay_by === "counter" ? `Take ${money(o.total)} at the counter before you print.` : `Take ${money(o.total)}, or check that it has arrived in your UPI app, before you print.` }),
    facts && h("p", { className: "soft", textContent: facts }),
  ].filter(Boolean));
  // The page pictures are drawn once, so the scroll position stays.
  const key = [o.id, o.file_deleted].join();
  if (key !== panelPages) {
    panelPages = key;
    $("#panel-pages").replaceChildren(h("h3", { textContent: fileName(o) }), o.file_deleted
      ? h("p", { className: "soft", textContent: "Files are deleted a day after the order is finished, so there are no page pictures." })
      : figures(o.file_id, pageSet(o.pages), o.colour_pages));
  }
  const { main, others } = actions(o), had = $("#panel-actions").contains(document.activeElement) ? document.activeElement.textContent : null;
  $("#panel-actions").replaceChildren(...(main ? [button(main.label, main.run, "main")] : []), ...others.filter(Boolean).map((item) => button(item.label, item.run, "link")));
  if (had) ([...$("#panel-actions").children].find((one) => one.textContent === had) ?? $("#panel-close")).focus({ preventScroll: true });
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

// ---- Today ----

/** Only what is recorded: what was marked paid, and what was handed over. */
function drawToday() {
  const { orders, today } = data, text = typed("#search-today");
  const all = orders.filter((o) => o.state === "completed"), owing = unpaid(orders).length;
  const list = all.filter((o) => matches(o, text)).sort((a, b) => b.closed_at - a.closed_at);
  $("#received").textContent = money(today.received);
  $("#today-words").replaceChildren(...(today.orders ? [`Your ${count(today.orders, "order")} today ${today.orders === 1 ? "comes" : "come"} to ${money(sum(orders.filter((o) => isToday(o.created_at))))}. `] : ["No orders came in today yet. "]),
    ...(owing ? [h("strong", { textContent: `${money(today.unpaid)} is not paid yet` }), `, from ${count(owing, "order")}. `] : []),
    `You have printed ${count(today.printed, "page")}.`);
  const bar = $("#today-bar"), whole = today.received + today.unpaid;
  bar.hidden = $("#today-ends").hidden = !whole;
  bar.max = whole || 1;
  bar.value = today.received;
  $("#today-ends").firstChild.textContent = `${money(today.received)} received`;
  $("#today-ends").lastChild.textContent = `${money(today.unpaid)} not paid yet`;
  $("#handed-title").textContent = all.length ? `Handed over today, ${money(sum(all))}` : "Handed over today";
  $("#handed").hidden = !list.length;
  $("#view-today .search").hidden = !all.length;
  $("#handed-none").textContent = list.length ? "" : all.length ? "No handed-over order matches your search." : "Nothing is handed over yet today. Orders come here when you press “Hand over”.";
  sync($("#handed tbody"), list, (o) => h("tr", { onclick: (event) => { if (!event.target.closest("button")) openPanel(o.id); } },
    h("td", {}, sheets(o, 4)), h("td", {}, nameButton(o), h("p", { className: "soft", textContent: `Order ${o.id}` })),
    h("td", {}, pagesAndFile(o)), h("td", { textContent: clock(o.closed_at) }), h("td", { textContent: money(o.total) })));
  const inShop = sum(orders.filter((o) => o.state !== "completed" && o.paid_at && isToday(o.paid_at)));
  $("#still-here").textContent = inShop ? `${all.length ? "Another " : ""}${money(inShop)} came from paid orders that are still in the shop.` : "";
}
$("#search-today").oninput = () => { if (data) { drawToday(); markOpen(); } };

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
    ...(f.paper.value === "own" ? { otherPaper: ownPaper } : f.paper.value && { paperId: Number(f.paper.value) }),
  };
};

let ownPaper = null; // typed for this order only
let paperWas = ""; // to go back to when "Other paper" is closed
/** Keeps the chosen paper, also when the shop has removed it: the server then says so. It never changes by itself. */
function fillPapers(chosen = orderForm.elements.paper.value) {
  const select = orderForm.elements.paper, papers = data?.papers ?? [], gone = papers.find((p) => String(p.id) === chosen);
  const known = !chosen || chosen === "own" || gone?.available;
  select.replaceChildren(...[["", "Normal A4"], ...papers.filter((p) => p.available).map((p) => [p.id, p.words]),
    !known && [chosen, `${gone?.words ?? "Paper"} (not available now)`], ownPaper && ["own", `${ownPaper.name}, ${ownPaper.size}`], ["new", "Other paper…"]]
    .filter(Boolean).map(([value, textContent]) => h("option", { value, textContent })));
  select.value = paperWas = chosen;
}
orderForm.elements.paper.onchange = (event) => {
  if (event.target.value !== "new") { paperWas = event.target.value; return; }
  event.target.value = paperWas; // until the other paper is typed
  updateQuote();
  openPaper(null, { title: "Other paper, for this order only", save: "Use this paper", own: true, values: ownPaper ?? { size: "A4" } }, async (paper) => {
    ownPaper = paper;
    fillPapers("own");
    updateQuote();
  });
};
const orderError = (text) => { orderForm.querySelector(".error").textContent = text; };
function fileStatus(title, text) {
  $("#file-title").textContent = title;
  $("#file-status").textContent = text;
  $("#drop span").textContent = file ? "Choose another file" : "Choose a file";
  $(".order-pages").classList.toggle("none", !file);
}
const chooseFile = ["Choose the student’s file", "Or drop it here. PDF, Word, JPG or PNG, up to 25 MB."];

function clearOrder() {
  file = null;
  uploadNumber++;
  quoteNumber++;
  $("#previews").replaceChildren();
  $("#choices").disabled = $("#save-order").disabled = $("#paid-order").disabled = true;
  $("#quote").textContent = $("#quote-total").textContent = "";
  orderError("");
  fileStatus(...chooseFile);
}
/** What is typed stays when another page is opened, until it is saved or closed. */
function leaveOrder() { orderForm.reset(); ownPaper = null; fillPapers(""); clearOrder(); location.hash = "orders"; }
$("#close-order").onclick = leaveOrder;
clearOrder();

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
    fileStatus(file.name, "Tap a page to print it in colour. Tap again for black and white.");
    $("#choices").disabled = false;
    $("#previews").replaceChildren(...Array.from({ length: file.pageCount }, (_, i) => previewPage(i + 1)));
    updateQuote();
    orderForm.elements.customer.focus({ preventScroll: true });
  } catch (error) {
    if (mine !== uploadNumber) return;
    fileStatus(...chooseFile);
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
  }, picture(file.id, page, true), h("span"));
}

async function updateQuote() {
  if (!file) return;
  const mine = ++quoteNumber;
  const pagesText = orderForm.elements.pages.value.trim();
  const selected = pageSet(pagesText || `1-${file.pageCount}`, file.pageCount), colour = pageSet(orderForm.elements.colourPages.value, file.pageCount);
  [...$("#previews").children].forEach((button, i) => {
    const page = i + 1, isColour = colour.has(page);
    button.className = !selected.has(page) ? "off bw" : isColour ? "ink" : "bw";
    button.setAttribute("aria-pressed", isColour);
    button.setAttribute("aria-label", `Page ${page} in colour${selected.has(page) ? "" : ", not printed"}`);
    button.lastChild.textContent = !selected.has(page) ? `${page}, not printed` : isColour ? `${page}, colour` : page;
  });
  try {
    const q = await api("POST", "/api/quote", choices());
    if (mine !== quoteNumber) return;
    orderError("");
    $("#quote-total").textContent = money(q.total);
    quoted = q.total;
    // A trusted student's order prints now anyway, so there is only one button.
    $("#paid-order").hidden = q.printsNow;
    $("#save-order").textContent = q.printsNow ? "Print now, pay later" : "Add order";
    $("#save-order").className = q.printsNow ? "main" : "";
    const { copies } = choices();
    $("#quote").replaceChildren(`${[q.bwCount && `${q.bwCount / copies} black and white`, q.colourCount && `${q.colourCount / copies} colour`].filter(Boolean).join(", ")}. ${count(copies, "copy", "copies")}.`,
      h("span", { textContent: q.printsNow ? "Prints now, pays at collection." : q.trusted ? `Above the ${money(data.settings.trusted_limit)} limit, so it must be paid first.` : "Prints after payment." }));
    $("#save-order").disabled = $("#paid-order").disabled = false;
  } catch (problem) {
    if (mine !== quoteNumber) return;
    $("#quote").textContent = $("#quote-total").textContent = "";
    orderError(problem.message);
    $("#save-order").disabled = $("#paid-order").disabled = true;
  }
}
$("#choices").oninput = updateQuote;

let quoted = null; // the price on the screen
async function addOrder(paid) {
  if (!file || $("#save-order").disabled || !orderForm.reportValidity()) return;
  $("#save-order").disabled = $("#paid-order").disabled = true;
  try {
    const order = await api("POST", "/api/orders", { ...choices(), ...(paid && { paid: true, total: quoted }) });
    leaveOrder();
    await refresh();
    const now = data.orders.find((o) => o.id === order.id) ?? order;
    toast(now.state === "waiting" ? `Added: order ${order.id}${order.customer && ` for ${order.customer}`}, ${money(order.total)}` : printing(paid ? "Paid and printing" : "Printing", paid ? "Paid" : "Added")(now));
  } catch (error) {
    if (error.status) await updateQuote(); // the price or the paper may have changed
    else $("#save-order").disabled = $("#paid-order").disabled = false; // no answer: the same button can be pressed again
    orderError(error.message);
  }
}
/* The Enter key only adds the order. Taking money needs a press on its own button. */
orderForm.onsubmit = (event) => { event.preventDefault(); addOrder(false); };
$("#paid-order").onclick = () => addOrder(true);

/* A file can be dropped anywhere on these two pages. Without this, the browser would leave the dashboard to show it. */
const filePickers = "#chat-file, #set-qr";
addEventListener("dragover", (event) => { if (event.dataTransfer.types.includes("Files") && !event.target.closest?.(filePickers)) event.preventDefault(); });
addEventListener("drop", (event) => {
  if (!event.dataTransfer.files.length || event.target.closest?.(filePickers)) return;
  event.preventDefault();
  if (!["add", "orders"].includes(view) || $("dialog[open]")) return;
  const one = new DataTransfer();
  one.items.add(event.dataTransfer.files[0]);
  $("#file").files = one.files;
  location.hash = "add";
  $("#file").dispatchEvent(new Event("change"));
});

// ---- One paper: for the shop, or for one order ----

const paperDialog = $("#paper-dialog"), paperForm = $("#paper-dialog form");
let savePaper = null, paperId = null;
/** With own, it is only for one order: one price, and no rules for the printer. */
function openPaper(id, { title, save, own = false, values }, run) {
  const f = paperForm.elements;
  $("#paper-title").textContent = title;
  $("#paper-save").textContent = save;
  $("#paper-remove").hidden = id === null;
  for (const [part, shown] of [["#paper-prices", !own], ["#paper-rules", !own], ["#paper-one-price", own]]) {
    $(part).hidden = !shown;
    for (const input of $(part).querySelectorAll("input, select")) input.disabled = !shown;
  }
  f.name.value = values.name ?? "";
  f.size.value = values.size ?? "A4";
  for (const price of ["bwPrice", "colourPrice", "price"]) f[price].value = values[price] ?? "";
  f.colourPrinter.value = values.colourPrinter ? "1" : "";
  f.twoSided.checked = !!values.twoSided;
  f.available.checked = values.available ?? true;
  paperForm.querySelector(".error").textContent = "";
  [savePaper, paperId] = [run, id];
  paperDialog.showModal();
  (f.name.value ? own ? f.price : f.bwPrice : f.name).focus();
}
async function paperAction(work) {
  try { await work(); paperDialog.close(); } catch (error) { paperForm.querySelector(".error").textContent = error.message; }
}
paperForm.onsubmit = (event) => {
  event.preventDefault();
  const f = paperForm.elements, number = (input) => (input.value === "" ? null : Number(input.value));
  paperAction(() => savePaper(f.price.disabled
    ? { name: f.name.value, size: f.size.value, bwPrice: number(f.bwPrice), colourPrice: number(f.colourPrice), colourPrinter: !!f.colourPrinter.value, twoSided: f.twoSided.checked, available: f.available.checked }
    : { name: f.name.value.trim(), size: f.size.value, price: number(f.price) }));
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
  $("#chat-start-help").textContent = "A test chat. WhatsApp is not connected yet. Say who the student is, then send a file.";
  $("#chat-file").hidden = false;
  for (const input of chatStart.querySelectorAll("input")) input.disabled = false;
  chatLog.replaceChildren(h("p", { className: "empty", textContent: "Send a PDF, Word file or photo, as a student would. The shop answers with choices to tap. After “Customize”, type what you want, for example “front page colour, rest black”." }));
  showChoice(null);
}
$("#chat-again").onclick = () => { newChat(); $("#chat-text").focus(); };

/** What the server says it understood so far. Nothing here is guessed on this screen. */
function showChoice(c) {
  const box = $("#understood");
  if (!c) return box.replaceChildren(h("p", { className: "soft", textContent: "The pages and the price show here when the shop has read a file." }));
  const open = pageSet(c.open).size, all = pageSet([c.colour, c.bw, c.open].filter(Boolean).join(","));
  const key = [c.fileId, c.colour, c.bw, c.open].join("/");
  // The same pages keep their pictures, so the scroll position stays.
  const pages = box.key === key ? box.querySelector(".figures") : c.fileId && figures(c.fileId, all, c.colour);
  box.key = key;
  box.replaceChildren(...[
    pages,
    open > 0 && h("p", { className: "soft", textContent: "Colour or black and white is not chosen yet." }),
    c.price && rows(colourRow(c.price.colourCount, c.price.colour), bwRow(c.price.bwCount, c.price.bw), [copyWords(c.copies, c.twoSided), money(c.price.total), "total"], c.paper && ["Paper", c.paper]),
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
  const message = h("div", { className: `bubble ${who}`, title: clock(at) }, ...content, h("time", { textContent: clock(at) }));
  chatLog.append(message);
  toEnd();
  return message;
}
/** A tapped choice is marked where it was tapped. An older one, or one from a list, shows as a message. */
function addTap(text, at) {
  const tapped = [...chatLog.querySelectorAll(".choices:not(.old) button")].find((one) => one.textContent === text);
  if (tapped) tapped.classList.add("picked"); else addMessage("student", at, say(text));
}
/** The total stands out, as in the approved design. */
const say = (text) => h("p", {}, ...text.split(/^(Total: .*)$/m).map((part, i) => (i % 2 ? h("strong", { textContent: part }) : part)));

function showReplies(replies, tapped = false, at = Date.now()) {
  for (const reply of replies) {
    for (const old of chatLog.querySelectorAll(".choices")) old.classList.add("old");
    addMessage("shop", at, say(reply.text), reply.showQr && h("img", { src: `/api/qr?${Date.now()}`, alt: "UPI QR code of the shop", onload: toEnd }));
    // Old buttons stay, as they do on a phone. The server ignores them safely.
    const send = (choice) => sendChat({ button: choice.id }, choice.title);
    const choices = h("div", { className: "choices" }, ...reply.buttons.map((b) => button(b.title, () => send(b))));
    if (reply.list) { // as in WhatsApp: one button that opens the rows
      const open = h("button", { type: "button", onclick: () => showMenu(open, reply.list.rows.map((row) => ({ label: row.title, note: row.description, run: () => send(row) }))) }, reply.list.button);
      open.setAttribute("aria-haspopup", "menu");
      choices.append(open);
    }
    if (choices.children.length) chatLog.append(choices);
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
  $("#chat-start-help").textContent = `A test chat, as “${chatStart.elements.customer.value}”. WhatsApp is not connected yet. An order confirmed here is a real order.`;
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
    else if (body.tapped) addTap(body.text, at);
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
  if ("button" in body) addTap(shown, Date.now()); else addMessage("student", Date.now(), say(shown));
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
  $("#settings-state").textContent = value ? "Not saved yet" : note || "Everything is saved";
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
  showAnswers();
}

/** The printer list may come later than the page. It keeps what is chosen. */
function fillPrinters(fresh = false) {
  const { settings: s, agent } = data, f = settingsForm.elements;
  const text = JSON.stringify([agent.connected, agent.printers, s.bw_printer, s.colour_printer]);
  if (text === printersText) return;
  printersText = text;
  $("#printer-help").textContent = agent.connected ? "Orders go to the right one by themselves." : "Start the print program to see the printers of this computer.";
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
const paperValues = (p) => ({ name: p.name, size: p.size, bwPrice: p.bw_price / 100, colourPrice: p.colour_price / 100, colourPrinter: !!p.colour_printer, twoSided: !!p.two_sided, available: !!p.available });
/** Only names and sizes. The shopkeeper types the prices. */
const starters = [{ name: "A3", size: "A3" }, { name: "Glossy photo paper", size: "A4" }, { name: "Bond paper", size: "A4" }, { name: "Thick card", size: "A4" }];
function drawPapers() {
  const { papers } = data;
  sync($("#papers"), papers, (p) => {
    const available = h("input", { type: "checkbox", checked: !!p.available, onchange: async () => {
      try { await api("PUT", `/api/papers/${p.id}`, { ...paperValues(p), available: available.checked }); toast(`${p.name} is ${available.checked ? "available" : "not available"} now`); }
      catch (error) { available.checked = !available.checked; toast(error.message); }
      refresh();
    } });
    const edit = button("Edit", () => openPaper(p.id, { title: p.name, save: "Save paper", values: paperValues(p) }, async (values) => { await api("PUT", `/api/papers/${p.id}`, values); await refresh(); }));
    edit.setAttribute("aria-label", `Edit ${p.name}`);
    return h("li", {}, h("div", {}, h("strong", { textContent: p.words }),
      h("p", { className: "soft", textContent: [`${money(p.bw_price)} black and white, ${money(p.colour_price)} colour`, p.colour_printer && "colour printer only", !p.two_sided && "one side only"].filter(Boolean).join(", ") })),
    h("label", { className: "check" }, available, h("span", { textContent: "Available now" })), edit);
  });
  const add = (values) => openPaper(null, { title: "Add a paper", save: "Add paper", values }, async (typed) => { await api("POST", "/api/papers", typed); await refresh(); });
  const full = papers.length >= 8, left = starters.filter((one) => !papers.some((p) => p.name.toLowerCase() === one.name.toLowerCase()));
  $("#paper-add-title").textContent = full ? "You have 8 papers. Remove one to add another." : "Add a paper";
  const key = JSON.stringify([full, left]);
  if ($("#paper-add").key === key) return;
  $("#paper-add").key = key;
  $("#paper-add").replaceChildren(...(full ? [] : [...left.map((one) => button(one.name, () => add(one))), button("Another paper", () => add({}))]));
}
$("#paper-remove").onclick = () => {
  const name = $("#paper-title").textContent;
  paperAction(async () => { await api("DELETE", `/api/papers/${paperId}`); await refresh(); toast(`Removed: ${name}. Orders that use it do not change.`); });
};
settingsForm.oninput = (event) => {
  if (event.target.closest("#set-papers")) return; // these are saved at once
  if (event.target.name === "theme") return theme.set(event.target.value); // not a shop setting
  if (event.target.id === "qr-file") $("#qr-picked").textContent = event.target.files[0] ? `${event.target.files[0].name}. Press “Save settings” to use it.` : "";
  setChanged(true);
  showAnswers();
  settingsError("");
  if (data) printerHints();
};
for (const choice of settingsForm.querySelectorAll("[name=theme]")) choice.checked = choice.value === theme.get();
$("#undo-settings").onclick = fillSettings;

const typedSettings = () => {
  const f = settingsForm.elements;
  return {
    name: f.name.value, phone: f.phone.value, hours: f.hours.value, address: f.address.value,
    bwPrice: Number(f.bwPrice.value), colourPrice: Number(f.colourPrice.value), trustedLimit: Number(f.trustedLimit.value),
    bwPrinter: f.bwPrinter.value, bwTwoSided: f.bwTwoSided.checked, colourPrinter: f.colourPrinter.value, colourTwoSided: f.colourTwoSided.checked,
  };
};
let answersNumber = 0;
/** The server writes the answers, so they are the same as in a chat. */
async function showAnswers() {
  const mine = ++answersNumber, { bwPrice, colourPrice } = settingsForm.elements;
  if (!bwPrice.validity.valid || !colourPrice.validity.valid) return; // half-typed: the last answers stay
  let answers;
  try { answers = await api("POST", "/api/settings/preview", typedSettings()); } catch { return; }
  if (mine !== answersNumber) return;
  $("#answers").replaceChildren(...answers.flatMap(({ question, answer }) => [
    h("p", { className: "bubble student", textContent: question }), h("p", { className: "bubble", textContent: answer })]));
}

settingsForm.onsubmit = async (event) => {
  event.preventDefault();
  try {
    await api("PUT", "/api/settings", typedSettings());
    if ($("#qr-file").files[0]) await api("PUT", "/api/qr", $("#qr-file").files[0]);
    setChanged(false);
    await refresh();
    fillSettings();
    setChanged(false, "Saved");
  } catch (error) { settingsError(error.message); }
};

// ---- Moving around ----

let view = "orders";
function route() {
  const [asked, part] = location.hash.slice(1).split("-"), before = view;
  view = ["orders", "today", "add", "messages", "settings"].includes(asked) ? asked : "orders";
  document.body.dataset.view = view;
  for (const section of document.querySelectorAll(".view")) section.hidden = section.id !== `view-${view}`;
  for (const link of document.querySelectorAll("#side a")) {
    if (link.hash === `#${view === "add" ? "orders" : view}`) { link.setAttribute("aria-current", "page"); if (narrow.matches) link.scrollIntoView({ block: "nearest", inline: "nearest" }); }
    else link.removeAttribute("aria-current");
  }
  if (view !== before && narrow.matches) scrollTo(0, 0);
  if (openId !== null && ["orders", "today"].includes(view) && view !== openView) closePanel();
  if (view === "add") (file ? orderForm.elements.customer : $("#file")).focus({ preventScroll: true });
  if (before === "add" && view === "orders") $("#add").focus({ preventScroll: true }); // ready for the next customer
  if (view === "settings" && !changed) fillSettings();
  if (view === "settings" && part) {
    const group = $(`#set-${part}`);
    group?.scrollIntoView({ block: "nearest" });
    group?.querySelector("select, input")?.focus({ preventScroll: true });
  }
  if (view === "messages") { toEnd(); if (!narrow.matches) $("#chat-text").focus(); } // a message may have come while it was hidden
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
