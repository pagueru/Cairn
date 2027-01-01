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

export async function api(method, path, body) {
  const res = await fetch(path, {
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
