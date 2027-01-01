// Collection: everything that can be completed, one list at a time.
import { el } from "../dom.js";
import { t } from "../legacy.js";
import { completable } from "../map/pins.js";
import { readPref, writePref } from "../prefs.js";

const KEY = "cairn:next:collection";
const FILTERS = [["missing", "Missing"], ["done", "Completed"], ["all", "All"]];
const KEYS = ["screen", "view", "found", "summary", "sources", "notes", "inventory", "guides",
  "inventoryError", "guidesError", "delivered"];

export function mount(root, ctx) {
  ctx.addScreen({ id: "collection", label: t("Collection"), order: 2 });
  let chosen = readPref(KEY);
  let filter = "missing";
  const nav = el("nav", { class: "col-nav" });
  const main = el("div", { class: "col-main" });
  root.replaceChildren(nav, main);

  ctx.provide("openCollection", (id) => {
    const all = goals(ctx.store.get());
    // A category owned by a list is that list.
    const goal = all.find((g) => g.id === id || g.id === `list:${id}` || g.id === `cat:${id}`) ?? all.find((g) => g.category?.id === id);
    if (goal) {
      chosen = goal.id;
      writePref(KEY, chosen);
    }
    filter = "missing";
    ctx.go("collection");
    render();
    main.scrollTop = 0;
  });

  // Lists and the categories no list owns, by the pack's group.
  function goals({ view, summary }) {
    const counts = (kind, id) => summary[kind]?.[id] ?? { done: 0, total: 0 };
    return [
      ...view.checklists.map((list) => ({
        id: `list:${list.id}`, name: list.name, group: list.group, list,
        category: view.categories.find((c) => c.id === list.markers), ...counts("checklists", list.id),
      })),
      ...view.categories.filter((c) => completable(c) && c.list == null).map((category) => ({
        id: `cat:${category.id}`, name: category.name, group: category.group, category,
        ...counts("categories", category.id),
      })),
    ];
  }

  function drawNav(all, current) {
    const groups = new Map();
    for (const goal of all) {
      if (!groups.has(goal.group)) groups.set(goal.group, []);
      groups.get(goal.group).push(goal);
    }
    nav.replaceChildren(...[...groups].map(([group, items]) => el("section", {},
      el("h3", {}, group),
      items.map((goal) => el("button", {
        type: "button", class: "col-goal", "data-goal": goal.id, "aria-current": String(goal === current),
        onclick: () => {
          chosen = goal.id;
          writePref(KEY, chosen);
          render();
          main.parentElement.scrollTop = main.scrollTop = 0;
        },
      },
      el("span", {}, goal.name),
      el("span", { class: "muted" }, `${goal.done}/${goal.total}`),
      el("span", { class: "bar" }, el("i", { style: `width:${goal.total ? (100 * goal.done) / goal.total : 0}%` })))))));
  }

  // The sections of the chosen goal, every row in the same shape.
  function sectionsOf(goal, view) {
    if (!goal.list) {
      return [{
        name: "",
        items: view.markers.filter((m) => m.category === goal.category.id)
          .map((m) => ({ key: m.doneKey, name: m.name, done: m.done, panel: { type: "point", key: m.key } })),
      }];
    }
    return goal.list.sections.map((section) => (section.hidden ? section : {
      name: section.name,
      items: section.items.map((item) => (item.hidden ? item : {
        key: item.key, done: item.done, secret: item.secret && !item.done,
        name: item.secret && !item.done ? t("Hidden achievement") : item.name,
        icon: ctx.entities.get(item.key)?.icon, panel: { type: "entry", key: item.key },
      })),
    }));
  }

  function recipeLine(item, { inventory }) {
    const entity = item.done || item.secret ? null : ctx.entities.get(item.key);
    if (!entity) return null;
    if (entity.owned) return el("span", { class: "col-sub muted" }, t("You have it"));
    // Without a save every material would read as missing.
    if (!inventory?.imported || !entity.guide?.ingredients?.length) return null;
    const n = ctx.entities.missing(item.key).length;
    if (!n) return el("span", { class: "col-sub ok" }, t("You have everything"));
    return el("span", { class: "col-sub muted" },
      n === 1 ? t("{n} material missing", { n }) : t("{n} materials missing", { n }));
  }

  function row(item, withIcons, state) {
    const lead = withIcons && (item.icon
      ? el("img", { class: "icon", src: item.icon, alt: "", loading: "lazy" })
      : el("span", { class: "icon" }));
    if (item.hidden) {
      return el("li", { class: "col-row" }, el("span", {}), withIcons && el("span", { class: "icon" }),
        el("span", { class: "muted" }, t("Hidden until {level}", { level: item.levelName })));
    }
    const need = item.secret ? null : state.summary.needs?.[item.key];
    const box = el("input", {
      type: "checkbox", "aria-label": item.name, "data-key": item.key,
      onchange: (e) => ctx.markDone(item.key, e.target.checked),
    });
    box.checked = item.done;
    box.disabled = Boolean(need && need.have >= need.want);
    return el("li", { class: "col-row" }, box, lead,
      el("button", { type: "button", class: "col-open", "data-open": item.key, onclick: (e) => ctx.openPanel(item.panel, e.currentTarget) },
        el("span", { class: "col-name" }, item.name), recipeLine(item, state)),
      need && need.want > 1
        ? el("span", { class: "muted" }, t("{have} of {want}", { have: Math.min(need.have, need.want), want: need.want }))
        : null);
  }

  function closed(section) {
    const n = section.count;
    const level = section.levelName;
    return el("div", { class: "col-closed" },
      el("span", {}, n === 1 ? t("{level} · {n} item hidden", { level, n }) : t("{level} · {n} items hidden", { level, n })),
      el("button", {
        type: "button", class: "btn",
        onclick: () => {
          if (confirm(t("Reveal everything up to {level}? This may show story spoilers.", { level }))) ctx.setReveal(section.level);
        },
      }, t("Reveal")));
  }

  function drawMain(goal, state) {
    const sections = sectionsOf(goal, state.view);
    const shown = (item) => filter === "all" || Boolean(item.done) === (filter === "done");
    const withIcons = sections.some((s) => s.items?.some((i) => i.icon && shown(i)));
    const body = sections.map((section) => {
      if (section.hidden) return closed(section);
      const items = section.items.filter(shown);
      if (!items.length) return null;
      return el("section", {},
        sections.length > 1 && el("h3", {}, section.name, " ",
          el("span", { class: "muted" }, `${section.items.filter((i) => i.done).length}/${section.items.length}`)),
        el("ul", { class: withIcons ? "col-grid icons" : "col-grid" }, items.map((item) => row(item, withIcons, state))));
    }).filter(Boolean);
    const category = goal.category;
    // Points in a closed region, or counted by the server and not placed yet.
    const unplaced = goal.list || filter === "done" ? 0 : goal.total - sections[0].items.length;
    if (unplaced > 0) body.push(el("p", { class: "muted" }, t("{n} more not on the map yet", { n: unplaced })));
    main.replaceChildren(
      ...[[state.guidesError, "Recipes could not be loaded"], [state.inventoryError, "Your items could not be loaded"]]
        .filter(([failed]) => failed).map(([, text]) => el("p", { class: "load-error muted" }, t(text))),
      el("div", { class: "col-head" },
        el("h2", {}, goal.name, " ", el("span", { class: "muted" }, t("{done} of {total}", { done: goal.done, total: goal.total }))),
        category && state.view.markers.some((m) => m.category === category.id) && el("button", {
          type: "button", class: "btn",
          onclick: () => {
            ctx.store.set({ layers: new Set([...ctx.store.get().layers, category.id]) });
            ctx.go("map");
          },
        }, t("See on the map")),
        el("div", { class: "seg" }, FILTERS.map(([id, label]) => el("button", {
          type: "button", "data-filter": id, "aria-pressed": String(filter === id),
          onclick: () => { filter = id; render(); },
        }, t(label))))),
      ...(goal.list?.manual ? [el("p", { class: "muted" }, t("The save file doesn't mark this list: tick it by hand."))] : []),
      ...body,
      ...(body.length ? [] : [el("p", { class: "muted" }, t("Nothing here with this filter. Try All."))]));
  }

  // What had the focus is gone after a redraw: find it again, or the box that took its place.
  function keepFocus(draw) {
    const node = root.contains(document.activeElement) ? document.activeElement : null;
    if (!node) return draw();
    const boxes = () => [...main.querySelectorAll("input[data-key]")];
    const key = node.closest(".col-row")?.querySelector("input")?.dataset.key;
    const index = boxes().findIndex((box) => box.dataset.key === key);
    const { goal, filter: pressed } = node.dataset;
    const wasOpen = node.classList.contains("col-open");
    draw();
    const same = boxes().find((box) => box.dataset.key === key);
    let next = null;
    if (goal) next = nav.querySelector(`[data-goal="${CSS.escape(goal)}"]`);
    else if (pressed) next = main.querySelector(`[data-filter="${pressed}"]`);
    else if (same) next = wasOpen ? same.closest(".col-row").querySelector(".col-open") : same;
    else if (key) next = boxes()[Math.min(index, boxes().length - 1)] ?? main.querySelector("[aria-pressed='true']");
    next?.focus({ preventScroll: true });
  }

  function render() {
    const state = ctx.store.get();
    if (state.screen !== "collection") return;
    const all = goals(state);
    const current = all.find((goal) => goal.id === chosen) ?? all[0];
    keepFocus(() => {
      drawNav(all, current);
      if (current) drawMain(current, state);
    });
  }

  ctx.store.subscribe(KEYS, render);
  render();
}
