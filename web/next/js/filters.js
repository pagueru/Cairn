// The map's sidebar: species on the map, what to show, and one switch per category.
import { el } from "./dom.js";
import { t, ICONS, ICON_DOT, whereAreas, whereDotCount, whereGroups, whereGroupShown, whereHidden } from "./legacy.js";
import { mount as mountList, serverCount } from "./list.js";
import { completable, pinSvg, setIcons } from "./map/pins.js";
import { loadPrefs } from "./prefs.js";

// What the row says: what is left, or the total, closed regions included.
function quantity({ view, summary, onlyMissing }, category) {
  if (!completable(category)) {
    return String(new Set(view.markers.filter((m) => m.category === category.id).map((m) => m.doneKey)).size);
  }
  const { done, total } = serverCount(summary, category);
  if (!onlyMissing) return String(total);
  return total && done >= total ? t("complete") : String(total - done);
}

function hint({ summary }, category) {
  return completable(category) ? t("{done} of {total}", serverCount(summary, category)) : null;
}

function segmented(options, current, pick) {
  return el("div", { class: "seg" }, options.map(([value, label, focus]) => el("button", {
    type: "button", "aria-pressed": String(value === current), "data-focus": focus, onclick: () => pick(value),
  }, label)));
}

export function mount(root, ctx) {
  const { store } = ctx;
  setIcons(ICONS, ICON_DOT);
  mountList(document.querySelector("#panel"), ctx);

  // A narrow window starts without the sidebar, and that is not saved as the player's choice.
  let narrow = !loadPrefs() && matchMedia("(max-width: 900px)").matches;
  const shown = () => !narrow && store.get().filtersOpen;
  const toggle = el("button", {
    type: "button", id: "filters-toggle", class: "btn", "aria-controls": "filters",
    onclick: () => {
      const open = !shown();
      narrow = false;
      store.set({ filtersOpen: open });
      showSidebar();
    },
  });
  document.querySelector("#map-tools").prepend(toggle);
  function showSidebar() {
    root.hidden = !shown();
    toggle.textContent = shown() ? t("Hide filters") : t("Show filters");
    toggle.setAttribute("aria-expanded", String(shown()));
  }

  const setLayers = (ids, on) => {
    const layers = new Set(store.get().layers);
    for (const id of ids) if (on) layers.add(id); else layers.delete(id);
    store.set({ layers });
  };

  // What the map draws of it: modes switched off and closed regions are left out.
  function spots(record) {
    if (record.loading || !record.points) return "…";
    const { species, speciesGroups, view } = store.get();
    const regions = view.closedAreas.filter((area) => area.map === record.map);
    const n = whereDotCount(record, whereHidden([...species.values()], speciesGroups), regions);
    if (!n && whereAreas(record, regions).length) return t("area only");
    return n === 1 ? t("{n} point", { n }) : t("{n} points", { n });
  }

  function speciesRow([key, species]) {
    const entry = `check:${key}`;
    const name = ctx.entities.get(entry)?.name ?? key;
    return el("li", { class: "species-row" },
      el("span", { class: "dot", style: `background:${species.colour}` }),
      el("button", {
        type: "button", class: "link", "data-focus": `species:${key}`,
        onclick: (e) => ctx.openPanel({ type: "entry", key: entry }, e.currentTarget),
      }, name),
      el("span", { class: "muted" }, spots(species)),
      el("button", {
        type: "button", class: "close", "aria-label": t("Turn off {name}", { name }),
        onclick: () => ctx.hideSpecies(key),
      }, "×"));
  }

  function speciesSection({ species, speciesMode, speciesGroups, areas }) {
    const search = document.querySelector("#search-slot input");
    if (!species.size && !search) return null;
    const groups = areas?.groups?.length ? areas.groups : whereGroups([...species.values()]);
    return el("section", { class: "filters-species" },
      el("div", { class: "filters-head" },
        el("h3", {}, t("Animals and plants")),
        species.size ? el("button", {
          type: "button", class: "link", onclick: () => [...species.keys()].forEach((key) => ctx.hideSpecies(key)),
        }, t("Clear")) : null),
      el("ul", {}, [...species].map(speciesRow)),
      search ? el("button", { type: "button", class: "btn", onclick: () => search.focus() },
        species.size ? t("Show another") : t("Choose what to look for")) : null,
      species.size ? segmented([["points", t("Points"), "mode:points"], ["heat", t("Heat map"), "mode:heat"]],
        speciesMode, (mode) => store.set({ speciesMode: mode })) : null,
      species.size ? groups.map((group) => {
        const box = el("input", { type: "checkbox", "data-focus": `group:${group.id}` });
        box.checked = whereGroupShown(group.id, group.on, speciesGroups);
        box.addEventListener("change", () => store.set({
          speciesGroups: { ...store.get().speciesGroups, [group.id]: box.checked },
        }));
        return el("label", { class: "filters-mode", title: group.note || null }, box, group.name);
      }) : null);
  }

  function categoryRow(category, state) {
    const pin = el("span", { class: "filters-pin" });
    pin.innerHTML = pinSvg(category, false, state.view.icons); // fixed markup, checked colour, escaped URL
    const on = state.layers.has(category.id);
    return el("li", { class: "filters-row" },
      pin,
      el("button", {
        type: "button", class: "filters-name", "data-name": category.id, "data-focus": `name:${category.id}`,
        onclick: (e) => ctx.openPanel({ type: "list", category: category.id }, e.currentTarget),
      }, category.name),
      el("span", { class: "muted", "data-count": category.id, title: hint(state, category) }, quantity(state, category)),
      el("button", {
        type: "button", role: "switch", class: "filters-switch", "aria-checked": String(on), "aria-label": category.name,
        "data-layer": category.id, "data-focus": `layer:${category.id}`, onclick: () => setLayers([category.id], !on),
      }, el("span", { class: "switch" })));
  }

  // The pack's groups in its order, those that can be completed first.
  function categorySections(state) {
    const groups = new Map();
    for (const category of state.view.categories) {
      if (!groups.has(category.group)) groups.set(category.group, []);
      groups.get(category.group).push(category);
    }
    const rank = ([, categories]) => (categories.some(completable) ? 0 : 1);
    return [...groups].sort((a, b) => rank(a) - rank(b)).map(([name, categories]) => {
      const ids = categories.map((c) => c.id);
      const any = ids.some((id) => state.layers.has(id));
      return el("section", {},
        el("div", { class: "filters-head" },
          el("h3", {}, name),
          el("button", {
            type: "button", class: "link", "data-group": name ?? "", "data-focus": `all:${name}`,
            onclick: () => setLayers(ids, !any),
          }, any ? t("Hide") : t("Show"))),
        el("ul", {}, categories.map((c) => categoryRow(c, state))));
    });
  }

  function draw() {
    const state = store.get();
    const focus = root.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    const top = root.scrollTop;
    root.replaceChildren(...[
      speciesSection(state),
      segmented([[true, t("Only what's left"), "only"], [false, t("Everything"), "all"]],
        state.onlyMissing, (onlyMissing) => store.set({ onlyMissing })),
      // The view's categories only: nothing of a closed chapter or region is in them.
      el("div", { class: "filters-head" }, [[true, t("Show all"), "show-all"], [false, t("Show none"), "show-none"]]
        .map(([on, label, focus]) => el("button", {
          type: "button", class: "link", "data-focus": focus,
          onclick: () => setLayers(store.get().view.categories.map((c) => c.id), on),
        }, label))),
      ...categorySections(state),
    ].filter(Boolean));
    root.scrollTop = top;
    if (focus) root.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  showSidebar();
  draw();
  // The search box belongs to a front mounted after this one.
  queueMicrotask(draw);
  store.subscribe(["view", "layers", "onlyMissing", "species", "speciesMode", "speciesGroups", "areas", "summary"], draw);
}
