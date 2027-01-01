// Bag: what the last imported save says the player carries and stores.
import { el } from "../dom.js";
import { fold, t } from "../legacy.js";
import { matchesNames } from "../search-data.js";

// A money row's quantity is in cents.
const dollars = (cents, language) => new Intl.NumberFormat(language || "en", { style: "currency", currency: "USD" }).format(cents / 100);

const KEYS = ["screen", "view", "inventory", "inventoryError", "guides", "guidesError", "notes", "sources", "summary"];

export function mount(root, ctx) {
  if (!ctx.store.get().view.inventory) return; // no save of this game can fill it
  ctx.addScreen({ id: "bag", label: t("Bag"), order: 3 });
  let chosen = null; // group id; null is everything
  let useful = false;
  let builtFor = null; // the entities the rows on screen came from
  let sections = []; // { id, name, node, count, goal, goalCount, rows: [{ node, useful }] }
  const nav = el("nav", { class: "bag-nav" });
  const title = el("h2", {});
  const everything = el("button", { type: "button", class: "bag-goal", "data-goal": "bag:", onclick: () => choose(null) });
  const everythingCount = el("span", { class: "muted" });
  everything.append(el("b", {}, t("Everything")), everythingCount);
  const seg = [[false, "All items"], [true, "Useful for something missing"]].map(([value, label]) => el("button", {
    type: "button", onclick: () => { useful = value; apply(); },
  }, t(label)));
  const search = el("input", {
    type: "search", class: "bag-search", placeholder: t("Search items…"), "aria-label": t("Search items…"),
    autocomplete: "off", spellcheck: "false", oninput: () => apply(),
  });
  const list = el("div", {});
  const unknown = el("p", { class: "muted" });
  const empty = el("p", { class: "muted" });
  const errors = el("div", {});
  const main = el("div", { class: "bag-main" }, errors,
    el("div", { class: "bag-head" }, title, search, el("div", { class: "seg" }, seg)), list, empty, unknown);
  const message = el("p", { class: "muted" });
  const update = el("button", { type: "button", class: "btn", onclick: () => ctx.openSave() }, t("Update save"));
  const notice = el("div", { class: "bag-message" });

  function choose(id) {
    chosen = id;
    apply();
    main.scrollTop = 0;
    if (main.parentElement) main.parentElement.scrollTop = 0;
  }

  // Only shows and hides: changing group or filter never rebuilds the rows.
  function apply() {
    for (const section of sections) {
      let n = 0;
      for (const row of section.rows) {
        row.node.hidden = (useful && !row.useful) || !matchesNames(row.names, search.value, fold);
        if (!row.node.hidden) n += 1;
      }
      section.n = n;
    }
    if (!sections.some((s) => s.id === chosen && s.n)) chosen = null;
    for (const section of sections) {
      section.node.hidden = !section.n || (chosen !== null && chosen !== section.id);
      section.heading.hidden = chosen !== null;
      section.goal.hidden = !section.n;
      section.goal.setAttribute("aria-current", String(chosen === section.id));
      section.count.textContent = section.goalCount.textContent = section.n;
    }
    const total = sections.reduce((sum, s) => sum + s.n, 0);
    everythingCount.textContent = total;
    everything.setAttribute("aria-current", String(chosen === null));
    seg.forEach((button, i) => button.setAttribute("aria-pressed", String(useful === Boolean(i))));
    title.textContent = sections.find((s) => s.id === chosen)?.name ?? t("Everything in the bag");
    empty.textContent = total ? ""
      : t(useful && !search.value.trim() ? "Nothing here is useful for something missing. Switch to All items." : "No matching items.");
    unknown.hidden = chosen !== null || !unknown.textContent;
  }

  function row(item, group, language) {
    const entity = ctx.entities.get(`item:${item.id}`);
    const name = ctx.localText(item.name);
    const type = entity?.kind === "entry" ? "entry" : entity?.kind === "marker" ? "point" : "item";
    const about = item.about ? el("span", { class: "bag-about", id: `bag-about-${item.id}-${group}`, role: "tooltip" },
      ctx.localText(item.about)) : null;
    const button = el("button", {
      type: "button", class: "bag-row", "data-id": item.id,
      onclick: (e) => ctx.openPanel({ type, key: entity?.key ?? `item:${item.id}` }, e.currentTarget),
    },
    item.icon ? el("img", { class: "icon", src: item.icon, alt: "", loading: "lazy" }) : el("span", { class: "icon" }),
    el("span", { class: "bag-name" }, name),
    el("b", {}, item.money ? dollars(item.qty, language) : item.qty > 1 ? `×${item.qty}` : ""));
    if (about) button.setAttribute("aria-describedby", about.id);
    const node = el("li", {}, button, about);
    const names = [name, item.name?.en, entity?.name, entity?.english];
    return { node, name, names, useful: Boolean(entity?.uses.some((use) => !use.done)) };
  }

  function build({ inventory, language }) {
    sections = inventory.groups.map((group) => {
      const name = ctx.localText(group.name);
      const rows = group.rows.map((item) => row(item, group.id, language)).sort((a, b) => a.name.localeCompare(b.name, language || undefined));
      const count = el("span", { class: "muted" });
      const goalCount = el("span", { class: "muted" });
      const heading = el("h3", {}, name, " ", count);
      return {
        id: group.id, name, rows, count, goalCount, heading,
        node: el("section", {}, heading, el("ul", { class: "bag-grid" }, rows.map((r) => r.node))),
        goal: el("button", { type: "button", class: "bag-goal", "data-goal": `bag:${group.id}`, onclick: () => choose(group.id) },
          el("span", {}, name), goalCount),
      };
    });
    nav.replaceChildren(everything, ...sections.map((s) => s.goal));
    list.replaceChildren(...sections.map((s) => s.node));
    unknown.textContent = inventory.unknown
      ? t("Your save also has items the map cannot name yet: {count}", { count: inventory.unknown }) : "";
  }

  function render() {
    const state = ctx.store.get();
    if (state.screen !== "bag") return;
    const { inventory, inventoryError, guidesError } = state;
    errors.replaceChildren(...[[guidesError, "Recipes could not be loaded"], [inventoryError, "Your items could not be loaded"]]
      .filter(([failed]) => failed).map(([, text]) => el("p", { class: "load-error muted" }, t(text))));
    if (!inventory?.imported) {
      builtFor = null;
      // Still loading (null, no error): nothing is known about the save yet.
      message.textContent = t("No inventory yet: update your save in Settings.");
      notice.replaceChildren(errors, ...(inventory ? [message, update] : []));
      root.replaceChildren(notice);
      return;
    }
    if (errors.parentNode !== main) main.prepend(errors);
    if (builtFor !== ctx.entities) {
      // The rebuild takes the focused row or group button with it.
      const active = root.contains(document.activeElement) ? document.activeElement : null;
      const { id, goal } = active?.dataset ?? {};
      build(state);
      builtFor = ctx.entities;
      if (main.parentNode !== root) root.replaceChildren(nav, main);
      apply();
      if (id) list.querySelector(`[data-id="${id}"]`)?.focus({ preventScroll: true });
      else if (goal) nav.querySelector(`[data-goal="${CSS.escape(goal)}"]`)?.focus({ preventScroll: true });
    } else if (main.parentNode !== root) {
      root.replaceChildren(nav, main);
      apply();
    }
  }

  ctx.store.subscribe(KEYS, render);
  render();
}
