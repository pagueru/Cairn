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
const MODES_KEY = "cairn:next:species-modes";

// A choice kept per game and mode, under one key: { "<game>/<mode>": value }.
function remembered(key, ref) {
  try { return JSON.parse(readPref(key) || "{}")[ref]; } catch (_) { return undefined; }
}

function remember(key, ref, value) {
  let all = {};
  try { all = JSON.parse(readPref(key) || "{}") || {}; } catch (_) { /* unreadable: start again */ }
  all[ref] = value;
  writePref(key, JSON.stringify(all));
}

// `host` is the map front: current() is the Leaflet map or null, show(mapId) switches to it.
export function createSpecies(ctx, root, host) {
  const { store } = ctx;
  const heat = createHeat();
  const dots = L.layerGroup();
  const images = new Map(); // url -> Image
  let renderer = null;
  let canvas = null;
  let PictureMarker = null;
  let frame = 0;
  let token = 0;
  const active = () => [...store.get().species.values()];
  const publish = (records) => store.set({ species: new Map(records.map((r) => [r.key, r])) });

  // "<list>/<item>" to what the player may see of it now, or null.
  function lookup(key) {
    const [listId, ...rest] = key.split("/");
    const itemId = rest.join("/");
    const list = store.get().view.checklists.find((l) => l.id === listId);
    if (!list?.located?.includes(itemId)) return null;
    const item = list.sections.filter((s) => !s.hidden).flatMap((s) => s.items)
      .find((i) => i.id === itemId && !i.hidden && (!i.secret || i.done));
    return item ? { key, listId, itemId, name: item.name, entry: item.key } : null;
  }

  const saved = () => remembered(KEY, store.get().ref) || [];

  // One limited to an area is not remembered, unless it already was.
  function save() {
    const before = new Set(saved().map((e) => e.key));
    remember(KEY, store.get().ref, active().filter((r) => !r.within || before.has(r.key))
      .map(({ key, colour }) => ({ key, colour })));
  }

  const hiddenRegions = (mapId) => store.get().view.closedAreas
    .filter((a) => a.map === mapId).map((a) => a.polygon);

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

  function picture(url) {
    let image = images.get(url);
    if (!image) {
      image = new Image();
      image.onload = draw;
      image.src = url;
      images.set(url, image);
    }
    return image;
  }

  // A circle on a canvas with the image on it. No page element per
  // spot, and Leaflet draws only those on screen, so thousands of spots stay cheap.
  function pictureMarker(latlng, options) {
    PictureMarker ||= L.CircleMarker.extend({
      _updatePath() {
        const on = this._renderer;
        if (!on._drawing || this._empty()) return;
        on._updateCircle(this);
        const { image, radius } = this.options;
        if (!image.complete || !image.naturalWidth) return;
        const scale = (radius * 1.6) / Math.max(image.naturalWidth, image.naturalHeight);
        const w = image.naturalWidth * scale;
        const h = image.naturalHeight * scale;
        on._ctx.drawImage(image, this._point.x - w / 2, this._point.y - h / 2, w, h);
      },
    });
    return new PictureMarker(latlng, options);
  }

  function addSpot(dot, rec, point, group) {
    dot.bindTooltip(() => tooltip(rec, group), { direction: "top" });
    dot.on("click", () => open(rec, "point", point, group));
    dots.addLayer(dot);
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
      for (const p of whereAreas(rec, regions)) {
        const ring = L.circleMarker(whereLatLng(p), {
          renderer, radius: 11, weight: 2, dashArray: "4 4", color: rec.colour, fillColor: rec.colour,
          fillOpacity: 0.12, className: "species-area", bubblingMouseEvents: false,
        });
        ring.on("click", () => open(rec, "area", p, null));
        dots.addLayer(ring);
      }
      const url = imageFor(rec);
      const close = map.getZoom() >= map.getMaxZoom() - 2;
      // A species limited to an area, or shown as its picture, is never summed into the heat map.
      if (!url && !rec.within && store.get().speciesMode === "heat") continue;
      for (const { point, group } of whereDots(rec, hidden, regions)) {
        const fill = group?.fill ? rec.colour : null;
        addSpot(url
          ? pictureMarker(whereLatLng(point), {
            renderer: canvas, radius: 12, weight: 2, color: rec.colour, fillColor: fill || "#1b1b1b",
            fillOpacity: 0.85, image: picture(url), bubblingMouseEvents: false,
          })
          : L.circleMarker(whereLatLng(point), {
            renderer, radius: close ? 8 : 6, weight: 2.5, color: rec.colour, fillColor: fill || "#fff",
            fillOpacity: 0.9, className: "species-dot", bubblingMouseEvents: false,
          }), rec, point, group);
      }
    }
    drawHeat();
  }

  function onMap(map) {
    // Under the pins, so a dot never covers one. SVG, as a canvas pane would swallow their clicks.
    map.createPane("species").style.zIndex = 590;
    renderer = L.svg({ pane: "species", padding: 0.5 });
    dots.clearLayers(); // what is left belongs to the removed map
    // Under the pins, so the canvas never takes their clicks.
    map.createPane("pictures").style.zIndex = 450;
    canvas = L.canvas({ pane: "pictures" });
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

  const fetchPoints = (rec) => ctx.api("GET",
    `${ctx.modeUrl()}/locations/${encodeURIComponent(rec.listId)}/${encodeURIComponent(rec.itemId)}`)
    .then((data) => ({ rec, data }), (err) => ({ rec, err }));

  // Puts the answers in the records at once, so several draw the map one time.
  async function load(asked) {
    const answers = await Promise.all(asked.map(fetchPoints));
    let records = active();
    const fresh = [];
    for (const { rec, data, err } of answers) {
      const current = records.find((r) => r.key === rec.key);
      if (current?.token !== rec.token) continue; // turned off meanwhile
      if (err) {
        records = removeWhere(records, rec.key);
        // A remembered choice stays saved when its request fails during a restore.
        if (current.restored) console.warn(`Could not load where to find ${rec.name}`, err);
        else notify(t("Couldn't load where to find {item}: {error}", { item: rec.name, error: tMessage(err.message) }));
        continue;
      }
      const loaded = {
        ...current, loading: false, map: data.map || host.mapId(), points: data.points || [],
        areas: data.areas || [], groups: data.groups || [], note: data.note || null,
        areasLabel: data.areas_label || null, areasSource: data.areas_source || null,
      };
      // What was restored never switches the map or moves the view.
      if (!loaded.restored) {
        host.show(loaded.map);
        if (!loaded.still) fresh.push(loaded);
      }
      records = records.map((r) => (r.key === rec.key ? loaded : r));
    }
    publish(records);
    fresh.forEach(fit);
  }

  const blank = (found, { colour, within = null, restored = false, fit = true }) => ({
    ...found, colour, within, restored, still: !fit, token: ++token, loading: true, points: [], areas: [], groups: [], map: null,
  });

  function add(found, options) {
    const { active: next, dropped } = addWhere(active(), blank(found, options), WHERE_COLOURS, WHERE_LIMIT);
    publish(next);
    if (dropped.length) {
      notify(t("The map shows {n} at once: {name} was turned off.",
        { n: WHERE_LIMIT, name: dropped.map((r) => r.name).join(", ") }));
    }
    load([next[next.length - 1]]);
  }

  // `fit: false` turns it on and leaves the view as it is.
  function show(key, { within = null, fit: framed = true } = {}) {
    const found = lookup(key);
    if (!found) return;
    ctx.go("map");
    host.resize();
    const existing = store.get().species.get(key);
    if (!existing) add(found, { within, fit: framed });
    else {
      const rec = { ...existing, within, restored: false, still: !framed };
      if (!rec.loading) host.show(rec.map);
      publish(active().map((r) => (r.key === key ? rec : r)));
      if (!rec.loading && framed) fit(rec);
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
  store.subscribe(["species", "speciesMode", "speciesGroups", "view"], draw);
  store.subscribe(["speciesGroups"], (s) => remember(MODES_KEY, s.ref, s.speciesGroups));

  function restore() {
    const groups = Object.entries(remembered(MODES_KEY, store.get().ref) || {})
      .filter(([, on]) => typeof on === "boolean");
    if (groups.length) store.set({ speciesGroups: Object.fromEntries(groups) });
    let records = [];
    for (const { key, colour } of saved()) {
      const found = typeof key === "string" && lookup(key);
      if (found) records = addWhere(records, blank(found, { colour, restored: true }), WHERE_COLOURS, WHERE_LIMIT).active;
    }
    if (!records.length) return;
    publish(records);
    load(records);
  }

  return { show, hide, onMap, restore };
}
