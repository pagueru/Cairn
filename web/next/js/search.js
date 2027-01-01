// The header search: one box over lists, map points, the bag and the player's notes.
import { el } from "./dom.js";
import { t, fold, ICONS, ICON_DOT } from "./legacy.js";
import { completable, pinSvg, setIcons } from "./map/pins.js";
import { searchEntities } from "./search-data.js";

const TYPES = { entry: "entry", marker: "point", item: "item" };

export function mount(root, ctx) {
  const { store } = ctx;
  setIcons(ICONS, ICON_DOT);
  let source = null; // the ctx.entities `all` was taken from
  let around = new Map(); // entity key -> its list, section and category names, English too
  let all = [];
  let results = [];
  let chosen = 0;

  const list = el("ul", { id: "search-results", role: "listbox", "aria-label": t("Search results"), hidden: true });
  const empty = el("p", { class: "search-empty muted", role: "status", hidden: true });
  const input = el("input", {
    id: "search", type: "search", role: "combobox", autocomplete: "off", spellcheck: "false",
    "aria-controls": "search-results", "aria-expanded": "false", "aria-autocomplete": "list",
    "aria-label": t("Search animals, items, missions or places"),
    placeholder: t("Search animals, items, missions or places"),
    oninput: () => { chosen = 0; search(); },
    onblur: close,
    onkeydown: keydown,
  });
  root.append(input, list, empty);

  function category(entity) {
    const { view } = store.get();
    const marker = view.markers.find((m) => m.key === entity.markers[0]);
    return marker && view.categories.find((c) => c.id === marker.category);
  }

  function groupNames() {
    const { view, inventory } = store.get();
    const names = (...things) => things.flatMap((thing) => (thing ? [thing.name, thing.en?.name] : []));
    const out = new Map();
    for (const list of view.checklists) {
      for (const section of list.sections) {
        if (section.hidden) continue;
        for (const item of section.items) if (item.key) out.set(item.key, names(list, section));
      }
    }
    const categories = new Map(view.categories.map((c) => [c.id, c]));
    for (const marker of view.markers) out.set(marker.key, names(categories.get(marker.category)));
    for (const group of inventory?.groups ?? []) {
      const title = typeof group.name === "string" ? [group.name] : Object.values(group.name ?? {});
      for (const row of group.rows) out.set(`item:${row.id}`, title);
    }
    return out;
  }

  // The stretch of the note around a word, when the names alone did not find the thing.
  function excerpt(entity) {
    const words = fold(input.value).split(/\s+/).filter(Boolean);
    const named = fold(`${entity.name} ${entity.english || ""}`);
    if (!entity.note || words.every((word) => named.includes(word))) return null;
    const note = entity.note.normalize("NFC");
    const at = words.map((word) => fold(note).indexOf(word)).find((i) => i >= 0);
    if (at === undefined) return null;
    const from = Math.max(0, at - 20);
    return `${from ? "…" : ""}${note.slice(from, at + 60)}${note.length > at + 60 ? "…" : ""}`;
  }

  function art(entity, cat) {
    if (entity.icon) return el("img", { class: "icon", src: entity.icon, alt: "" });
    const node = el("span", { class: "search-pin" });
    if (cat) node.innerHTML = pinSvg(cat, entity.done, store.get().view.icons); // escaped URL, no pack text
    return node;
  }

  function state(entity, cat) {
    const parts = [];
    if (entity.kind === "entry" || (entity.kind === "marker" && cat && completable(cat))) {
      parts.push(entity.done ? t("done") : t("missing"));
    }
    if (entity.item?.qty > 0) parts.push(t("you have {n}", { n: entity.item.qty }));
    return parts.join(" · ");
  }

  function close() {
    list.hidden = true;
    empty.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  }

  function choose(index) {
    chosen = (index + results.length) % results.length;
    [...list.children].slice(0, results.length).forEach((option, i) => option.setAttribute("aria-selected", String(i === chosen)));
    const option = list.children[chosen];
    input.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({ block: "nearest" });
  }

  function open(entity) {
    close();
    if (ctx.openPanel({ type: TYPES[entity.kind], key: entity.key }, input) === false) return;
    input.value = "";
    chosen = 0;
    document.querySelector("#panel .panel-sheet h2")?.focus({ preventScroll: true });
  }

  function search() {
    if (source !== ctx.entities) {
      source = ctx.entities;
      all = source.all();
      around = groupNames();
    }
    results = searchEntities(all, input.value, fold, (entity) => around.get(entity.key) ?? [entity.group]);
    list.replaceChildren(...results.map((entity, i) => {
      const cat = category(entity);
      return el("li", {
        id: `search-result-${i}`, role: "option", class: "row",
        onmousedown: (e) => e.preventDefault(), // the box keeps the focus until the click lands
        onclick: () => open(entity),
      },
      art(entity, cat),
      el("span", { class: "search-name" }, el("span", {}, entity.name), // A list entry and a map point can be named alike and hold separate marks.
        el("span", { class: "muted" }, entity.kind === "marker" ? t("{group} · map point", { group: entity.group }) : entity.group),
        excerpt(entity) ? el("span", { class: "muted search-note" }, excerpt(entity)) : null),
      el("span", { class: "muted" }, state(entity, cat)));
    }));
    const more = (results.total ?? 0) - results.length;
    if (more > 0) {
      list.append(el("li", { role: "presentation", class: "search-empty muted", onmousedown: (e) => e.preventDefault() },
        t("{n} more: type more of the name", { n: more })));
    }
    list.hidden = !results.length;
    empty.hidden = Boolean(results.length) || !input.value.trim();
    empty.textContent = empty.hidden ? "" : t("Nothing found");
    input.setAttribute("aria-expanded", String(results.length > 0));
    if (results.length) choose(chosen); else input.removeAttribute("aria-activedescendant");
  }

  function keydown(e) {
    const shown = !list.hidden || !empty.hidden;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (list.hidden) search();
      else choose(chosen + (e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Enter" && !list.hidden) {
      e.preventDefault();
      open(results[chosen]);
    } else if (e.key === "Escape" && (shown || store.get().panel || input.value)) {
      e.preventDefault(); // one thing at a time: the results, then the panel, then the text
      if (shown) close();
      else if (store.get().panel) ctx.closePanel();
      else input.value = "";
    }
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || document.querySelector("dialog[open]")) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
    e.preventDefault();
    input.focus();
    input.select();
  });
}
