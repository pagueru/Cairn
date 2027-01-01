// The map's sidebar: species on the map, what to show, and one switch per category.
import { el } from "./dom.js";
import { t, fold, ICONS, ICON_DOT, whereAreas, whereDotCount, whereGroups, whereGroupShown, whereHidden } from "./legacy.js";
import { mount as mountList, serverCount } from "./list.js";
import { completable, pinSvg, setIcons } from "./map/pins.js";
import { loadPrefs, readPref, writePref } from "./prefs.js";
import { matchesNames } from "./search-data.js";

const COLLAPSED_KEY = "cairn:next:collapsed-groups"; // { "<game>/<mode>": [group names] }

function allCollapsed() {
  try { return JSON.parse(readPref(COLLAPSED_KEY) || "{}") || {}; } catch (_) { return {}; }
}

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

  // Folding a group only tidies the sidebar: the map draws the same.
  const collapsed = new Set(allCollapsed()[store.get().ref] ?? []);
  function toggleGroup(name) {
    if (!collapsed.delete(name)) collapsed.add(name);
    writePref(COLLAPSED_KEY, JSON.stringify({ ...allCollapsed(), [store.get().ref]: [...collapsed] }));
    draw();
  }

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

  // The species picker. Its nodes outlive a redraw, so the filter keeps its text and caret.
  let picking = false;
  const filter = el("input", {
    type: "search", class: "species-filter", "data-focus": "species-filter", "aria-label": t("Filter by name"),
    placeholder: t("Filter by name"), oninput: () => { choices.scrollTop = 0; drawChoices(); },
  });
  const choices = el("div", { class: "species-choices" });
  const picker = el("div", { class: "species-picker", id: "species-picker" }, filter, choices);

  // What the reader may see and the map can draw: closed and secret entries are not among them.
  const huntable = () => ctx.entities.all().filter((e) => e.kind === "entry" && e.located && !e.secret);
  const refOf = (entity) => entity.key.slice("check:".length);

  // The first recipe not made nor owned that still lacks this species (the rule of area.js).
  const neededFor = (entity) => entity.uses.find((use) => {
    const maker = use.key && !use.done && ctx.entities.get(use.key);
    return maker && !maker.owned && ctx.entities.missing(use.key).some((i) => (
      (i.where && `${i.where.checklist}/${i.where.item}` === refOf(entity)) || (i.save && i.save === entity.item?.id)));
  });

  // Species with something the map can draw now (chapter, closed regions, modes); null until known.
  let drawable = null;
  let asked = "";
  async function askDrawable() {
    const { areas, speciesGroups, hideLater, view, reveal } = store.get();
    if (!areas) return;
    const params = new URLSearchParams({
      habitat: "1",
      off: [...whereHidden([{ groups: areas.groups }], speciesGroups)].join(","),
      hide: hideLater
        ? view.levels.slice(view.levels.findIndex((l) => l.id === reveal) + 1).map((l) => l.id).join(",") : "",
    });
    const wanted = `${ctx.modeUrl()}/lives-here?${params}`;
    if (wanted === asked) return;
    asked = wanted;
    let found;
    try {
      found = new Set(Object.keys((await ctx.api("GET", wanted)).counts));
    } catch (err) {
      console.warn("Could not count the spawn points.", err);
      found = new Set(huntable().map(refOf)); // better all of them than none
      if (wanted === asked) asked = "";
    }
    if (wanted !== asked && asked) return; // the state moved on
    drawable = found;
    if (picking) drawChoices();
  }

  // Those a recipe lacks, then the local file's species types, then one group per list for the rest.
  function choiceGroups() {
    const { view, areas } = store.get();
    const on = store.get().species; // one that is on can always be turned off
    const rows = new Map(huntable()
      .filter((e) => drawable.has(refOf(e)) || on.has(refOf(e)))
      .filter((e) => matchesNames([e.name, e.english], filter.value, fold))
      .map((entity) => [refOf(entity), { entity, use: neededFor(entity) }]));
    const groups = [];
    const take = (name, refs) => {
      const picked = refs.filter((ref) => rows.has(ref)).map((ref) => [ref, rows.get(ref)]);
      picked.forEach(([ref]) => rows.delete(ref));
      picked.sort((a, b) => a[1].entity.name.localeCompare(b[1].entity.name));
      if (picked.length) groups.push({ name, rows: picked });
    };
    take(t("Needed for a recipe"), [...rows.keys()].filter((ref) => rows.get(ref).use));
    for (const type of areas?.types ?? []) take(ctx.localText(type.name), type.entries);
    for (const list of view.checklists) take(list.name, [...rows.keys()].filter((ref) => ref.startsWith(`${list.id}/`)));
    return groups;
  }

  function choiceRow([ref, { entity, use }]) {
    const record = store.get().species.get(ref);
    return el("li", {}, el("button", {
      type: "button", role: "switch", class: "species-choice", "aria-checked": String(Boolean(record)),
      "data-choice": ref, "data-focus": `pick:${ref}`,
      onclick: () => (store.get().species.has(ref) ? ctx.hideSpecies(ref) : ctx.showSpecies(ref)),
    },
    el("span", { class: "species-choice-name" },
      record ? el("span", { class: "dot", style: `background:${record.colour}` }) : null, el("span", {}, entity.name)),
    el("span", { class: "switch" }),
    use ? el("span", { class: "species-choice-note muted", title: t("Needed for {name}", { name: use.name }) },
      t("Needed for {name}", { name: use.name })) : null));
  }

  function drawChoices() {
    const top = choices.scrollTop;
    const focus = choices.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    const groups = drawable ? choiceGroups() : [];
    choices.replaceChildren(...(groups.length
      ? groups.flatMap((group) => [el("h4", {}, group.name), el("ul", {}, group.rows.map(choiceRow))])
      : [el("p", { class: "muted" }, drawable ? t("Nothing found") : t("Loading…"))]));
    choices.scrollTop = top;
    if (focus) choices.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  function setPicking(open) {
    picking = open;
    if (!open) filter.value = "";
    draw();
    (open ? filter : root.querySelector('[data-focus="pick-species"]'))?.focus();
  }

  function speciesSection({ species, speciesMode, speciesGroups, areas }) {
    const any = huntable().length > 0;
    if (!species.size && !any) return null;
    if (!any) picking = false;
    if (picking) {
      askDrawable();
      drawChoices();
    }
    const groups = areas?.groups?.length ? areas.groups : whereGroups([...species.values()]);
    const on = el("ul", {}, [...species].map(speciesRow));
    const choose = any ? el("button", {
      type: "button", class: "btn", "data-focus": "pick-species", "aria-expanded": String(picking),
      "aria-controls": "species-picker", onclick: () => setPicking(!picking),
    }, species.size ? t("Show another") : t("Choose what to look for")) : null;
    return el("section", {
      class: "filters-species",
      onkeydown: (e) => {
        if (e.key !== "Escape" || !picking) return;
        e.preventDefault(); // the panel stays open
        e.stopPropagation();
        setPicking(false);
      },
    },
      el("div", { class: "filters-head" },
        el("h3", {}, t("Animals and plants")),
        species.size ? el("button", {
          type: "button", class: "link", onclick: () => [...species.keys()].forEach((key) => ctx.hideSpecies(key)),
        }, t("Clear")) : null),
      // With the list open, what is on goes below it: nothing moves under the pointer.
      picking ? [choose, picker, on] : [on, choose],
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
      const on = ids.filter((id) => state.layers.has(id)).length;
      const any = on > 0;
      const open = !collapsed.has(name ?? "");
      const list = `filters-group-${ids[0]}`;
      return el("section", { class: "filters-group" },
        el("div", { class: "filters-head" },
          el("h3", {}, el("button", {
            type: "button", class: "filters-title", "data-focus": `fold:${name}`, "aria-expanded": String(open),
            "aria-controls": list, onclick: () => toggleGroup(name ?? ""),
          }, name)),
          !open && any ? el("span", { class: "filters-on muted" },
            t(on === 1 ? "{n} category on" : "{n} categories on", { n: on })) : null,
          el("button", {
            type: "button", class: "link", "data-group": name ?? "", "data-focus": `all:${name}`,
            onclick: () => setLayers(ids, !any),
          }, any ? t("Hide") : t("Show"))),
        el("ul", { id: list, hidden: !open }, categories.map((c) => categoryRow(c, state))));
    });
  }

  function draw() {
    const state = store.get();
    const focus = root.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    const top = root.scrollTop;
    const choicesTop = choices.scrollTop; // lost when the picker leaves the page for a moment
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
    choices.scrollTop = choicesTop;
    root.scrollTop = top;
    if (focus) root.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  showSidebar();
  draw();
  store.subscribe(["view", "layers", "onlyMissing", "species", "speciesMode", "speciesGroups", "areas", "summary",
    "guides", "inventory", "delivered", "hideLater", "reveal"], draw);
}
