const $ = (selector) => document.querySelector(selector);
const money = (paise) => "₹" + (paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: paise % 100 ? 2 : 0 });

/** Builds an element. Text is always set as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

async function api(method, path, body, headers = {}) {
  const isJson = body !== undefined && !(body instanceof Blob);
  let response;
  try {
    response = await fetch(path, { method, body: isJson ? JSON.stringify(body) : body, headers: isJson ? { "content-type": "application/json" } : headers });
  } catch { throw new Error("The server is not answering. Is it running?"); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? "Something went wrong. Try again");
  return result;
}

let data = null;
let lastText = "";
let actionError = "";

async function refresh() {
  try {
    const fresh = await api("GET", "/api/overview");
    const text = JSON.stringify(fresh);
    data = fresh;
    // Redraw only after a change, so a button never moves under the mouse.
    if (text !== lastText) { lastText = text; draw(); }
    showNotice();
  } catch (error) { showNotice(error.message); }
}

function showNotice(offline) {
  let message = offline || actionError, bad = true;
  if (!message && !data.agent.connected) message = "The print program is not running, so nothing will print. Run start.ps1.";
  if (!message && (!data.settings.bw_printer || !data.settings.colour_printer)) message = "Choose the printers in Settings.";
  if (!message && data.agent.testMode) { message = "Test mode: finished pages are saved to a folder. No paper is used."; bad = false; }
  const notice = $("#notice");
  notice.hidden = !message;
  notice.className = bad ? "bad" : "";
  if (notice.textContent !== message) notice.textContent = message;
}

function draw() {
  const { orders, today, settings } = data;
  document.title = $("#shop-name").textContent = settings.name;
  $("#numbers").replaceChildren(...[
    ["Received today", money(today.received)], ["Orders today", today.orders],
    ["Not paid yet", money(today.unpaid)], ["Pages printed today", today.printed],
  ].map(([label, value]) => h("div", {}, label, h("strong", { textContent: value }))));

  const words = $("#search").value.trim().toLowerCase();
  const found = orders.filter((o) => !words || [`#${o.id}`, o.customer, o.phone, o.file_name].some((v) => v.toLowerCase().includes(words)));
  $("#columns").replaceChildren(...[
    ["Waiting for payment", ["waiting"]], ["Printing", ["hold", "printing"]],
    ["Ready to collect", ["ready"]], ["Completed today", ["completed"]],
  ].map(([title, states]) => {
    const list = found.filter((o) => states.includes(o.state));
    if (states[0] === "completed") list.reverse(); // newest first
    return h("section", {}, h("h2", { textContent: `${title} (${list.length})` }),
      ...(list.length ? list.map(card) : [h("p", { className: "empty", textContent: words ? "Nothing found" : "No orders" })]));
  }));
}

function card(o) {
  const act = (label, action, options = {}) => h("button", {
    textContent: label, className: options.main ? "main" : "",
    onclick: async (event) => {
      if (options.ask && !confirm(options.ask)) return;
      event.target.disabled = true;
      actionError = "";
      try { await api("POST", `/api/orders/${o.id}/${action}`, options.body ?? {}); }
      catch (error) { actionError = error.message; event.target.disabled = false; }
      await refresh();
    },
  });
  const cancel = act("Cancel", "cancel", { ask: `Cancel order #${o.id}?${o.paid_at ? ` ${money(o.total)} was paid. Give it back to the student.` : ""}` });
  const buttons = {
    waiting: [act("Mark paid and print", "paid", { main: true }),
      data.settings.qr_type && h("button", { textContent: "Show QR", onclick: () => showQr(o) }), cancel],
    printing: o.at_printer ? [] : [cancel],
    hold: [act("Print again", "print-again", { main: true }), cancel],
    ready: [o.paid_at ? act("Handed over", "handed-over", { main: true })
      : act(`${money(o.total)} paid and handed over`, "handed-over", { main: true, body: { paid: true } }),
      act("Print again", "print-again", { ask: `Print order #${o.id} again? It uses paper again.` })],
    completed: [],
  }[o.state];
  return h("article", { className: o.state === "hold" ? "order held" : "order" },
    h("p", { className: "top" }, h("span", { textContent: `#${o.id} ${o.customer}` }), h("span", { textContent: money(o.total) })),
    o.phone && h("p", { className: "detail", textContent: o.phone }),
    h("p", { className: "detail", textContent: o.file_deleted ? "File deleted" : o.file_name }),
    h("p", { className: "detail", textContent: `Pages ${o.pages}${o.colour_pages ? `, colour ${o.colour_pages}` : ", black and white"}, ${o.copies} ${o.copies === 1 ? "copy" : "copies"}, ${o.two_sided ? "both sides" : "one side"}` }),
    h("p", { className: "detail", textContent: o.paid_at ? "Paid" : `Not paid${o.pay_by ? `, wants to pay ${o.pay_by === "upi" ? "by UPI" : "at the counter"}` : ""}` }),
    o.state === "hold" && h("p", { className: "problem", textContent: `On hold: ${o.problem}` }),
    buttons.some(Boolean) && h("div", { className: "actions" }, ...buttons));
}

function showQr(o) {
  $("#qr-title").textContent = `Order #${o.id}: pay ${money(o.total)}`;
  $("#qr-big").src = `/api/qr?${Date.now()}`;
  $("#qr-dialog").showModal();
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

function pageSet(text) {
  const pages = new Set();
  for (const part of text.split(",")) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (match) for (let p = +match[1]; p <= Math.min(+(match[2] ?? match[1]), file.pageCount); p++) pages.add(p);
  }
  return pages;
}

function clearOrder() {
  file = null;
  uploadNumber++;
  $("#previews").replaceChildren();
  $("#page-help").hidden = true;
  $("#choices").disabled = $("#save-order").disabled = true;
  $("#quote").textContent = $("#file-status").textContent = orderForm.querySelector(".error").textContent = "";
}

$("#add").onclick = () => { orderForm.reset(); clearOrder(); $("#order-dialog").showModal(); };

$("#file").onchange = async (event) => {
  clearOrder();
  const chosen = event.target.files[0];
  if (!chosen) return;
  const mine = uploadNumber;
  $("#file-status").textContent = "Opening the file…";
  try {
    const uploaded = await api("POST", "/api/files", chosen, { "x-file-name": encodeURIComponent(chosen.name), "content-type": "application/octet-stream" });
    if (mine !== uploadNumber) return; // another file was chosen meanwhile
    file = uploaded;
    $("#file-status").textContent = `${file.name}: ${file.pageCount} page${file.pageCount === 1 ? "" : "s"}`;
    $("#choices").disabled = false;
    $("#page-help").hidden = false;
    $("#previews").replaceChildren(...Array.from({ length: file.pageCount }, (_, i) => previewPage(i + 1)));
    updateQuote();
  } catch (error) {
    if (mine !== uploadNumber) return;
    $("#file-status").textContent = "";
    orderForm.querySelector(".error").textContent = error.message;
  }
};

function previewPage(page) {
  return h("button", {
    type: "button",
    onclick: () => {
      const colour = pageSet(orderForm.elements.colourPages.value);
      if (!colour.delete(page)) colour.add(page);
      orderForm.elements.colourPages.value = [...colour].sort((a, b) => a - b).join(",");
      updateQuote();
    },
  }, h("img", { loading: "lazy", alt: "", src: `/api/files/${file.id}/pages/${page}` }), h("span"));
}

async function updateQuote() {
  if (!file) return;
  const mine = ++quoteNumber;
  const pagesText = orderForm.elements.pages.value.trim();
  const selected = pageSet(pagesText || `1-${file.pageCount}`), colour = pageSet(orderForm.elements.colourPages.value);
  [...$("#previews").children].forEach((button, i) => {
    const page = i + 1, isColour = colour.has(page);
    button.className = !selected.has(page) ? "off bw" : isColour ? "colour" : "bw";
    button.setAttribute("aria-pressed", isColour);
    button.lastChild.textContent = !selected.has(page) ? `${page}: not printed` : `${page}: ${isColour ? "colour" : "black"}`;
  });
  const error = orderForm.querySelector(".error");
  try {
    const q = await api("POST", "/api/quote", choices());
    if (mine !== quoteNumber) return;
    error.textContent = "";
    $("#quote").textContent = `${money(q.total)}: ${q.bwCount} black and white × ${money(q.bwPrice)}, ${q.colourCount} colour × ${money(q.colourPrice)}. `
      + (q.printsNow ? "Prints now, pays at collection." : q.trusted ? `Above the ${money(data.settings.trusted_limit)} limit, so it must be paid first.` : "Prints after payment.");
    $("#save-order").disabled = false;
  } catch (problem) {
    if (mine !== quoteNumber) return;
    $("#quote").textContent = "";
    error.textContent = problem.message;
    $("#save-order").disabled = true;
  }
}
$("#choices").oninput = updateQuote;

orderForm.onsubmit = async (event) => {
  event.preventDefault();
  if (!file) return;
  $("#save-order").disabled = true;
  try {
    await api("POST", "/api/orders", choices());
    $("#order-dialog").close();
    refresh();
  } catch (error) {
    orderForm.querySelector(".error").textContent = error.message;
    $("#save-order").disabled = false;
  }
};

// ---- Try a student message ----
const chatStart = $("#chat-start");
const chatLog = $("#chat-log");
let chatId = null;
let chatBusy = false;

function openChat() {
  chatStart.reset();
  chatId = null;
  chatLog.replaceChildren();
  chatStart.hidden = false;
  $("#chat").hidden = true;
  for (const error of $("#chat-dialog").querySelectorAll(".error")) error.textContent = "";
}
$("#try-chat").onclick = () => { openChat(); $("#chat-dialog").showModal(); };
$("#chat-again").onclick = openChat;

function addMessage(who, text, ...more) {
  chatLog.append(h("div", { className: `message ${who}` }, h("p", { textContent: text }), ...more));
  chatLog.scrollTop = chatLog.scrollHeight;
}

function showReplies(replies) {
  for (const reply of replies) {
    const qr = reply.showQr && h("img", { src: `/api/qr?${Date.now()}`, alt: "UPI QR code of the shop", onload: () => { chatLog.scrollTop = chatLog.scrollHeight; } });
    // Old buttons stay, as they do on WhatsApp. The server ignores them safely.
    const buttons = reply.buttons.length && h("div", { className: "choices" }, ...reply.buttons.map((b) =>
      h("button", { type: "button", textContent: b.title, onclick: () => sendChat({ button: b.id }, b.title) })));
    addMessage("shop", reply.text, qr || null, buttons || null);
  }
}

async function sendChat(body, shown) {
  if (chatBusy) return;
  chatBusy = true;
  const error = $("#chat .error"), id = chatId;
  error.textContent = "";
  addMessage("student", shown);
  try {
    const { replies } = await api("POST", `/api/chats/${id}/messages`, body);
    if (id === chatId) showReplies(replies);
    refresh();
  } catch (problem) { error.textContent = problem.message; }
  finally { chatBusy = false; }
}

chatStart.onsubmit = async (event) => {
  event.preventDefault();
  const f = chatStart.elements, file = f.file.files[0], text = f.text.value.trim();
  const button = chatStart.querySelector("button.main"), error = chatStart.querySelector(".error");
  error.textContent = "";
  if (!file && !text) { error.textContent = "Choose a file or write a message"; return; }
  button.disabled = true;
  try {
    // With a file, its message goes along with it. Without one, the message comes first.
    const { id, replies } = await api("POST", "/api/chats", { customer: f.customer.value, phone: f.phone.value, trusted: f.trusted.checked, text: file ? "" : text });
    chatId = id;
    chatStart.hidden = true;
    $("#chat").hidden = false;
    $("#chat-file").hidden = false;
    if (file) sendFile(file, text);
    else { addMessage("student", text); showReplies(replies); }
    $("#chat-text").focus();
  } catch (problem) { error.textContent = problem.message; }
  button.disabled = false;
};

/** The student can go on typing while the file is being read. */
async function sendFile(file, text) {
  const id = chatId, picker = $("#chat-file");
  picker.hidden = true;
  addMessage("student", `📄 ${file.name}${text ? `\n${text}` : ""}`);
  try {
    const uploaded = await api("POST", "/api/files", file, { "x-file-name": encodeURIComponent(file.name), "content-type": "application/octet-stream" });
    const { replies } = await api("POST", `/api/chats/${id}/messages`, { fileId: uploaded.id, text });
    if (id === chatId) showReplies(replies);
  } catch (problem) {
    if (id !== chatId) return;
    addMessage("shop", `${problem.message}. Please send another file.`);
    picker.hidden = false;
  }
}
$("#chat-file input").onchange = (event) => {
  const file = event.target.files[0];
  event.target.value = "";
  if (file) sendFile(file, "");
};

$("#chat-form").onsubmit = (event) => {
  event.preventDefault();
  const text = $("#chat-text").value.trim();
  if (!text || chatBusy) return;
  $("#chat-text").value = "";
  sendChat({ text }, text);
};

// ---- Settings ----
const settingsForm = $("#settings-form");
$("#open-settings").onclick = () => {
  if (!data) return;
  settingsForm.reset();
  settingsForm.querySelector(".error").textContent = "";
  const s = data.settings, f = settingsForm.elements;
  f.name.value = s.name;
  f.bwPrice.value = s.bw_price / 100;
  f.colourPrice.value = s.colour_price / 100;
  f.trustedLimit.value = s.trusted_limit / 100;
  f.bwTwoSided.checked = !!s.bw_two_sided;
  f.colourTwoSided.checked = !!s.colour_two_sided;
  $("#printer-help").textContent = data.agent.connected
    ? "What Windows says about a printer can be wrong. Check it with a real print."
    : "Start the print program to see the printers of this computer.";
  for (const [select, current] of [[f.bwPrinter, s.bw_printer], [f.colourPrinter, s.colour_printer]]) {
    const options = data.agent.printers.map((p) => h("option", { value: p.name, textContent: `${p.name} (Windows says: colour ${p.colour}, both sides ${p.twoSided})` }));
    if (current && !data.agent.printers.some((p) => p.name === current)) options.push(h("option", { value: current, textContent: `${current} (not found now)` }));
    select.replaceChildren(h("option", { value: "", textContent: "Not chosen" }), ...options);
    select.value = current;
  }
  $("#qr-now").hidden = !s.qr_type;
  if (s.qr_type) $("#qr-now").src = `/api/qr?${Date.now()}`;
  $("#settings-dialog").showModal();
};

settingsForm.onsubmit = async (event) => {
  event.preventDefault();
  const f = settingsForm.elements;
  try {
    await api("PUT", "/api/settings", {
      name: f.name.value, bwPrice: Number(f.bwPrice.value), colourPrice: Number(f.colourPrice.value), trustedLimit: Number(f.trustedLimit.value),
      bwPrinter: f.bwPrinter.value, bwTwoSided: f.bwTwoSided.checked, colourPrinter: f.colourPrinter.value, colourTwoSided: f.colourTwoSided.checked,
    });
    if ($("#qr-file").files[0]) await api("PUT", "/api/qr", $("#qr-file").files[0]);
    $("#settings-dialog").close();
    refresh();
  } catch (error) { settingsForm.querySelector(".error").textContent = error.message; }
};

for (const button of document.querySelectorAll("[data-close]")) button.onclick = () => button.closest("dialog").close();
$("#search").oninput = () => data && draw();

(async function poll() {
  await refresh();
  setTimeout(poll, 2000);
})();
