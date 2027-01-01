// "What's here": what is left to find and what lives in the screen or a region.
import { el } from "./dom.js";
import { t, tMessage, english, fold, whereHidden, whereInArea, whereRegionAt, ICONS, ICON_DOT, WHERE_COLOURS } from "./legacy.js";
import { completable, pinSvg, setIcons } from "./map/pins.js";

const LIMIT = 40;
const WAIT = 150; // the map can stop twice in a row while the panel takes its width

// Where the area list was when the player left it for one of its things, `key`.
const areaReturn = { scrollTop: 0, key: null };

// Only the sheet the area list itself opened offers the way back.
export function cameFromArea({ panel }) {
  return Boolean(panel && areaReturn.key && panel.key === areaReturn.key);
}

export function backToArea(ctx) {
  if (!areaReturn.key) return;
  const root = document.querySelector("#panel");
  ctx.openPanel({ type: "area" }, root);
  root.scrollTop = areaReturn.scrollTop;
}

// Which way a spot lies from the centre, north up.
export const bearing = (dLat, dLng) => t(["N", "NE", "E", "SE", "S", "SW", "W", "NW"][
  Math.round(((Math.atan2(dLng, dLat) * 180 / Math.PI + 360) % 360) / 45) % 8]);

export function mount(root, ctx) {
  const { store } = ctx;
  const here = el("button", {
    type: "button", id: "here", class: "btn", "aria-pressed": "false",
    onclick: () => (isOpen() ? ctx.closePanel() : ctx.openPanel({ type: "area" }, here)),
  }, t("What's here"));
  const nearest = document.querySelector("#nearest");
  if (!nearest) return; // no map
  nearest.before(here);
  setIcons(ICONS, ICON_DOT);

  let regionId = ""; // empty: the screen
  let tab = "left";
  let query = "";
  let counts = null;
  let asked = ""; // the query of the counts wanted now
  let failed = "";
  let timer = 0;
  let open = null; // ids of the unfolded groups; null until the reader touches one
  let seen = null; // { bounds, centre } of the map while it was on screen: hidden, it has no size
  let choosing = false; // the reader reached for the area selector: the map takes region clicks

  const isOpen = () => store.get().panel?.type === "area";
  const regions = () => store.get().areas?.regions ?? [];
  const region = () => regions().find((r) => r.id === regionId);
  const hasAreas = () => regions().length > 0 || (store.get().areas?.types.length ?? 0) > 0;

  const select = el("select", {
    id: "area-choice",
    onfocus: () => { choosing = true; draw(); },
    onchange: () => choose(select.value),
  });
  const choice = el("div", { class: "area-choice" },
    el("label", { class: "muted", for: "area-choice" }, t("Area")), select);
  const status = el("p", { class: "muted" });
  const tabs = el("div", { class: "seg" });
  const search = el("input", {
    type: "search", class: "area-search", "aria-label": t("Search what lives here"),
    placeholder: t("Search what lives here"), oninput: () => { query = search.value; draw(); },
  });
  const body = el("div", { class: "area-body" });
  const section = el("section", { class: "panel-area" },
    el("header", {},
      el("div", {}, el("h2", {}, t("What's here")), status),
      el("button", {
        type: "button", class: "close", "aria-label": t("Close"), title: t("Close"), onclick: () => ctx.closePanel(),
      }, "×")),
    choice, tabs, search, body); // in the panel only while open, so its heading never doubles another

  // The map moves when a region is picked, and only then: afterwards it is the reader's again.
  function choose(id) {
    const moved = id !== regionId;
    regionId = id;
    choosing = Boolean(id);
    draw();
    if (moved && region()) ctx.map.frame(region().polygons);
  }

  function polygons() {
    if (region()) return region().polygons;
    const b = seen.bounds;
    const [s, w, n, e] = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
    return [[[s, w], [s, e], [n, e], [n, w]]];
  }

  function left() {
    const { view, found } = store.get();
    const map = ctx.mapView().map;
    const categories = new Map(view.categories.map((c) => [c.id, c]));
    const area = { polygons: polygons() };
    const { centre } = seen;
    return view.markers
      .filter((m) => m.map === map && !found.has(m.doneKey) && completable(categories.get(m.category) ?? {})
        && whereInArea([m.lat, m.lng], area))
      .map((marker) => ({
        marker, category: categories.get(marker.category), distance: ctx.map.distance(centre, [marker.lat, marker.lng]),
        way: bearing(marker.lat - centre.lat, marker.lng - centre.lng),
      }))
      .sort((a, b) => a.distance - b.distance);
  }

  function leftRows(items) {
    if (!items.length) {
      return [el("p", { class: "muted" }, t("Nothing left to find here. Zoom out or choose another region."))];
    }
    const { view, language } = store.get();
    const scale = view.maps.find((m) => m.id === ctx.mapView().map)?.metres_per_unit;
    const km = (units) => `${(units * scale / 1000).toLocaleString(language || "en",
      { maximumFractionDigits: 1, minimumFractionDigits: 1 })} km`;
    const rows = items.slice(0, LIMIT).map(({ marker, category, distance, way }) => {
      const pin = el("span", { class: "area-pin" });
      pin.innerHTML = pinSvg(category, false, view.icons); // fixed markup, checked colour, escaped URL
      return el("button", {
        type: "button", class: "row", "data-key": marker.key, "data-focus": marker.key,
        onclick: (e) => {
          areaReturn.key = marker.key;
          areaReturn.scrollTop = root.scrollTop;
          ctx.openPanel({ type: "point", key: marker.key }, e.currentTarget);
        },
      },
      pin,
      el("span", { class: "area-name" }, el("span", {}, marker.name), el("span", { class: "muted" }, category.name)),
      el("span", { class: "muted area-side" },
        !region() && scale ? el("span", {}, km(distance)) : null,
        region() ? null : el("span", { class: "area-way" }, way)));
    });
    if (items.length > LIMIT) {
      const n = items.length - LIMIT;
      rows.push(el("p", { class: "muted" },
        region() ? t("And {n} more in this region.", { n }) : t("And {n} more. Zoom in on the map.", { n })));
    }
    return rows;
  }

  function request() {
    const { areas, speciesGroups, hideLater, view, reveal } = store.get();
    const params = new URLSearchParams({
      off: [...whereHidden([{ groups: areas.groups }], speciesGroups)].join(","),
      hide: hideLater
        ? view.levels.slice(view.levels.findIndex((l) => l.id === reveal) + 1).map((l) => l.id).join(",") : "",
    });
    if (region()) params.set("region", regionId);
    else {
      const [[[south, west], , [north, east]]] = polygons();
      for (const [k, v] of Object.entries({ south, west, north, east })) params.set(k, v);
    }
    const wanted = params.toString();
    if (wanted === asked) return;
    asked = wanted;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      let data;
      try {
        data = await ctx.api("GET", `${ctx.modeUrl()}/lives-here?${wanted}`);
      } catch (err) {
        if (wanted !== asked) return;
        console.warn("Could not count the spawn points.", err);
        failed = t("Couldn't count what lives here: {error}", { error: tMessage(err.message) });
        counts = null;
        draw();
        return;
      }
      if (wanted !== asked) return; // the map moved on
      failed = "";
      counts = data.counts;
      draw();
    }, WAIT);
  }

  // The recipes not made nor owned that still lack this species.
  function needing(ref, entity) {
    return entity.uses.filter((use) => {
      const maker = use.key && !use.done && ctx.entities.get(use.key);
      return maker && !maker.owned && ctx.entities.missing(use.key).some((i) => (
        (i.where && `${i.where.checklist}/${i.where.item}` === ref) || (i.save && i.save === entity.item?.id)));
    });
  }

  // The local file's species types, then one group per list for what no type holds.
  function grouped() {
    const { view, areas } = store.get();
    const words = fold(query).split(/\s+/).filter(Boolean);
    const rows = new Map();
    for (const [ref, n] of Object.entries(counts)) {
      const entity = ctx.entities.get(`check:${ref}`);
      if (!n || !entity || entity.secret) continue;
      const hay = fold(`${entity.name} ${english({ name: entity.name, en: { name: entity.english } }, "name")}`);
      if (words.every((w) => hay.includes(w))) rows.set(ref, { ref, n, entity, uses: needing(ref, entity) });
    }
    const groups = [];
    const take = (id, name, refs) => {
      const picked = refs.filter((ref) => rows.has(ref)).map((ref) => rows.get(ref));
      picked.forEach((row) => rows.delete(row.ref));
      picked.sort((a, b) => (b.uses.length > 0) - (a.uses.length > 0) || b.n - a.n
        || a.entity.name.localeCompare(b.entity.name));
      if (picked.length) groups.push({ id, name, rows: picked });
    };
    for (const type of areas.types) take(type.id, ctx.localText(type.name), type.entries);
    for (const list of view.checklists) {
      take(`list:${list.id}`, list.name, [...rows.keys()].filter((ref) => ref.startsWith(`${list.id}/`)));
    }
    return groups;
  }

  function speciesRow({ ref, n, entity, uses }) {
    const on = store.get().species.has(ref);
    const more = uses.length - 1;
    return el("div", { class: "area-species" },
      el("button", {
        type: "button", class: "row", "data-species": ref, "data-focus": ref, "aria-pressed": String(on),
        onclick: () => (on ? ctx.hideSpecies(ref)
          // `fit: false`: the area follows the screen, so the map should stay where it is.
          : ctx.showSpecies(ref, { within: { polygons: polygons() }, fit: false })),
      },
      entity.icon ? el("img", { class: "icon", src: entity.icon, alt: "" }) : el("span", {}),
      el("span", { class: "area-name" }, el("span", {}, entity.name), uses.length ? el("span", { class: "area-need" },
        [t("Needed for {name}", { name: uses[0].name }), more ? t("and {n} more", { n: more }) : ""].join(" ").trim()) : null),
      el("span", { class: "muted" }, on ? t("on the map") : t(n === 1 ? "{n} point" : "{n} points", { n }))),
      on && store.get().species.get(ref).within ? el("button", {
        type: "button", class: "link", "data-focus": `all:${ref}`, onclick: () => ctx.showSpecies(ref),
      }, t("All points")) : null);
  }

  function liveRows() {
    if (failed) return [el("p", { class: "muted" }, failed)];
    if (!counts) return [el("p", { class: "muted" }, t("Loading…"))];
    const groups = grouped();
    if (!groups.length) return [el("p", { class: "muted" }, t("Nothing found"))];
    return groups.map((group, i) => {
      const unfolded = Boolean(query.trim()) || (open ? open.has(group.id) : i === 0);
      const summary = el("summary", {
        "data-focus": `group:${group.id}`,
        onclick: () => {
          open ??= new Set(groups.slice(0, 1).map((g) => g.id));
          if (!open.delete(group.id)) open.add(group.id);
        },
      }, el("h3", {}, group.name), el("span", { class: "muted" }, group.rows.length));
      return el("details", { open: unfolded }, summary, group.rows.map(speciesRow));
    });
  }

  function draw() {
    const shown = isOpen();
    here.setAttribute("aria-pressed", String(shown));
    if (!shown) {
      section.remove();
      choosing = false;
      if (!store.get().panel) areaReturn.key = null;
      ctx.map.showRegions(null);
      clearTimeout(timer);
      asked = "";
      ctx.map.showArea(null);
      return;
    }
    if (!section.isConnected) root.append(section);
    if (!region()) regionId = "";
    if (!hasAreas()) tab = "left";
    choice.hidden = !regions().length;
    const options = [["", t("What's on the screen")], ...regions().map((r) => [r.id, ctx.localText(r.name)])];
    if (select.dataset.options !== JSON.stringify(options)) {
      select.dataset.options = JSON.stringify(options);
      select.replaceChildren(...options.map(([value, name]) => el("option", { value }, name)));
    }
    select.value = regionId;
    status.textContent = region() ? t("The chosen region") : t("Follows the part of the map on the screen");
    ctx.map.showArea(region()?.polygons ?? null);
    ctx.map.showRegions(choosing || regionId ? regions()
      .map((r, i) => ({ id: r.id, polygons: r.polygons, colour: WHERE_COLOURS[i % WHERE_COLOURS.length] }))
      .filter((r) => r.id !== regionId) : null);
    if (store.get().screen === "map" || !seen) seen = { bounds: ctx.map.bounds(), centre: ctx.map.centre() };

    const focus = section.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    const top = root.scrollTop;
    const items = left();
    const tabButton = (id, label) => el("button", {
      type: "button", "aria-pressed": String(tab === id), "data-focus": `tab:${id}`, onclick: () => { tab = id; draw(); },
    }, label);
    tabs.replaceChildren(...[
      tabButton("left", t("Left to find ({n})", { n: items.length })),
      hasAreas() ? tabButton("live", t("Animals and plants")) : null,
    ].filter(Boolean));
    search.hidden = tab !== "live";
    if (tab === "live") request();
    body.replaceChildren(...(tab === "live" ? liveRows() : leftRows(items)));
    root.scrollTop = top;
    if (focus) section.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  ctx.map.onMoveEnd(() => { if (isOpen()) draw(); });
  ctx.map.onClick((at) => {
    // While a point is being placed or moved, the click is the editor's.
    if (!isOpen() || !(choosing || regionId) || document.querySelector("#map.editing")) return;
    const hit = whereRegionAt([at.lat, at.lng], regions());
    if (hit) choose(hit.id);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || !isOpen() || document.querySelector("dialog[open]")) return;
    ctx.closePanel();
  });
  store.subscribe(["panel"], draw);
  // `entities` is already the new one when these arrive.
  store.subscribe(["view", "found", "areas", "species", "speciesGroups", "inventory", "guides", "delivered", "summary"],
    () => { if (isOpen()) draw(); });
  draw();
}
