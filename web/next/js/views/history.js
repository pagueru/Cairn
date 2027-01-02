// The whole history: progress over time and every done entry by day.
import { el } from "../dom.js";
import { t } from "../legacy.js";

const SOURCE_NAMES = { user: "", steam: "Steam", save: "Save file" };
const LISTED = 500;
const SVG_NS = "http://www.w3.org/2000/svg";

const locale = () => document.documentElement.lang || undefined;
export const formatDate = (time, options) => new Date(time).toLocaleDateString(locale(), options);
export const formatTime = (time) => new Date(time).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });

// What a done key is called and what it opens. The server only lists keys the pack has, so one
// the view lacks is still closed: it is not named.
export function describeKey(ctx, key) {
  const { view } = ctx.store.get();
  const entity = ctx.entities.get(key);
  const [kind, rest = ""] = String(key).split(/:(.*)/s);
  const [owner, id] = rest.split("/");
  const list = kind === "check" ? view.checklists.find((l) => l.id === owner) : null;
  const where = list?.name ?? view.categories.find((c) => c.id === owner)?.name ?? owner;
  if (!entity) return { name: t("Hidden entry"), where, panel: null };
  const section = list?.sections.find((s) => !s.hidden && s.items.some((i) => i.key === `check:${owner}/${id}`));
  const panel = entity.kind === "marker" ? { type: "point", key: entity.markers[0] } : { type: "entry", key: entity.key };
  return { name: entity.name ?? t("Hidden entry"), where: section && section.name !== list.name ? `${list.name} · ${section.name}` : where, panel };
}

// A line of the history: a button when there is something to open.
export function entryRow(ctx, entry, where, source = "") {
  const info = describeKey(ctx, entry.item);
  const attrs = { class: "now-row entry", "data-key": entry.item };
  if (info.panel) {
    attrs.type = "button";
    attrs.onclick = (e) => ctx.openPanel(info.panel, e.currentTarget);
  }
  return el(info.panel ? "button" : "div", attrs,
    el("span", { class: "muted" }, formatTime(entry.at)),
    el("span", {}, info.name, where ? el("span", { class: "muted sub" }, info.where) : null),
    el("span", { class: "muted" }, where ? source : info.where));
}

function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

// Which chart scopes a done key counts towards: its checklist, or its marker category.
function scopesOf(view, key) {
  const out = ["all"];
  if (key.startsWith("check:")) {
    const id = key.slice(6).split("/")[0];
    if (view.checklists.find((l) => l.id === id)?.counted === false) out.pop();
    out.push(`list:${id}`);
  } else if (key.startsWith("marker:")) out.push(`cat:${key.slice(7).split("/")[0]}`);
  return out;
}

function chartScopes({ view, summary }) {
  return [
    { id: "all", name: t("Everything"), total: summary.total },
    ...view.checklists.map((l) => ({ id: `list:${l.id}`, name: l.name, total: summary.checklists?.[l.id]?.total || 0 })),
    ...view.categories.filter((c) => c.tracked !== false && !c.list)
      .map((c) => ({ id: `cat:${c.id}`, name: c.name, total: summary.categories?.[c.id]?.total || 0 })),
  ];
}

let chartScope = "all";

// A step line of how many entries were done over time, from the history's dates.
function progressChart(state, entries) {
  const scopes = chartScopes(state);
  if (!scopes.some((s) => s.id === chartScope)) chartScope = "all";
  const scope = scopes.find((s) => s.id === chartScope);
  const times = entries.filter((e) => scopesOf(state.view, e.item).includes(chartScope))
    .map((e) => Date.parse(e.at)).sort((a, b) => a - b);
  // Done through the entries they count, so the history has no date for them.
  const dated = new Set(entries.map((e) => e.item));
  const undated = [...state.found].filter((key) => state.summary.needs?.[key] && !dated.has(key)
    && scopesOf(state.view, key).includes(chartScope)).length;
  const select = el("select", { "aria-label": t("Show progress for"), onchange: (e) => {
    chartScope = e.target.value;
    const next = progressChart(state, entries);
    e.target.closest(".chart").replaceWith(next);
    next.querySelector("select").focus();
  } }, scopes.map((s) => el("option", { value: s.id }, s.name)));
  select.value = chartScope;
  const head = el("div", { class: "chart-head" },
    el("h3", {}, t("{done} of {total} done", { done: times.length + undated, total: scope.total })), select);
  const explain = undated ? el("p", { class: "muted" }, undated === 1
    ? t("{n} of them has no date: it ticks itself once enough other entries are done.", { n: undated })
    : t("{n} of them have no date: they tick themselves once enough other entries are done.", { n: undated })) : null;
  if (times.length < 2) {
    return el("div", { class: "chart" }, head, explain,
      el("p", { class: "muted" }, times.length ? t("One entry done so far: the chart starts with the second.") : t("Nothing done here yet.")));
  }
  // Points: (time, done count after it), one per distinct time.
  const pts = [];
  times.forEach((time, i) => {
    if (pts.length && pts[pts.length - 1].t === time) pts[pts.length - 1].n = i + 1;
    else pts.push({ t: time, n: i + 1 });
  });
  const W = 720, H = 220, L = 44, R = 14, T = 12, B = 28;
  const t0 = pts[0].t, t1 = Math.max(Date.now(), pts[pts.length - 1].t + 3600e3);
  const nice = (v) => { const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v); };
  const yMax = nice(Math.max(pts[pts.length - 1].n, 4));
  const x = (time) => L + ((time - t0) / (t1 - t0)) * (W - L - R);
  const y = (n) => T + (1 - n / yMax) * (H - T - B);
  let d = `M${x(t0)},${y(0)}`;
  for (const p of pts) d += `H${x(p.t).toFixed(1)}V${y(p.n).toFixed(1)}`;
  d += `H${x(t1)}`;
  const grid = [];
  for (let i = 0; i <= 4; i++) {
    const n = (yMax / 4) * i;
    grid.push(svg("line", { x1: L, x2: W - R, y1: y(n), y2: y(n), class: i ? "grid" : "axis" }),
      svg("text", { x: L - 6, y: y(n) + 4, "text-anchor": "end", class: "tick" }, String(Math.round(n))));
  }
  const span = t1 - t0 > 300 * 86400e3 ? { year: "numeric", month: "short" } : { day: "numeric", month: "short" };
  const xTicks = [t0, (t0 + t1) / 2, t1].map((time, i) => svg("text",
    { x: x(time), y: H - 8, "text-anchor": ["start", "middle", "end"][i], class: "tick" }, i === 2 ? t("Now") : formatDate(time, span)));
  const cross = svg("line", { y1: T, y2: H - B, class: "cross", visibility: "hidden" });
  const dot = svg("circle", { r: 4.5, class: "dot", visibility: "hidden" });
  const area = svg("path", { d: `${d}V${y(0)}Z`, class: "area" });
  const line = svg("path", { d, class: "line" });
  const hit = svg("rect", { x: L, y: T, width: W - L - R, height: H - T - B, fill: "transparent" });
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img",
    "aria-label": t("{scope}: {n} done, from {from} to now", {
      scope: scope.name, n: times.length, from: formatDate(t0, { day: "numeric", month: "short", year: "numeric" }),
    }) },
    ...grid, area, line, ...xTicks, cross, dot, hit);
  const tip = el("div", { class: "chart-tip", hidden: true });
  const hide = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); };
  const show = (clientX) => {
    const box = chart.getBoundingClientRect();
    const time = t0 + ((clientX - box.left) / box.width * W - L) / (W - L - R) * (t1 - t0);
    let i = pts.findIndex((p) => p.t > time) - 1;
    if (i === -2) i = pts.length - 1;
    if (i < 0) { hide(); return; }
    const p = pts[i];
    for (const k of ["x1", "x2"]) cross.setAttribute(k, x(p.t));
    dot.setAttribute("cx", x(p.t)); dot.setAttribute("cy", y(p.n));
    cross.setAttribute("visibility", "visible"); dot.setAttribute("visibility", "visible");
    tip.textContent = t("{when}: {n} done (+{added})", {
      when: new Date(p.t).toLocaleString(locale(), { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }),
      n: p.n, added: p.n - (i ? pts[i - 1].n : 0),
    });
    tip.hidden = false;
    tip.style.left = `${(x(p.t) / W) * 100}%`;
    tip.style.top = `${(y(p.n) / H) * 100}%`;
  };
  hit.addEventListener("pointermove", (e) => show(e.clientX));
  hit.addEventListener("pointerdown", (e) => show(e.clientX));
  hit.addEventListener("pointerleave", hide);
  return el("div", { class: "chart" }, head, explain, el("div", { class: "chart-plot" }, chart, tip));
}

// Draws `render` only while its screen shows, and fetches the history again on the way back.
export function liveScreen(ctx, id, render) {
  const draw = (state) => { if (state.screen === id) render(state); };
  const refresh = async () => {
    const { ref, screen } = ctx.store.get();
    if (screen !== id) return;
    try {
      const history = await ctx.api("GET", `${ctx.modeUrl()}/history?limit=5000`);
      const now = ctx.store.get();
      // The same answer is not set again: a redraw would drop the focus.
      if (now.ref === ref && JSON.stringify(history) !== JSON.stringify(now.history)) ctx.store.set({ history, historyError: false });
    } catch (err) {
      console.warn("Could not load history", err);
      ctx.store.set({ historyError: true });
    }
  };
  ctx.store.subscribe(["view", "guides", "guidesError", "inventory", "inventoryError", "history", "historyError", "summary", "sources", "save",
    "delivered", "unlocks"], draw);
  ctx.store.subscribe(["screen"], (state) => { draw(state); refresh(); });
  ctx.store.subscribe(["summary"], refresh);
}

export function mount(root, ctx) {
  function render(state) {
    const { history: data, historyError } = state;
    const title = el("h2", {}, t("History"));
    if (!data) {
      root.replaceChildren(el("div", { class: "history" }, title,
        historyError ? el("p", { class: "muted" }, t("Couldn't load the history.")) : null));
      return;
    }
    const days = new Map();
    for (const entry of data.entries.slice(0, LISTED)) {
      const day = formatDate(entry.at, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
      if (!days.has(day)) days.set(day, []);
      days.get(day).push(entryRow(ctx, entry, true, t(SOURCE_NAMES[entry.source] ?? entry.source)));
    }
    const intro = data.total
      ? [
        data.total === 1
          ? t("When each of the 1 done entry was ticked, newest first.")
          : t("When each of the {total} done entries were ticked, newest first.", { total: data.total }),
        data.total > LISTED ? t("Showing the latest {n}.", { n: LISTED }) : "",
        t("Unticking an entry removes it from here."),
      ].filter(Boolean).join(" ")
      : t("Nothing ticked yet. Entries you tick, and those Steam or a save file tick, show up here with when.");
    root.replaceChildren(el("div", { class: "history" }, title,
      data.total ? progressChart(state, data.entries) : null,
      el("p", { class: "muted" }, intro),
      [...days].map(([day, rows]) => el("section", {}, el("h3", {}, `${day} `, el("span", { class: "muted" }, `(${rows.length})`)), rows))));
  }
  liveScreen(ctx, "history", render);
}
