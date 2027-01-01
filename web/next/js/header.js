// The top bar: app name, the screens that exist, save and progress status.
import { t } from "./legacy.js";

function node(tag, attrs = {}, text = "") {
  const out = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) out.setAttribute(name, value);
  out.textContent = text;
  return out;
}

export function mount(root, ctx) {
  const nav = node("nav");
  let tabs = [];
  function renderTabs({ screens }) {
    tabs = screens.map(({ id, label }) => {
      const tab = node("button", { type: "button" }, label);
      tab.addEventListener("click", () => ctx.go(id));
      return [id, tab];
    });
    nav.replaceChildren(...tabs.map(([, tab]) => tab));
  }
  const saveStatus = node("div", { id: "save-status" });
  const progress = node("div", { id: "progress" });
  root.replaceChildren(
    node("strong", { class: "brand" }, "Cairn"),
    nav,
    node("div", { id: "search-slot" }),
    saveStatus,
    progress,
    node("a", { class: "link", href: "/" }, t("Current interface")),
    node("div", { id: "settings-slot" }),
  );

  function render({ screen, save, inventory, summary, language }) {
    for (const [id, tab] of tabs) {
      if (id === screen) tab.setAttribute("aria-current", "page"); else tab.removeAttribute("aria-current");
    }
    // When the game wrote the save, if its reader knows; else when it was read.
    const at = inventory?.saved_at || save?.last_import?.at;
    saveStatus.textContent = at
      ? t("Save of {date}", { date: new Date(at).toLocaleString(language || undefined, { dateStyle: "medium", timeStyle: "short" }) })
      : "";
    progress.textContent = summary
      ? t("{done} of {total} ({percent}%)", { done: summary.done, total: summary.total, percent: Math.floor(summary.total ? (100 * summary.done) / summary.total : 0) })
      : "";
  }
  renderTabs(ctx.store.get());
  render(ctx.store.get());
  ctx.store.subscribe(["screens"], (state) => { renderTabs(state); render(state); });
  ctx.store.subscribe(["screen", "save", "inventory", "summary", "language"], render);
}
