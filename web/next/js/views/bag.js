// Bag: what the last imported save says the player carries and stores.
import { el } from "../dom.js";
import { t } from "../legacy.js";

const KEYS = ["screen", "view", "inventory", "inventoryError", "guides", "notes", "sources", "summary"];

export function mount(root, ctx) {
  ctx.addScreen({ id: "bag", label: t("Bag"), order: 3 });
  let chosen = null; // group id; null is everything
  let useful = false;
  let builtFor = null; // the entities the rows on screen came from
  let sections = []; // { id, name, node, count, goal, goalCount, rows: [{ node, useful }] }
  const nav = el("nav", { class: "bag-nav" });
  const title = el("h2", {});
  const everything = el("button", { type: "button", class: "bag-goal", onclick: () => choose(null) });
  const everythingCount = el("span", { class: "muted" });
  everything.append(el("b", {}, t("Everything")), everythingCount);
  const seg = [[false, "All items"], [true, "Useful for something missing"]].map(([value, label]) => el("button", {
    type: "button", onclick: () => { useful = value; apply(); },
  }, t(label)));
  const list = el("div", {});
  const unknown = el("p", { class: "muted" });
  const empty = el("p", { class: "muted" });
  const main = el("div", { class: "bag-main" },
    el("div", { class: "bag-head" }, title, el("div", { class: "seg" }, seg)), list, empty, unknown);
  const message = el("p", { class: "bag-message muted" });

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
        row.node.hidden = useful && !row.useful;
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
    empty.textContent = total ? "" : t("No matching items.");
    unknown.hidden = chosen !== null || !unknown.textContent;
  }

  function row(item) {
    const entity = ctx.entities.get(`item:${item.id}`);
    const name = ctx.localText(item.name);
    const type = entity?.kind === "entry" ? "entry" : entity?.kind === "marker" ? "point" : "item";
    const node = el("li", {}, el("button", {
      type: "button", class: "bag-row", "data-id": item.id,
      onclick: (e) => ctx.openPanel({ type, key: entity?.key ?? `item:${item.id}` }, e.currentTarget),
    },
    item.icon ? el("img", { class: "icon", src: item.icon, alt: "", loading: "lazy" }) : el("span", { class: "icon" }),
    el("span", { class: "bag-name" }, name),
    el("b", {}, item.qty > 1 ? `×${item.qty}` : "")));
    return { node, name, useful: Boolean(entity?.uses.some((use) => !use.done)) };
  }

  function build({ inventory, language }) {
    sections = inventory.groups.map((group) => {
      const name = ctx.localText(group.name);
      const rows = group.rows.map(row).sort((a, b) => a.name.localeCompare(b.name, language || undefined));
      const count = el("span", { class: "muted" });
      const goalCount = el("span", { class: "muted" });
      const heading = el("h3", {}, name, " ", count);
      return {
        id: group.id, name, rows, count, goalCount, heading,
        node: el("section", {}, heading, el("ul", { class: "bag-grid" }, rows.map((r) => r.node))),
        goal: el("button", { type: "button", class: "bag-goal", onclick: () => choose(group.id) },
          el("span", {}, name), goalCount),
      };
    });
    nav.replaceChildren(everything, ...sections.map((s) => s.goal));
    list.replaceChildren(...sections.map((s) => s.node));
    unknown.textContent = inventory.unknown
      ? t("Items without a known name: {count}", { count: inventory.unknown }) : "";
  }

  function render() {
    const state = ctx.store.get();
    if (state.screen !== "bag") return;
    const { inventory, inventoryError } = state;
    if (!inventory?.imported) {
      builtFor = null;
      message.textContent = inventoryError && !inventory
        ? t("Could not load the inventory.") : t("No inventory yet: update your save in Settings.");
      root.replaceChildren(message);
      return;
    }
    if (builtFor !== ctx.entities) {
      const focused = main.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      build(state);
      builtFor = ctx.entities;
      if (main.parentNode !== root) root.replaceChildren(nav, main);
      apply();
      if (focused) list.querySelector(`[data-id="${focused}"]`)?.focus({ preventScroll: true });
    } else if (main.parentNode !== root) {
      root.replaceChildren(nav, main);
      apply();
    }
  }

  ctx.store.subscribe(KEYS, render);
  render();
}
