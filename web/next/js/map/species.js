// The species on the map: which are on, their points as the player may see them, and the dots or
// heat map drawn for them. The rules are web/where.js's.
import { el, notify } from "../dom.js";
import {
  t, tMessage, addWhere, removeWhere, whereAreas, whereDots, whereHeatPoints, whereHidden,
  whereIcon, whereLatLng, whereSpots, WHERE_COLOURS, WHERE_LIMIT,
} from "../legacy.js";
import { readPref, writePref } from "../prefs.js";
import { createHeat } from "./heat.js";

const KEY = "cairn:next:species";

// `host` is the map front: current() is the Leaflet map or null, show(mapId) switches to it.
export function createSpecies(ctx, root, host) {
  const { store } = ctx;
  const heat = createHeat();
  const dots = L.layerGroup();
  let renderer = null;
  let frame = 0;
  let token = 0;
  let closed = []; // the pack's spoiler areas: the view does not carry them
  // Asked again from the server: the original pack stays in main.js.
  const areasReady = ctx.api("GET", ctx.modeUrl())
    .then((pack) => { closed = pack.spoiler_areas || []; })
    .catch((err) => console.warn("Could not load the closed regions", err));

  const active = () => [...store.get().species.values()];
  const publish = (records) => store.set({ species: new Map(records.map((r) => [r.key, r])) });

  // "<list>/<item>" to what the player may see of it now, or null.
  function lookup(key) {
    const [listId, ...rest] = key.split("/");
    const itemId = rest.join("/");
    const list = store.get().view.checklists.find((l) => l.id === listId);
    if (!list?.located?.includes(itemId)) return null;
    const item = list.sections.filter((s) => !s.hidden).flatMap((s) => s.items)
      .find((i) => i.id === itemId && !i.hidden && !i.secret);
    return item ? { key, listId, itemId, name: item.name, entry: item.key } : null;
  }

  function saved() {
    try { return JSON.parse(readPref(KEY) || "{}")[store.get().ref] || []; } catch (_) { return []; }
  }

  function save() {
    let all = {};
    try { all = JSON.parse(readPref(KEY) || "{}"); } catch (_) { /* unreadable: start again */ }
    all[store.get().ref] = active().filter((r) => !r.within).map(({ key, colour }) => ({ key, colour }));
    writePref(KEY, JSON.stringify(all));
  }

  function hiddenRegions(mapId) {
    const { hideLater, reveal, view } = store.get();
    if (!hideLater) return [];
    const level = (id) => view.levels.findIndex((l) => l.id === id);
    return closed.filter((a) => a.map === mapId && level(a.spoiler) > level(reveal)).map((a) => a.polygon);
  }

  const hiddenGroups = () => whereHidden(active(), store.get().speciesGroups);

  function fit(rec) {
    const map = host.current();
    if (!map) return;
    const spots = whereSpots(rec, hiddenGroups(), hiddenRegions(rec.map));
    if (!spots.length) return;
    map.fitBounds(L.latLngBounds(spots.map(whereLatLng)), { padding: [40, 40], maxZoom: map.getMaxZoom() - 2 });
  }

  const imageFor = (rec) => {
    const map = host.current();
    return whereIcon(store.get().view.icons, rec, map.getZoom() >= map.getMaxZoom() - 2);
  };

  function drawHeat() {
    const map = host.current();
    if (!map) return;
    if (store.get().speciesMode !== "heat") { heat.clear(); return; }
    const mapId = host.mapId();
    const summed = active().filter((r) => !r.within && !imageFor(r));
    const hidden = hiddenGroups();
    const regions = hiddenRegions(mapId);
    const points = whereHeatPoints(summed, mapId, hidden, regions);
    heat.draw(map, points, [mapId, [...hidden].sort(), regions.length,
      summed.map((r) => `${r.key}:${r.token}:${r.points.length}`)].join("|"));
  }

  function scheduleHeat() {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; drawHeat(); });
  }

  function tooltip(rec, group) {
    return el("div", {}, el("div", {}, rec.name), group && el("div", { class: "muted" }, group.name));
  }

  // The sheet takes what where.js's nearestWherePoint returns.
  function open(rec, kind, point, group) {
    const { areasLabel, areasSource, note } = rec;
    ctx.openPanel({ type: "entry", key: rec.entry, point: { kind, point, group, layer: { areasLabel, areasSource, note } } });
  }

  function draw() {
    const map = host.current();
    const records = active();
    root.classList.toggle("has-species", records.length > 0);
    dots.clearLayers();
    if (!map) return;
    const hidden = hiddenGroups();
    for (const rec of records) {
      if (rec.loading || rec.map !== host.mapId()) continue;
      const regions = hiddenRegions(rec.map);
      const url = imageFor(rec);
      for (const p of whereAreas(rec, regions)) {
        const ring = L.circleMarker(whereLatLng(p), {
          renderer, radius: 11, weight: 2, dashArray: "4 4", color: rec.colour, fillColor: rec.colour,
          fillOpacity: 0.12, className: "species-area",
        });
        ring.on("click", () => open(rec, "area", p, null));
        dots.addLayer(ring);
      }
      // A species limited to an area, or shown as its picture, is never summed into the heat map.
      if (store.get().speciesMode === "heat" && !url && !rec.within) continue;
      for (const { point, group } of whereDots(rec, hidden, regions)) {
        const filled = Boolean(group?.fill);
        const dot = url
          ? L.marker(whereLatLng(point), {
            keyboard: false,
            icon: L.divIcon({
              className: "species-image", iconSize: [26, 26],
              html: el("span", { style: `border-color:${rec.colour}` }, el("img", { src: url, alt: "" })),
            }),
          })
          : L.circleMarker(whereLatLng(point), {
            renderer, radius: 5, weight: 2, color: rec.colour, fillColor: filled ? rec.colour : "#fff",
            fillOpacity: 0.9, className: "species-dot",
          });
        dot.bindTooltip(() => tooltip(rec, group), { direction: "top" });
        dot.on("click", () => open(rec, "point", point, group));
        dots.addLayer(dot);
      }
    }
    drawHeat();
  }

  function onMap(map) {
    // Above the faded pins. SVG, as a canvas pane would swallow the clicks meant for them.
    map.createPane("species").style.zIndex = 620;
    renderer = L.svg({ pane: "species", padding: 0.5 });
    dots.clearLayers(); // what is left belongs to the removed map
    dots.addTo(map);
    map.on("moveend zoomend resize viewreset", scheduleHeat);
    map.on("zoomstart zoomanim", heat.hide);
    let close = map.getZoom() >= map.getMaxZoom() - 2;
    map.on("zoomend", () => {
      if (close === (map.getZoom() >= map.getMaxZoom() - 2)) return;
      close = !close;
      draw();
    });
    draw();
  }

  async function load(rec) {
    let data;
    try {
      [data] = await Promise.all([
        ctx.api("GET", `${ctx.modeUrl()}/locations/${encodeURIComponent(rec.listId)}/${encodeURIComponent(rec.itemId)}`),
        areasReady,
      ]);
    } catch (err) {
      if (store.get().species.get(rec.key)?.token !== rec.token) return;
      publish(removeWhere(active(), rec.key));
      // A remembered choice stays saved when its request fails during a restore.
      if (rec.restored) console.warn(`Could not load where to find ${rec.name}`, err);
      else {
        save();
        notify(t("Couldn't load where to find {item}: {error}", { item: rec.name, error: tMessage(err.message) }));
      }
      return;
    }
    const current = store.get().species.get(rec.key);
    if (current?.token !== rec.token) return; // turned off meanwhile
    const loaded = {
      ...current, loading: false, map: data.map || host.mapId(), points: data.points || [],
      areas: data.areas || [], groups: data.groups || [], note: data.note || null,
      areasLabel: data.areas_label || null, areasSource: data.areas_source || null,
    };
    // What was restored never switches the map or moves the view.
    if (!loaded.restored) host.show(loaded.map);
    publish(active().map((r) => (r.key === rec.key ? loaded : r)));
    if (!loaded.restored) fit(loaded);
  }

  function add(found, { colour, within = null, restored = false }) {
    const { active: next, dropped } = addWhere(active(), {
      ...found, colour, within, restored, token: ++token, loading: true,
      points: [], areas: [], groups: [], map: null,
    }, WHERE_COLOURS, WHERE_LIMIT);
    publish(next);
    if (dropped.length) {
      notify(t("The map shows {n} at once: {name} was turned off.",
        { n: WHERE_LIMIT, name: dropped.map((r) => r.name).join(", ") }));
    }
    load(next[next.length - 1]);
  }

  function show(key, { within = null } = {}) {
    const found = lookup(key);
    if (!found) return;
    ctx.go("map");
    host.resize();
    const existing = store.get().species.get(key);
    if (!existing) add(found, { within });
    else {
      const rec = { ...existing, within, restored: false };
      if (!rec.loading) host.show(rec.map);
      publish(active().map((r) => (r.key === key ? rec : r)));
      if (!rec.loading) fit(rec);
    }
    save();
  }

  function hide(key) {
    if (!store.get().species.has(key)) return;
    publish(removeWhere(active(), key));
    save();
  }

  // Drops what the reader can no longer see (chapter, progress reset).
  function prune() {
    const kept = active().filter((r) => lookup(r.key));
    if (kept.length === active().length) return;
    publish(kept);
    save();
  }

  store.subscribe(["view"], prune);
  store.subscribe(["species", "speciesMode", "speciesGroups", "view", "hideLater", "reveal"], draw);

  function restore() {
    for (const { key, colour } of saved()) {
      const found = typeof key === "string" && lookup(key);
      if (found) add(found, { colour, restored: true });
    }
  }

  return { show, hide, onMap, restore };
}
