// One category's things beside the map. It shares #panel with the sheet and draws only its own child.
import { el } from "./dom.js";
import { t } from "./legacy.js";
import { completable } from "./map/pins.js";

// Where the list was when the player left it for one of its things, `key`.
export const listReturn = { panel: null, scrollTop: 0, key: null };

// Only the sheet the list itself opened offers the way back.
export function cameFromList({ panel }) {
  return Boolean(panel && listReturn.panel && panel.key === listReturn.key);
}

export function backToList(ctx) {
  if (!listReturn.panel) return;
  const root = document.querySelector("#panel");
  ctx.openPanel(listReturn.panel, root);
  root.scrollTop = listReturn.scrollTop;
}

// The server's { done, total } of a category that can be completed.
export function serverCount(summary, category) {
  const stat = category.list == null ? summary?.categories?.[category.id] : summary?.checklists?.[category.list];
  return stat ?? { done: 0, total: 0 };
}

export function mount(root, ctx) {
  const { store } = ctx;
  const section = el("section", { class: "panel-list" });
  let drawn = null; // category on screen

  function open(key, marker) {
    listReturn.panel = store.get().panel;
    listReturn.scrollTop = root.scrollTop;
    listReturn.key = marker ? marker.key : key;
    if (marker) ctx.focusMarker(marker.key);
    else ctx.openPanel({ type: "entry", key }, root);
  }

  // `key` is what gets ticked and what finds the pin.
  function row({ key, name, done, marker, check = true, sheet = true }) {
    const need = store.get().summary?.needs?.[key];
    const box = check ? el("input", {
      type: "checkbox", "data-focus": key, "aria-label": name,
      disabled: Boolean(need && need.have >= need.want), onchange: (e) => ctx.markDone(key, e.target.checked),
    }) : el("span");
    if (check) box.checked = done;
    return el("li", { class: done ? "list-row done" : "list-row" }, box, sheet
      ? el("button", { type: "button", "data-open": key, "data-focus": `open:${key}`, onclick: () => open(key, marker) }, name)
      : el("span", {}, name),
    need && need.want > 1
      ? el("span", { class: "muted" }, t("{have} of {want}", { have: Math.min(need.have, need.want), want: need.want }))
      : null);
  }

  function entries(list, { view, onlyMissing }) {
    const pins = new Map(view.markers.map((marker) => [marker.doneKey, marker]));
    return list.sections.map((part) => {
      if (part.hidden) {
        const values = { level: part.levelName, n: part.count };
        return el("div", { class: "list-closed" },
          el("span", { class: "muted" }, part.count === 1
            ? t("{level} · {n} item hidden", values) : t("{level} · {n} items hidden", values)),
          el("button", {
            type: "button", class: "btn", "data-focus": `reveal:${part.id}`,
            onclick: () => {
              if (confirm(t("Reveal everything up to {level}? This may show story spoilers.", { level: part.levelName }))) {
                ctx.setReveal(part.level);
              }
            },
          }, t("Reveal")));
      }
      const rows = part.items.filter((item) => !(onlyMissing && item.done)).map((item) => {
        if (item.hidden) return el("li", { class: "list-row muted" }, el("span"), t("Hidden until {level}", { level: item.levelName }));
        if (item.secret) return row({ key: item.key, name: t("Hidden achievement"), done: item.done, sheet: false });
        return row({ key: item.key, name: item.name, done: item.done, marker: pins.get(item.key) });
      });
      return rows.length ? [el("h3", {}, part.name), el("ul", {}, rows)] : null;
    });
  }

  function points(category, { view, onlyMissing }) {
    const check = completable(category);
    const rows = view.markers
      .filter((m) => m.category === category.id && !(check && onlyMissing && m.done))
      .map((m) => row({ key: m.doneKey, name: m.name, done: m.done, marker: m, check }));
    return rows.length ? el("ul", {}, rows) : null;
  }

  function draw() {
    const state = store.get();
    const { panel, view } = state;
    root.hidden = !panel;
    const category = panel?.type === "list" ? view.categories.find((c) => c.id === panel.category) : null;
    if (!category) {
      section.remove();
      drawn = null;
      return;
    }
    const active = section.contains(document.activeElement) ? document.activeElement : null;
    const boxes = () => [...section.querySelectorAll('input[type="checkbox"]')];
    const at = boxes().indexOf(active);
    const focus = active?.dataset.focus;
    const top = drawn === category.id ? root.scrollTop : 0;

    const list = view.checklists.find((l) => l.id === category.list);
    const body = [list ? entries(list, state) : points(category, state)].flat(2).filter(Boolean);
    const close = el("button", {
      type: "button", class: "close", "aria-label": t("Close"), "data-focus": "close",
      onclick: () => {
        ctx.closePanel();
        // The opener is gone if the sidebar was redrawn, or forgotten after a trip to the map.
        if (document.activeElement === document.body) {
          document.querySelector(`#filters [data-name="${CSS.escape(category.id)}"]`)?.focus();
        }
      },
    }, "×");
    // The sidebar also counts what has no pin here: in a closed region, or not placed yet.
    const { done, total } = completable(category) ? serverCount(state.summary, category) : { done: 0, total: 0 };
    const placed = view.markers.filter((m) => m.category === category.id).length;
    const empty = !list && total > placed && (state.onlyMissing ? total - done : total) > 0
      ? t("What is left is not on the map yet.") : t("Nothing left here.");
    section.replaceChildren(
      el("div", { class: "list-head" }, el("h2", {}, category.name), close),
      ...(body.length ? body : [el("p", { class: "muted" }, empty)]),
    );
    if (!section.isConnected) root.append(section);
    drawn = category.id;
    root.scrollTop = top;

    if (!active) return;
    // The same control, the box that took its place when the item left the list, or the close button.
    const same = section.querySelector(`[data-focus="${CSS.escape(focus)}"]:not(:disabled)`);
    const next = at < 0 ? null : boxes()[Math.min(at, boxes().length - 1)];
    (same || next || close).focus({ preventScroll: true });
  }

  draw();
  store.subscribe(["panel", "view", "onlyMissing", "summary"], draw);
}
