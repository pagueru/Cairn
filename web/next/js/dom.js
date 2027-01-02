// Small page helpers. Text always goes in as a text node, never as HTML.

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// A money row's quantity is in cents.
export const dollars = (cents, language) => new Intl.NumberFormat(language || "en", { style: "currency", currency: "USD" }).format(cents / 100);

export function safeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch (_) {
    return null;
  }
}

let noticeTimer = 0;

export function notify(text) {
  let box = document.getElementById("notice");
  if (!box) {
    box = el("div", { id: "notice", role: "status" });
  }
  // An open dialog covers the rest of the page, so the notice goes inside it, in its head if it has one.
  const dialog = document.querySelector("dialog[open]");
  (dialog?.querySelector(".dialog-head") || dialog || document.body).append(box);
  box.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { box.textContent = ""; }, 6000);
}
