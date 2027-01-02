// The now screen: what changed and what is worth doing.
import { el } from "../dom.js";
import { t } from "../legacy.js";
import { entryRow, formatDate, liveScreen } from "./history.js";
import { almostDone, changedLately, readyToMake, towardsCompletion } from "./now-data.js";

const CHANGES = 8;
const RECIPES = 6;
const GOALS = 7;

export function mount(root, ctx) {
  ctx.addScreen({ id: "now", label: t("Now"), order: 1 });

  const block = (name, title, note, ...children) => el("section", { "data-block": name },
    el("h2", {}, title), el("p", { class: "muted note" }, note), ...children);
  const action = (label, onclick) => el("p", { class: "more" },
    el("button", { type: "button", class: "link", onclick }, label));
  const opened = new Set(); // blocks showing all their rows

  // The first `limit` rows, and a link that brings the others into the same block.
  function capped(name, rows, limit, row) {
    if (opened.has(name) || rows.length <= limit) return rows.map(row);
    return [...rows.slice(0, limit).map(row), action(t("See all"), () => {
      opened.add(name);
      render(ctx.store.get());
      root.querySelectorAll(`[data-block="${name}"] .now-row`)[limit]?.focus();
    })];
  }

  function changed({ history, historyError }) {
    const { at, entries } = changedLately(history);
    if (!at) {
      let why = t("Nothing ticked yet. Entries you tick, and those Steam or a save file tick, show up here with when.");
      if (!history) why = historyError ? t("Couldn't load the history.") : "";
      return block("changed", t("What changed"), why);
    }
    return block("changed", t("What changed on {date}", { date: formatDate(at, { day: "numeric", month: "long" }) }),
      entries.length === 1 ? t("1 entry done that day") : t("{count} entries done that day", { count: entries.length }),
      ...entries.slice(0, CHANGES).map((entry) => entryRow(ctx, entry, false)),
      action(t("See the history"), () => ctx.go("history")));
  }

  function recipeRow({ entity, missing }, icons) {
    const [first] = missing;
    const name = first && ctx.localText(first.name);
    return el("button", { type: "button", class: icons ? "now-row recipe iconed" : "now-row recipe", "data-key": entity.key,
      onclick: (e) => ctx.openPanel({ type: "entry", key: entity.key }, e.currentTarget) },
      icons ? (entity.icon ? el("img", { class: "icon", src: entity.icon, alt: "" }) : el("span")) : null,
      el("span", {}, entity.name,
        first ? el("span", { class: "muted sub" }, first.missing > 1
          ? t("Missing {count} × {name}", { count: first.missing, name })
          : t("Missing {name}", { name })) : null),
      el("span", { class: "muted" }, entity.group));
  }

  function recipes(name, title, note, rows) {
    if (!rows.length) return null;
    const icons = rows.some(({ entity }) => entity.icon);
    return block(name, title, note, ...capped(name, rows, RECIPES, (row) => recipeRow(row, icons)));
  }

  // The two recipe blocks, or why they cannot be worked out. Nothing while it loads.
  function making({ view, guides, guidesError, inventory, inventoryError }) {
    if (guidesError || inventoryError) return [block("ready", t("Ready to make"), t("Couldn't load what you can make."))];
    if (!guides || !inventory) return [];
    if (!inventory.imported) {
      if (!ctx.entities.all().some((entity) => entity.guide?.ingredients?.length && !entity.done)) return [];
      return [block("ready", t("Ready to make"), t("Import your save to see what you can make"),
        el("button", { type: "button", class: "btn", onclick: () => ctx.openSave() }, t("Import save")))];
    }
    const { ready, oneShort } = readyToMake(ctx.entities, { view, guides });
    return [
      recipes("ready", t("Ready to make"), t("There is material for each one, but not for all of them together"), ready),
      recipes("one-short", t("One material short"), t("The next hunt that pays off"), oneShort),
    ];
  }

  function goal(attrs, name, done, total) {
    return el("button", { type: "button", class: "now-row goal", ...attrs },
      el("span", {}, name),
      total ? el("span", { class: "muted" }, t("{done} of {total}", { done, total })) : null,
      total ? el("span", { class: "bar" }, el("i", { style: `width:${Math.min(100, (done / total) * 100)}%` })) : null);
  }

  // The ability missions raise: its level in the last save and the mission of the next one.
  function ability({ unlocks, view }) {
    if (!unlocks?.ability) return null;
    const { name, level, about, next } = unlocks.ability;
    const mission = next && ctx.entities.get(`check:${next}`);
    const closed = next && (mission?.secret || view.closedEntries.has(`check:${next}`));
    const side = el("span", { class: "muted" }, t("Next level"));
    return block("ability", t("{name}: level {n}", { name: ctx.localText(name), n: level }), ctx.localText(about),
      closed ? el("div", { class: "now-row goal" }, el("span", {}, t("In a later chapter")), side) : null,
      mission && !closed ? el("button", { type: "button", class: "now-row goal", "data-key": mission.key,
        onclick: (e) => ctx.openPanel({ type: "entry", key: mission.key }, e.currentTarget) },
        el("span", {}, mission.name), side) : null);
  }

  // What the camp's ledger still sells, then what is bought, as of the last save.
  function camp({ unlocks, view }) {
    const shown = (unlocks?.camp ?? []).filter((upgrade) => view.reached(upgrade.from));
    if (!shown.length) return null;
    const names = shown.filter((u) => !u.next).map((u) => ctx.localText(u.name));
    return block("camp", t("Camp"), t("Bought at the ledger with the camp's money. As of your last save."),
      ...shown.filter((u) => u.next).map(({ name, bought, steps, next }) => el("div", { class: "now-row goal" },
        el("span", {}, ctx.localText(name),
          steps > 1 ? el("span", { class: "muted" }, ` · ${t("level {n} of {total}", { n: bought + 1, total: steps + 1 })}`) : null,
          el("span", { class: "muted sub" }, ctx.localText(next.about))),
        el("span", { class: "muted price" }, ctx.localText(next.price),
          steps > 1 ? el("span", { class: "sub" }, t("for level {n}", { n: bought + 2 })) : null))),
      names.length ? el("p", { class: "muted bought" }, t("Already bought: {names}", { names: names.join(", ") })) : null);
  }

  function render(state) {
    const { view, summary } = state;
    const close = almostDone(view, summary);
    const full = towardsCompletion(view, summary.needs);
    root.replaceChildren(el("div", { class: "now" },
      el("div", {},
        changed(state),
        making(state)),
      el("div", {},
        ability(state),
        camp(state),
        close.length ? block("almost", t("Almost done"), t("The collections closest to the end"),
          ...close.map((c) => goal(
            { "data-goal": `${c.kind === "list" ? "list" : "cat"}:${c.id}`,
              onclick: () => ctx.openCollection(`${c.kind === "list" ? "list" : "cat"}:${c.id}`) },
            c.name, c.done, c.total))) : null,
        full?.items.length ? block("full", t("Towards 100%"),
          t("{done} of {total} requirements done. These are the furthest along.", { done: full.done, total: full.total }),
          ...capped("full", full.items, GOALS, (item) => goal(
            { "data-key": item.key, onclick: (e) => ctx.openPanel({ type: "entry", key: item.key }, e.currentTarget) },
            item.name, item.have, item.want))) : null)));
  }
  liveScreen(ctx, "now", render);
}
