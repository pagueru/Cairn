import { el } from "./dom.js";
import { t } from "./legacy.js";

let signIn = () => {};

// For a request that does not go through api(): a file upload answered with 401.
export function askSignIn() {
  signIn();
}

// What to do when the server asks for sign-in.
export function onSignIn(fn) {
  signIn = fn;
}

const LOST = {
  login: () => t("Your login has expired. Reload the page to sign in again."),
  server: () => t("The server is not answering. Try again in a moment."),
  offline: () => t("This device is offline. Check your internet connection."),
};
let warning = null;

// The warning takes room from the page, and the map only measures itself again on a window resize.
const resized = () => window.dispatchEvent(new Event("resize"));

// In the page's own row; a modal dialog makes the page inert, so there it goes in the dialog's head.
function place(node) {
  const dialog = document.querySelector("dialog[open]");
  if (dialog) (dialog.querySelector(".dialog-head") || dialog).append(node);
  else document.getElementById("stage").before(node);
  resized();
  dialog?.addEventListener("close", () => { if (warning === node) place(node); }, { once: true });
}

function clearWarning() {
  if (!warning) return;
  warning.remove();
  warning = null;
  resized();
}

// Stays until a request gets through or it is closed; the page is never reloaded by itself.
function warn(why) {
  clearWarning();
  const button = why === "login"
    ? el("button", { type: "button", class: "btn main", onclick: () => location.reload() }, t("Reload page"))
    : el("button", { type: "button", class: "close", "aria-label": t("Close"), onclick: clearWarning }, "×");
  warning = el("div", { id: "connection", role: "alert" }, el("span", {}, LOST[why]()), button);
  place(warning);
}

const isPage = (res) => Boolean(res.headers.get("content-type")?.includes("text/html"));
// A login in front of the server (Cloudflare Access) answering in the server's place.
const isLogin = (res) => res.type === "opaqueredirect" || new URL(res.url).origin !== location.origin
  || (isPage(res) && (res.ok || res.status === 401 || res.status === 403));

// A redirect to another origin fails like a dead server does: asking again without following it tells.
async function whyFailed() {
  if (!navigator.onLine) return "offline";
  try {
    const res = await fetch("/api/config", { redirect: "manual", cache: "no-store" });
    return isLogin(res) ? "login" : "server";
  } catch (_) {
    return "server";
  }
}

// fetch() for the server's routes: says why when the server could not be reached.
export async function send(path, options) {
  let res = null;
  let why = null;
  try {
    res = await fetch(path, options);
    if (isLogin(res)) why = "login";
    // A proxy's own error page: the app's 502 and 503 are JSON.
    else if (res.status >= 502 && !res.headers.get("content-type")?.includes("json")) why = "server";
  } catch (_) {
    why = await whyFailed();
  }
  if (why) {
    warn(why);
    throw new Error(LOST[why]());
  }
  clearWarning();
  return res;
}

export async function api(method, path, body) {
  const res = await send(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    signIn();
    throw new Error(t("Please sign in."));
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
    } catch (_) { /* not JSON: a proxy's error page, say */ }
    throw new Error(detail || t("the server answered {status}", { status: res.status }));
  }
  return res.status === 204 ? null : res.json();
}
