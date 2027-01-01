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
  const link = (label, screen) => el("p", { class: "more" },
    el("button", { type: "button", class: "link", onclick: () => ctx.go(screen) }, label));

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
      link(t("See the history"), "history"));
  }

  function recipeRow({ entity, missing }) {
    return el("button", { type: "button", class: "now-row recipe", "data-key": entity.key,
      onclick: (e) => ctx.openPanel({ type: "entry", key: entity.key }, e.currentTarget) },
      el("span", {}, entity.name,
        missing.length ? el("span", { class: "muted sub" }, t("Missing {name}", { name: ctx.localText(missing[0].name) })) : null),
      el("span", { class: "muted" }, entity.group));
  }

  function recipes(name, title, note, rows) {
    if (!rows.length) return null;
    return block(name, title, note, ...rows.slice(0, RECIPES).map(recipeRow),
      rows.length > RECIPES ? link(t("See all"), "collection") : null);
  }

  function goal(attrs, name, done, total) {
    return el("button", { type: "button", class: "now-row goal", ...attrs },
      el("span", {}, name),
      total ? el("span", { class: "muted" }, t("{done} of {total}", { done, total })) : null,
      total ? el("span", { class: "bar" }, el("i", { style: `width:${Math.min(100, (done / total) * 100)}%` })) : null);
  }

  function render(state) {
    const { view, summary } = state;
    const { ready, oneShort } = readyToMake(ctx.entities);
    const close = almostDone(view, summary);
    const full = towardsCompletion(view, summary.needs);
    root.replaceChildren(el("div", { class: "now" },
      el("div", {},
        changed(state),
        recipes("ready", t("Ready to make"), t("There is material for each one, but not for all of them together"), ready),
        recipes("one-short", t("One material short"), t("The next hunt that pays off"), oneShort)),
      el("div", {},
        close.length ? block("almost", t("Almost done"), t("The collections closest to the end"),
          ...close.map((c) => goal({ "data-goal": c.id, onclick: () => ctx.go("collection") }, c.name, c.done, c.total))) : null,
        full?.items.length ? block("full", t("Towards 100%"),
          t("{done} of {total} requirements done. These are the furthest along.", { done: full.done, total: full.total }),
          ...full.items.slice(0, GOALS).map((item) => goal(
            { "data-key": item.key, onclick: (e) => ctx.openPanel({ type: "entry", key: item.key }, e.currentTarget) },
            item.name, item.have, item.want)),
          link(t("See all"), "collection")) : null)));
  }
  liveScreen(ctx, "now", render);
}
