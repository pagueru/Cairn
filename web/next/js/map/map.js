// The map front: the Leaflet map, its pins and counts, and what other fronts ask of it.
import { el, notify } from "../dom.js";
import { t, ICONS, ICON_DOT } from "../legacy.js";
import { readPref } from "../prefs.js";
import { clusterPins, completable, pinSvg, setIcons } from "./pins.js";
import { createSpecies } from "./species.js";

const PIN = 28;
const LANDMARK_PIN = 22;

export function mount(root, ctx) {
  const { store } = ctx;
  const box = root.querySelector("#map");
  const maps = store.get().view.maps;
  if (!maps.length) {
    box.append(el("p", { class: "no-map muted" }, t("This game has no map.")));
    ctx.map = { bounds: () => null, centre: () => null, distance: () => null, onMoveEnd: () => () => {}, onClick() {}, frame() {}, showArea() {}, showRegions() {} };
    ctx.provide("mapView", () => null);
    ctx.provide("regionShape", () => null);
    return;
  }
  setIcons(ICONS, ICON_DOT);

  let map = null;
  let def = null;
  let baseLayer = null;
  const pins = L.layerGroup();
  const area = L.layerGroup();
  const tints = L.layerGroup();
  let tinted = null; // the regions being picked from
  let areaPolygons = null;
  let areaRenderer = null;
  const drawn = new Map(); // key -> { marker, sig }
  const visited = new Set(); // jumped to by "nearest" since the last drag
  const moveListeners = new Set();
  const clickListeners = new Set();

  const closeZoom = () => map.getMaxZoom() - 2;
  const resize = (options) => map.invalidateSize({ animate: false, ...options });
  const species = createSpecies(ctx, root, {
    current: () => map,
    mapId: () => def.id,
    show: (mapId) => setMap(mapId),
    resize: () => resize(),
  });

  function addBase() {
    const id = readPref(`cairn:style:${store.get().view.game.id}:${def.id}`);
    const styles = def.styles || [];
    const style = id ? styles.find((s) => s.id === id) : styles.find((s) => s.default);
    if (def.kind === "image") {
      // The image stays underneath any style: it shows while tiles load and where there are none.
      map.createPane("image").style.zIndex = 150;
      L.imageOverlay(def.url, def.bounds, { attribution: def.attribution, pane: "image" }).addTo(map);
      if (!style) return;
      baseLayer = L.tileLayer(style.url, {
        noWrap: true, keepBuffer: 4, bounds: def.bounds, minZoom: 0, minNativeZoom: 0,
        maxNativeZoom: style.max_zoom ?? def.max_zoom, attribution: style.attribution,
      }).addTo(map);
      return;
    }
    baseLayer = L.tileLayer(style ? style.url : def.url, {
      noWrap: true, keepBuffer: 4, bounds: def.tile_bounds || undefined,
      maxNativeZoom: style?.max_zoom ?? def.max_zoom, attribution: style ? style.attribution : def.attribution,
    }).addTo(map);
    baseLayer.bringToBack();
    paperColour(baseLayer, style?.background || def.background);
  }

  // Where the tiles do not cover the screen, the paper goes on in the colour of its own edge. A
  // server that taints the canvas leaves the pack's background, or the theme's neutral colour.
  function paperColour(layer, fallback) {
    box.style.background = fallback || "var(--panel-2)";
    const edges = L.latLngBounds(def.tile_bounds || def.bounds);
    let done = false;
    const read = ({ tile, coords }) => {
      const bounds = layer._tileCoordsToBounds(coords);
      let side = null;
      if (bounds.getWest() <= edges.getWest()) side = 0;
      else if (bounds.getEast() >= edges.getEast()) side = 1;
      if (side === null) return;
      // A second, CORS-asking copy: the tiles on screen must load whatever the server allows.
      const copy = new Image();
      copy.crossOrigin = "anonymous";
      copy.onload = () => {
        if (done || layer !== baseLayer) return;
        const pen = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
        pen.drawImage(copy, side * (copy.naturalWidth - 1), copy.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
        const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
        if (a < 255) return; // the padding of the pyramid, not paper
        done = true;
        box.style.background = `rgb(${r}, ${g}, ${b})`;
        layer.off("tileload", read);
      };
      copy.src = tile.src;
    };
    layer.on("tileload", read);
  }

  function setMap(id) {
    const next = store.get().view.maps.find((m) => m.id === id);
    if (!next || next.id === def?.id) return;
    if (map) map.remove();
    drawn.clear();
    areaRenderer = null; // it belonged to the removed map
    pins.clearLayers();
    visited.clear();
    box.style.background = "";
    def = next;
    map = L.map(box, {
      crs: L.CRS.Simple,
      minZoom: def.min_zoom,
      maxZoom: def.max_zoom,
      maxBounds: def.bounds,
      maxBoundsViscosity: 0.8,
      bounceAtZoomLimits: false,
      preferCanvas: true,
      attributionControl: true,
      zoomControl: false,
    }).setView(def.center, def.zoom);
    map.attributionControl.setPrefix(false);
    L.control.zoom({ position: "bottomright" }).addTo(map);
    addBase();
    area.clearLayers(); // what is left belongs to the removed map
    area.addTo(map);
    tints.clearLayers();
    tints.addTo(map);
    pins.addTo(map);
    map.on("moveend zoomend resize", draw);
    map.on("moveend", () => moveListeners.forEach((fn) => fn()));
    map.on("dragstart", () => visited.clear());
    map.on("click", (e) => {
      const at = { lat: e.latlng.lat, lng: e.latlng.lng, map: def.id };
      clickListeners.forEach((fn) => fn(at));
    });
    drawArea();
    drawTints();
    draw();
    species.onMap(map);
  }

  const selectedKey = () => (store.get().panel?.type === "point" ? store.get().panel.key : null);
  const category = (id) => store.get().view.categories.find((c) => c.id === id);

  // The markers of this map that the filters let through.
  function shown() {
    const { view, layers, onlyMissing } = store.get();
    return view.markers.filter((m) => m.map === def.id && layers.has(m.category) && !(onlyMissing && m.done));
  }

  function pinIcon(marker, cat, selected) {
    const size = (completable(cat) ? PIN : LANDMARK_PIN) + (selected ? 10 : 0);
    const node = el("span", {});
    node.innerHTML = pinSvg(cat, marker.done, store.get().view.icons); // pins.js escapes the image URL
    return L.divIcon({ className: `pin${selected ? " selected" : ""}`, html: node, iconSize: [size, size] });
  }

  function clusterIcon(count) {
    return L.divIcon({ className: "cluster", html: el("span", {}, count), iconSize: [30, 30] });
  }

  // One line per category: "2 Bones".
  function countByCategory(members) {
    const counts = new Map();
    for (const m of members) counts.set(m.category, (counts.get(m.category) || 0) + 1);
    return el("div", {}, [...counts].map(([id, n]) => el("div", {}, `${n} ${category(id).name}`)));
  }

  function zoomInto(members) {
    const bounds = L.latLngBounds(members.map((m) => [m.lat, m.lng]));
    const fits = map.getBoundsZoom(bounds, false, L.point(80, 80));
    const zoom = Math.max(map.getZoom() + 1, Math.min(fits, closeZoom()));
    map.setView(bounds.getCenter(), Math.min(zoom, map.getMaxZoom()));
  }

  function place(key, sig, at, make) {
    const old = drawn.get(key);
    if (old?.sig === sig) return;
    if (old) pins.removeLayer(old.marker);
    const marker = make(at);
    pins.addLayer(marker);
    drawn.set(key, { marker, sig });
    marker.getElement().dataset.key = key;
  }

  function draw() {
    if (!map) return;
    const zoom = map.getZoom();
    const selected = selectedKey();
    const near = map.getBounds().pad(0.5);
    const list = shown().filter((m) => m.key !== selected);
    // Grouped over the whole map, then culled: culling first would regroup while dragging.
    const points = list.map((marker) => {
      const { x, y } = map.project([marker.lat, marker.lng], zoom);
      return { key: marker.key, x, y, marker };
    });
    const groups = zoom < closeZoom() ? clusterPins(points) : points.map((p) => ({ key: p.key, members: [p] }));
    const chosen = selected && store.get().view.markers.find((m) => m.key === selected && m.map === def.id);
    if (chosen) groups.push({ key: chosen.key, members: [{ marker: chosen }] });

    const want = new Set();
    for (const group of groups) {
      if (group.members.length > 1) {
        const at = map.unproject([group.x, group.y], zoom);
        if (!near.contains(at)) continue;
        const members = group.members.map((p) => p.marker);
        want.add(group.key);
        place(group.key, `${zoom}|${members.length}|${members.map((m) => m.key)}`, at, () => L.marker(at, {
          icon: clusterIcon(members.length), keyboard: false,
        })
          .bindTooltip(() => countByCategory(members), { direction: "top", offset: [0, -14] })
          .on("click", () => zoomInto(members)));
        continue;
      }
      const { marker } = group.members[0];
      const at = [marker.lat, marker.lng];
      const picked = marker.key === selected;
      if (!picked && !near.contains(at)) continue;
      const cat = category(marker.category);
      want.add(marker.key);
      place(marker.key, `${marker.done}|${picked}|${marker.name}|${at}`, at, () => L.marker(at, {
        icon: pinIcon(marker, cat, picked), keyboard: false, riseOnHover: true, zIndexOffset: picked ? 1000 : 0,
      })
        .bindTooltip(() => el("div", {}, el("div", {}, marker.name), el("div", { class: "muted" }, cat.name)),
          { direction: "top", offset: [0, -12] })
        .on("click", () => ctx.openPanel({ type: "point", key: marker.key })));
    }
    for (const [key, { marker }] of drawn) {
      if (!want.has(key)) {
        pins.removeLayer(marker);
        drawn.delete(key);
      }
    }
  }

  // Opens a marker's sheet and centres on it; the sheet first, so the map has its final width.
  function centreOn(marker) {
    ctx.openPanel({ type: "point", key: marker.key });
    resize({ pan: false });
    map.setView([marker.lat, marker.lng], Math.max(map.getZoom(), closeZoom()), { animate: false });
  }

  function focusMarker(key) {
    const marker = store.get().view.markers.find((m) => m.key === key);
    if (!marker) return;
    ctx.go("map");
    setMap(marker.map);
    resize();
    const { layers, onlyMissing } = store.get();
    if (!layers.has(marker.category)) store.set({ layers: new Set([...layers, marker.category]) });
    if (onlyMissing && marker.done) store.set({ onlyMissing: false });
    centreOn(marker);
  }

  function nearest() {
    const list = shown();
    const canBeFound = (m) => completable(category(m.category) || {});
    // With nothing collectable shown (only landmarks), the nearest landmark.
    const findable = list.some(canBeFound);
    const centre = map.getCenter();
    const distance = (m) => (m.lat - centre.lat) ** 2 + (m.lng - centre.lng) ** 2;
    const left = () => list.filter((m) => !visited.has(m.key) && (!findable || (canBeFound(m) && !m.done)))
      .sort((a, b) => distance(a) - distance(b));
    let [marker] = left();
    if (!marker && visited.size) { // been round them all: start again from here
      visited.clear();
      [marker] = left();
    }
    if (!marker) {
      notify(t("Nothing left to find among the markers shown."));
      return;
    }
    visited.add(marker.key);
    centreOn(marker);
  }

  function drawTints() {
    tints.clearLayers();
    for (const { polygons, colour } of tinted ?? []) {
      tints.addLayer(L.polygon(polygons.map((p) => [p]), {
        stroke: false, fillRule: "nonzero", fillColor: colour, fillOpacity: 0.2, interactive: false,
        className: "area-tint", renderer: (areaRenderer ||= L.svg({ padding: 0.5 })),
      }));
    }
  }

  // The outline of the union: regions come triangulated, and an edge two pieces share is inside.
  function drawArea() {
    area.clearLayers();
    if (!areaPolygons) return;
    const edges = new Map();
    for (const polygon of areaPolygons) {
      polygon.forEach((a, i) => {
        const b = polygon[(i + 1) % polygon.length];
        const id = [String(a), String(b)].sort().join("|");
        if (edges.has(id)) edges.delete(id); else edges.set(id, [a, b]);
      });
    }
    const colour = getComputedStyle(root).getPropertyValue("--accent").trim() || "#ffb52e";
    const renderer = (areaRenderer ||= L.svg({ padding: 0.5 }));
    // One layer for all the pieces, so shared borders do not darken the fill.
    area.addLayer(L.polygon(areaPolygons.map((p) => [p]), { stroke: false, fillColor: colour, fillOpacity: 0.16, interactive: false, renderer }));
    area.addLayer(L.polyline([...edges.values()], { color: colour, weight: 2.5, interactive: false, renderer }));
  }

  ctx.map = {
    bounds: () => map.getBounds(),
    centre: () => map.getCenter(),
    distance: (a, b) => map.distance(a, b), // in the map's own units
    onMoveEnd(fn) {
      moveListeners.add(fn);
      return () => moveListeners.delete(fn);
    },
    onClick(fn) { clickListeners.add(fn); }, // a click on the map itself, not on a pin
    // Moves the map to hold the polygons, clear of the buttons over its top edge.
    frame(polygons) {
      resize();
      map.fitBounds(L.latLngBounds(polygons.flat()), {
        paddingTopLeft: [32, 72], paddingBottomRight: [32, 32], maxZoom: closeZoom(),
      });
    },
    showArea(polygons) {
      areaPolygons = polygons?.length ? polygons : null;
      drawArea();
    },
    showRegions(list) { // [{ polygons, colour }] tinted, or null
      tinted = list?.length ? list : null;
      drawTints();
    },
  };

  setMap(maps[0].id);
  document.querySelector("#map-tools")
    .append(el("button", { id: "nearest", class: "btn", type: "button", onclick: nearest }, t("Go to the nearest")));

  ctx.provide("focusMarker", focusMarker);
  ctx.provide("showSpecies", species.show);
  ctx.provide("hideSpecies", species.hide);
  ctx.provide("mapView", () => ({ map: def.id, centre: map.getCenter(), zoom: map.getZoom(), bounds: map.getBounds() }));
  ctx.provide("regionShape", (id) => store.get().areas?.regions.find((r) => r.id === id)?.polygons || null);

  store.subscribe(["view", "layers", "onlyMissing", "panel"], draw);
  let last = store.get();
  store.subscribe(["filtersOpen", "panel", "screen"], (state) => {
    const panelOnly = state.screen === last.screen && state.filtersOpen === last.filtersOpen;
    const opened = state.panel !== last.panel && state.panel?.type === "point" && state.panel.key;
    last = state;
    if (state.screen !== "map") return;
    // After every front has redrawn for the same change.
    requestAnimationFrame(() => {
      resize({ pan: !panelOnly });
      const marker = opened && store.get().view.markers.find((m) => m.key === opened);
      if (!marker) return;
      setMap(marker.map);
      if (!map.getBounds().contains([marker.lat, marker.lng])) map.panTo([marker.lat, marker.lng]);
    });
  });

  species.restore();
}
