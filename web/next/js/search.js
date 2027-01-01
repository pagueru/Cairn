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

  function art(entity, cat) {
    if (entity.icon) return el("img", { class: "icon", src: entity.icon, alt: "" });
    const node = el("span", { class: "search-pin" });
    if (cat) node.innerHTML = pinSvg(cat, entity.done); // fixed markup and a checked colour, no pack text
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
    [...list.children].forEach((option, i) => option.setAttribute("aria-selected", String(i === chosen)));
    const option = list.children[chosen];
    input.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({ block: "nearest" });
  }

  function open(entity) {
    close();
    ctx.openPanel({ type: TYPES[entity.kind], key: entity.key }, input);
  }

  function search() {
    if (source !== ctx.entities) {
      source = ctx.entities;
      all = source.all();
    }
    results = searchEntities(all, input.value, fold);
    list.replaceChildren(...results.map((entity, i) => {
      const cat = category(entity);
      return el("li", {
        id: `search-result-${i}`, role: "option", class: "row",
        onmousedown: (e) => e.preventDefault(), // the box keeps the focus until the click lands
        onclick: () => open(entity),
      },
      art(entity, cat),
      el("span", { class: "search-name" }, el("span", {}, entity.name), el("span", { class: "muted" }, entity.group)),
      el("span", { class: "muted" }, state(entity, cat)));
    }));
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
