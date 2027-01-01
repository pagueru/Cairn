// Cairn web UI: a generic renderer over a game pack served by the API.
"use strict";

const $ = (sel) => document.querySelector(sel);

const state = {
  config: { editing: false },
  pack: null,
  language: "en", // language the pack is shown in
  catalogue: null, // the chosen language's translation, null in English
  categories: new Map(), // id -> category
  found: new Set(), // keys of done items
  mapId: null, // map currently shown
  view: "map", // "map" or "checklist"
  reveal: null, // furthest spoiler level id shown
  sources: {}, // item key -> sync source ("steam") for items a sync ticked
  notes: {}, // item key -> the player's own note
  steam: { available: false, last_sync: null },
  steamId: null,
  me: null, // signed-in player when sign-in is on
  summary: null,
  visible: new Set(), // category ids shown on the map
  variant: "",
  hideFound: false,
  hideLater: true, // hide pins in regions past the reveal level
  editMode: false,
  moving: null, // marker key being relocated
  layers: new Map(), // marker key -> Leaflet layer
  where: [], // checklist entries shown on the map, oldest first
  inventory: null, // what the last imported save holds; null when the mode has no inventory
  delivered: {}, // item guide: item key -> {ingredient id: how many delivered}
  areas: noAreas(), // species types, regions, mode groups and deposit guides
  counts: {}, // "<list>/<item>" -> spawn points, with the mode boxes and closed regions applied
};

// A function, since state above is built before the constants further down.
function noAreas() {
  return { types: [], regions: [], circle: null, groups: [], deposit_groups: [] };
}

let countsKey = ""; // what state.counts was fetched for
let whereNotice = ""; // says which entry the limit turned off
// "What lives here": open panel, its mode, the chosen area and the counts inside it.
const lives = { open: false, mode: "region", area: null, counts: null, note: "", panel: null, shape: null, tints: null, radius: 0 };

let map = null;
let baseLayer = null;
let markerLayer = null;
let hintEl = null;
let wherePopup = null; // popup open on a clicked spot
let wherePopupGroups = new Set(); // ids of the groups shown in that popup
let whereToken = 0; // each fetch gets one, so a late answer never draws
let whereLoadSeq = 0; // bumped when a mode is left
let whereQuery = ""; // the block's search, in memory only
let whereGroupChoice = {}; // the reader's explicit group switches, { id: true|false }
let whereDisplay = "points"; // the dots, every time the page opens; "heat" draws the summed heat map
let whereHeatCanvas = null; // the single canvas summing the active entries' visible points
let whereHeatLow = null; // half-size colour canvas reused on each draw
let whereHeatAcc = null; // float density grid, one value per low-resolution pixel
let whereHeatImage = null; // ImageData reused for the colour grid
let whereHeatFrame = 0; // pending animation frame after the map settles
let whereHeatRef = 0; // intensity mapped to full colour, kept while panning
let whereHeatKey = ""; // data, filters and zoom the reference was computed for

// ---------- helpers ----------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    showSignIn();
    throw new Error(t("Please sign in."));
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const j = await res.json();
      detail = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail);
    } catch (_) { /* not JSON: a proxy's error page, say */ }
    throw new Error(detail || t("the server answered {status}", { status: res.status }));
  }
  return res.status === 204 ? null : res.json();
}

function modeRef() {
  return `${state.pack.game.id}/${state.pack.id}`;
}

function modeUrl() {
  return `/api/games/${encodeURIComponent(state.pack.game.id)}/modes/${encodeURIComponent(state.pack.id)}`;
}

function markerUrl(marker) {
  return `${modeUrl()}/markers/${encodeURIComponent(marker.category)}/${encodeURIComponent(marker.id)}`;
}

function currentMap() {
  return state.pack.maps.find((m) => m.id === state.mapId) || null;
}

function storageKey() {
  return `cairn:${modeRef()}:view`;
}

function saveView() {
  try {
    localStorage.setItem(storageKey(), JSON.stringify({
      visible: [...state.visible], known: [...state.categories.keys()], variant: state.variant, hideFound: state.hideFound, hideLater: state.hideLater, mapId: state.mapId, view: state.view,
    }));
  } catch (_) { /* storage unavailable */ }
}

function loadView() {
  try {
    return JSON.parse(localStorage.getItem(storageKey()) || "null");
  } catch (_) {
    return null;
  }
}

function safeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch (_) {
    return null;
  }
}

// ---------- map ----------

function setupMap() {
  const cfg = currentMap();
  if (map) {
    detachWhereLayers();
    removeWhereHeat();
    map.remove();
    map = null;
    baseLayer = null;
  }
  if (!cfg) return;
  map = L.map("map", {
    crs: L.CRS.Simple,
    minZoom: cfg.min_zoom,
    maxZoom: cfg.max_zoom,
    maxBounds: cfg.bounds,
    maxBoundsViscosity: 0.8,
    // A pinch stops at the zoom limits. Letting it overshoot and bounce back made phones ask for
    // tile zooms that don't exist, and the map went blank at the closest zoom.
    bounceAtZoomLimits: false,
    preferCanvas: true,
    attributionControl: true,
  }).setView(cfg.center, cfg.zoom);
  map.attributionControl.setPrefix(false);

  if (cfg.kind === "image") {
    // The image stays underneath any style: it shows while tiles load and where there are none.
    // Its own pane below the tile pane, so a style's tiles draw over it.
    map.createPane("image").style.zIndex = 150;
    L.imageOverlay(cfg.url, cfg.bounds, { attribution: cfg.attribution, pane: "image" }).addTo(map);
  }
  applyStyle();

  markerLayer = L.layerGroup().addTo(map);
  map.on("click", onMapClick);
  nearestControl().addTo(map);
  nearestVisited = new Set();
  map.on("dragstart", () => nearestVisited.clear());
  nearbyPanel = null;
  map.on("moveend", renderNearby);
  map.on("zoomend moveend", onMapMoved);
  if (state.areas.circle || state.areas.regions.length) livesControl().addTo(map);
  map.on("moveend zoomend resize viewreset", scheduleWhereHeat);
  map.on("zoomstart zoomanim", hideWhereHeat);
  if (nearbyOpen()) openNearby();
  drawWhereLayers();
  drawArea();
}

// ---------- Nearest unfound ----------

// Markers already jumped to since the map was last dragged: pressing again moves on to the next nearest.
let nearestVisited = new Set();

function canBeFound(marker) {
  const cat = state.categories.get(marker.category);
  return Boolean(cat && (cat.tracked || ownerOf(marker.category)));
}

function nearestUnfound() {
  const centre = map.getCenter();
  // Unfound collectables among the markers shown; with none of those shown (only landmarks,
  // such as trappers), the nearest landmark instead.
  const findable = state.pack.markers.some((m) => isShown(m) && canBeFound(m));
  let best = null;
  let bestDistance = Infinity;
  for (const marker of state.pack.markers) {
    if (!isShown(marker) || (findable && (!canBeFound(marker) || state.found.has(doneKey(marker))))) continue;
    if (nearestVisited.has(marker.key)) continue;
    const d = (marker.lat - centre.lat) ** 2 + (marker.lng - centre.lng) ** 2;
    if (d < bestDistance) { best = marker; bestDistance = d; }
  }
  return best;
}

function goToNearestUnfound() {
  if (!map) return;
  let marker = nearestUnfound();
  if (!marker && nearestVisited.size) {  // been round them all: start again from here
    nearestVisited.clear();
    marker = nearestUnfound();
  }
  if (!marker) {
    setHint(t("Nothing left to find among the markers shown."));
    const shown = hintEl;
    setTimeout(() => { if (hintEl === shown) setHint(null); }, 3000);
    return;
  }
  nearestVisited.add(marker.key);
  openMarker(marker);
}

function nearestControl() {
  const control = L.control({ position: "topleft" });
  control.onAdd = () => {
    const bar = L.DomUtil.create("div", "leaflet-bar nearest-control");
    const button = el("a", {
      href: "#", role: "button", title: t("Nearest unfound marker to the middle of the map (press again for the next; with only landmarks shown, the nearest landmark)"),
      "aria-label": t("Nearest unfound marker"),
      onclick: (e) => { e.preventDefault(); goToNearestUnfound(); },
    }, "⌖");
    const list = el("a", {
      href: "#", role: "button", title: t("What's left near the middle of the map, of every kind"),
      "aria-label": t("What's left near here"),
      onclick: (e) => { e.preventDefault(); if (nearbyPanel) closeNearby(); else openNearby(); },
    }, "☰");
    bar.append(button, list);
    L.DomEvent.disableClickPropagation(bar);
    return bar;
  };
  return control;
}

// ---------- What's left near here ----------

// The closest unfound markers to the middle of the map, in every tracked category (shown or
// not), so an area can be cleared before moving on. Follows the map as it moves.
const NEARBY_COUNT = 15;
let nearbyPanel = null;

function nearbyOpen() {
  try { return localStorage.getItem("cairn:nearby") === "1"; } catch (_) { return false; }
}

function openNearby() {
  if (!map || nearbyPanel) return;
  nearbyPanel = L.control({ position: "topright" });
  nearbyPanel.onAdd = () => {
    const box = L.DomUtil.create("div", "nearby-panel");
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.disableScrollPropagation(box);
    return box;
  };
  nearbyPanel.addTo(map);
  try { localStorage.setItem("cairn:nearby", "1"); } catch (_) { /* ignore */ }
  renderNearby();
}

function closeNearby() {
  if (nearbyPanel) nearbyPanel.remove();
  nearbyPanel = null;
  try { localStorage.removeItem("cairn:nearby"); } catch (_) { /* ignore */ }
}

// Map units to a distance people read, when the map says how many metres one unit is.
function nearbyDistance(units) {
  const scale = currentMap() && currentMap().metres_per_unit;
  if (!scale) return "";
  const m = units * scale;
  return m < 1000 ? `${Math.round(m / 10) * 10 || 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

// Compass direction from the middle of the map (north is up; lat grows northwards).
function nearbyBearing(dLat, dLng) {
  const deg = (Math.atan2(dLng, dLat) * 180 / Math.PI + 360) % 360;
  return t(["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(deg / 45) % 8]);
}

function nearbyMarkers() {
  const centre = map.getCenter();
  const out = [];
  for (const marker of state.pack.markers) {
    if (marker.map !== state.mapId || isSpoilerHidden(marker) || !canBeFound(marker) || state.found.has(doneKey(marker))) continue;
    if (state.variant && marker.variant !== null && marker.variant !== state.variant) continue;
    const dLat = marker.lat - centre.lat, dLng = marker.lng - centre.lng;
    out.push({ marker, dLat, dLng, d: Math.hypot(dLat, dLng) });
  }
  out.sort((a, b) => a.d - b.d);
  return out.slice(0, NEARBY_COUNT);
}

function renderNearby() {
  if (!nearbyPanel || !map) return;
  const box = nearbyPanel.getContainer();
  const head = el("div", { class: "nearby-head" }, el("strong", {}, t("Left near here")),
    el("button", { type: "button", class: "link", "aria-label": t("Close"), onclick: closeNearby }, "×"));
  const rows = nearbyMarkers();
  if (!rows.length) {
    box.replaceChildren(head, el("p", { class: "nearby-empty" }, t("Nothing left to find on this map.")));
    return;
  }
  box.replaceChildren(head, el("ol", {}, ...rows.map(({ marker, dLat, dLng, d }) => {
    const cat = state.categories.get(marker.category);
    const where = d < 1e-6 ? t("here") : [nearbyDistance(d), nearbyBearing(dLat, dLng)].filter(Boolean).join(" ");
    // After the click is done: the list is redrawn, and Leaflet would take a click on a button no
    // longer in the panel for a click on the map, which closes the marker's popup.
    return el("li", {}, el("button", { type: "button", onclick: () => setTimeout(() => goToNearby(marker)) },
      el("span", { class: "dot", style: `background:${cat.colour}` }),
      el("span", { class: "nearby-name" }, marker.name,
        el("span", { class: "nearby-cat" }, state.visible.has(cat.id) ? cat.name : t("{name} (hidden)", { name: cat.name }))),
      el("span", { class: "nearby-where" }, where)));
  })));
}

function goToNearby(marker) {
  if (!state.visible.has(marker.category)) {  // show its category, as picking it from the list asks
    state.visible.add(marker.category);
    saveView();
    renderSidebar();
    renderMarkers();
  }
  openMarker(marker);
}

// ---------- game picker ----------

// The sidebar shows the current game's logo (a button that opens a list of every game, with
// this profile's progress) and, for a game with several modes, a tab per mode. This browser
// remembers the last mode used in each game and the last game, to come back to.
const LAST_REF_KEY = "cairn:last";
const lastModeKey = (gameId) => `cairn:last-mode:${gameId}`;

function remembered(key) {
  try { return localStorage.getItem(key); } catch (_) { return null; }
}

function remember(key, value) {
  try { localStorage.setItem(key, value); } catch (_) { /* storage unavailable */ }
}

function currentGame() {
  return (state.games || []).find((g) => g.id === state.pack.game.id);
}

function modeTitle() {
  const game = currentGame();
  return game && game.modes.length > 1 ? `${state.pack.game.name} – ${state.pack.name}` : state.pack.game.name;
}

function renderModeTabs() {
  const game = currentGame();
  const tabs = $("#mode-tabs");
  tabs.hidden = !game || game.modes.length < 2;
  if (tabs.hidden) { tabs.replaceChildren(); return; }
  tabs.replaceChildren(...game.modes.map((m) => el("button", {
    type: "button",
    "aria-pressed": String(m.id === state.pack.id),
    onclick: () => { if (m.id !== state.pack.id) loadPack(`${game.id}/${m.id}`); },
  }, m.id === state.pack.id ? state.pack.name : m.name)));
}

function setupGamePicker(refs) {
  const button = $("#game-switch");
  const menu = $("#game-menu");
  const close = (focus = false) => {
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (focus) button.focus();
  };
  const open = async () => {
    renderGameMenu(null);
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    const first = menu.querySelector('[aria-current="true"]') || menu.querySelector("button");
    if (first) first.focus();
    try { if (!menu.hidden) renderGameMenu(await api("GET", "/api/overview"), true); } catch (_) { /* rows without progress */ }
  };
  button.addEventListener("click", () => (menu.hidden ? open() : close()));
  // Click elsewhere or Escape closes it; arrow keys move between games.
  document.addEventListener("click", (e) => { if (!menu.hidden && !e.target.closest(".game-switch-wrap")) close(); });
  menu.addEventListener("keydown", (e) => {
    const rows = [...menu.querySelectorAll("button")];
    const i = rows.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); close(true); }
    else if (e.key === "ArrowDown") { e.preventDefault(); rows[(i + 1) % rows.length].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); rows[(i - 1 + rows.length) % rows.length].focus(); }
  });
  menu.pick = (game) => {
    close(true);
    const mode = remembered(lastModeKey(game.id));
    const ref = refs.includes(`${game.id}/${mode}`) ? `${game.id}/${mode}` : `${game.id}/${game.modes[0].id}`;
    if (ref !== modeRef()) loadPack(ref);
  };
}

// A row per game: its Steam header art, small (else its initials), its name and this profile's
// progress over all its modes.
function renderGameMenu(overview, keepFocus = false) {
  const menu = $("#game-menu");
  const focused = keepFocus && menu.contains(document.activeElement) ? document.activeElement.dataset.game : null;
  const current = state.pack && state.pack.game.id;
  const initials = (name) => el("span", { class: "game-thumb game-initials" },
    name.split(/\s+/).filter((w) => /^[A-Z0-9]/.test(w)).map((w) => w[0]).join("").slice(0, 3));
  menu.replaceChildren(...state.games.map((g) => {
    const thumb = g.steam_app_id ? el("img", {
      class: "game-thumb", alt: "", loading: "lazy", referrerpolicy: "no-referrer",
      src: `${STEAM_ART}/${encodeURIComponent(g.steam_app_id)}/header.jpg`,
      onerror: (e) => e.currentTarget.replaceWith(initials(g.name)),
    }) : initials(g.name);
    let done = 0, total = 0;
    for (const m of g.modes) {
      const p = overview && overview[`${g.id}/${m.id}`];
      if (p) { done += p.done; total += p.total; }
    }
    const pct = total ? Math.round((1000 * done) / total) / 10 : 0;
    return el("button", {
      type: "button", class: "game-row", "data-game": g.id, "aria-current": String(g.id === current),
      onclick: () => menu.pick(g),
    }, thumb,
      el("span", { class: "game-row-name" }, g.name),
      el("span", { class: "count" }, overview ? `${pct}%` : ""),
      el("div", { class: "bar" }, el("div", { style: `width:${pct}%` })));
  }));
  if (focused) { const row = menu.querySelector(`[data-game="${CSS.escape(focused)}"]`); if (row) row.focus(); }
}

// ---------- each game's look ----------

const STEAM_ART = "https://cdn.cloudflare.steamstatic.com/steam/apps";

// The game's colours (game.yaml theme:) and, for a game on Steam, its logo and banner,
// which the browser loads from Steam's CDN. A game without a theme keeps Cairn's colours.
function applyGameLook(game) {
  const root = document.documentElement.style;
  applyTheme(game.theme || {});

  const app = game.platforms && game.platforms.steam && game.platforms.steam.app_id;
  const logo = $("#game-logo");
  const name = $("#game-name");
  name.textContent = game.name;
  name.hidden = false;
  logo.hidden = true;
  if (app) {
    logo.onload = () => { logo.hidden = false; name.hidden = true; };
    logo.onerror = () => { logo.hidden = true; name.hidden = false; };
    logo.alt = game.name;
    logo.src = `${STEAM_ART}/${encodeURIComponent(app)}/logo.png`;
  } else {
    logo.removeAttribute("src");
  }
  if (app) root.setProperty("--hero", `url("${STEAM_ART}/${encodeURIComponent(app)}/library_hero.jpg")`);
  else root.removeProperty("--hero");
}

// ---------- map styles ----------

// A map can offer other looks (packs, or the server's own map-styles.yaml). On an image map a
// style is a tile pyramid over the image's pixels, drawn on top of the image.
// The choice is per game and map, so it holds across a game's modes.
function styleKey(cfg) {
  return `cairn:style:${state.pack.game.id}:${cfg.id}`;
}

function currentStyle(cfg) {
  const styles = cfg.styles || [];
  let id = null;
  try { id = localStorage.getItem(styleKey(cfg)); } catch (_) { /* storage unavailable */ }
  if (!id) return styles.find((s) => s.default) || null;
  return styles.find((s) => s.id === id) || null;
}

function applyStyle() {
  const cfg = currentMap();
  if (!map || !cfg) return;
  const style = currentStyle(cfg);
  if (baseLayer) map.removeLayer(baseLayer);
  baseLayer = null;
  if (cfg.kind === "image") {
    if (!style) return;
    baseLayer = L.tileLayer(style.url, {
      noWrap: true,
      keepBuffer: 4,
      bounds: cfg.bounds,
      minZoom: 0,  // zoomed further out, the image alone is as sharp
      minNativeZoom: 0,
      maxNativeZoom: style.max_zoom ?? cfg.max_zoom,
      attribution: style.attribution,
    });
    baseLayer.addTo(map);
    return;
  }
  baseLayer = L.tileLayer(style ? style.url : cfg.url, {
    noWrap: true,
    keepBuffer: 4,  // keep more tiles around the view, so short pans don't reload
    bounds: cfg.tile_bounds || undefined,
    // Never ask for tiles past the map's closest zoom: past it, scale those up.
    maxNativeZoom: (style && style.max_zoom) ?? cfg.max_zoom,
    attribution: style ? style.attribution : cfg.attribution,
  });
  baseLayer.addTo(map);
  baseLayer.bringToBack();
  $("#map").style.background = style && style.background ? style.background : "";
}

function renderStylePicker() {
  const cfg = currentMap();
  const styles = cfg ? cfg.styles || [] : [];
  $("#style-wrap").hidden = !styles.length || !mapShown();
  if (!styles.length) return;
  const sel = $("#style-select");
  // On an image map the first choice is the image alone.
  sel.replaceChildren(el("option", { value: "default" }, cfg.kind === "image" ? t("Image") : t("Default")), ...styles.map((s) => el("option", { value: s.id }, s.name)));
  const style = currentStyle(cfg);
  sel.value = style ? style.id : "default";
}

// A checklist can own a marker category: its pins are the checklist's items, so a pin is
// found when its item is done, and marking the pin found ticks the item. A pin is the entry of
// its id, or the one its item names (several pins can be one entry: a book's copies).
function ownerOf(categoryId) {
  return state.pack.checklists.find((l) => l.markers === categoryId) || null;
}

function doneKey(marker) {
  const owner = ownerOf(marker.category);
  return owner ? `check:${owner.id}/${marker.item || marker.id}` : marker.key;
}

function markerStyle(marker) {
  const cat = state.categories.get(marker.category);
  const found = state.found.has(doneKey(marker));
  return {
    radius: cat.tracked ? 6 : 5,
    color: found ? "#000" : "#111",
    weight: 1,
    fillColor: cat.colour,
    fillOpacity: found ? 0.25 : 0.95,
    opacity: found ? 0.4 : 1,
  };
}

// Zoomed in, markers are map pins with their category's icon, the point on the spot; further
// out they are dots, where pins would pile up. Pins are page elements, so only those near the
// view are made (syncMarkers); dots are drawn on one canvas, all of them.
const PIN_W = 26, PIN_H = 34, LANDMARK_PIN_W = 22, LANDMARK_PIN_H = 29;

function pinZoom() { return map.getMaxZoom() - 2; }

function pinIcon(marker) {
  const cat = state.categories.get(marker.category);
  const found = state.found.has(doneKey(marker));
  const [w, h] = cat.tracked ? [PIN_W, PIN_H] : [LANDMARK_PIN_W, LANDMARK_PIN_H];
  const image = (state.pack.icons || {})[`category/${cat.id}`];
  const art = (cat.icon && ICONS[cat.icon]) || ICON_DOT;
  const html = `<svg class="pin${found ? " found" : ""}" viewBox="0 0 32 42" aria-hidden="true">`
    + `<path d="M16 41C16 41 3 26 3 16a13 13 0 0 1 26 0c0 10-13 25-13 25z" fill="${cat.colour}" stroke="#111" stroke-width="1.5"/>`
    + (image
      ? `<image href="${image}" x="6" y="6" width="20" height="20"/></svg>`
      : `<g transform="translate(7 7) scale(.75)" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${art}</g></svg>`);
  return L.divIcon({ className: "pin-icon", html, iconSize: [w, h], iconAnchor: [w / 2, h], popupAnchor: [0, -h + 2], tooltipAnchor: [0, -h] });
}

function makeLayer(marker) {
  const at = [marker.lat, marker.lng];
  const layer = state.pinned
    ? L.marker(at, { icon: pinIcon(marker), riseOnHover: true, keyboard: false })
    : L.circleMarker(at, markerStyle(marker));
  layer.bindTooltip(marker.name, state.pinned ? { direction: "top" } : { direction: "top", offset: [0, -6] });
  layer.bindPopup(() => popupFor(marker), { maxWidth: 320 });
  layer.addTo(markerLayer);
  state.layers.set(marker.key, layer);
  return layer;
}

// The marker's layer, made if it is shown but not near the view yet.
function layerFor(marker) {
  return state.layers.get(marker.key) || (isShown(marker) ? makeLayer(marker) : null);
}

// Pins: add those near the view, drop those far from it (never one with its popup open).
function syncMarkers() {
  const near = state.pinned ? map.getBounds().pad(0.5) : null;
  const want = new Set();
  for (const marker of state.pack.markers) {
    if (!isShown(marker) || (near && !near.contains([marker.lat, marker.lng]))) continue;
    want.add(marker.key);
    if (!state.layers.has(marker.key)) makeLayer(marker);
  }
  for (const [key, layer] of state.layers) {
    if (!want.has(key) && !layer.isPopupOpen()) {
      markerLayer.removeLayer(layer);
      state.layers.delete(key);
    }
  }
}

function onMapMoved() {
  if (!map) return;
  if ((map.getZoom() >= pinZoom()) !== state.pinned) {  // crossed between dots and pins
    renderMarkers();
    if (state.where.length) redrawWhereLayers(whereHidden(state.where, whereGroupChoice));
  } else if (state.pinned) syncMarkers();
}

// Go to a marker and open it.
function openMarker(marker) {
  if (isSpoilerHidden(marker)) return;
  map.closePopup();
  map.setView([marker.lat, marker.lng], Math.max(map.getZoom(), map.getMaxZoom() - 2));
  const layer = layerFor(marker);
  if (layer) layer.openPopup();
}

function isShown(marker) {
  if (marker.map !== state.mapId) return false;
  if (isSpoilerHidden(marker)) return false;
  if (!state.visible.has(marker.category)) return false;
  if (state.variant && marker.variant !== null && marker.variant !== state.variant) return false;
  if (state.hideFound && state.found.has(doneKey(marker))) return false;
  return true;
}

function renderMarkers() {
  if (!map) return;
  $("#hide-later-wrap").hidden = !(state.pack.spoiler_areas || []).some((a) => isHidden(a.spoiler));
  // A popup open now (say, one just opened before the zoom crossed into pins) stays open.
  const open = [...state.layers].find(([, layer]) => layer.isPopupOpen());
  markerLayer.clearLayers();
  state.layers.clear();
  state.pinned = map.getZoom() >= pinZoom();
  syncMarkers();
  if (open) {
    const marker = state.pack.markers.find((m) => m.key === open[0]);
    const layer = marker && layerFor(marker);
    if (layer) layer.openPopup();
  }
  renderNearby();
}

function refreshMarker(marker) {
  const layer = state.layers.get(marker.key);
  if (!isShown(marker)) {
    if (layer) {
      markerLayer.removeLayer(layer);
      state.layers.delete(marker.key);
    }
    return;
  }
  if (layer && state.pinned) layer.setIcon(pinIcon(marker));
  else if (layer) layer.setStyle(markerStyle(marker));
  else renderMarkers();
}

function popupFor(marker) {
  const cat = state.categories.get(marker.category);
  const found = state.found.has(doneKey(marker));
  const variantLabel = state.pack.variant ? state.pack.variant.label : t("Variant");
  const links = marker.links.map(safeUrl).filter(Boolean);

  const actions = el("div", { class: "actions" });
  if (cat.tracked || ownerOf(cat.id)) {
    actions.append(el("button", {
      type: "button",
      class: found ? "" : "primary",
      onclick: () => toggleFound(marker),
    }, found ? t("Mark not found") : t("Mark found")));
  }
  if (state.editMode) {
    actions.append(
      el("button", { type: "button", onclick: (e) => showEditForm(marker, e.target.closest(".popup")) }, t("Edit")),
      el("button", { type: "button", onclick: () => startMove(marker) }, t("Move")),
      el("button", { type: "button", class: "danger", onclick: () => deleteMarker(marker) }, t("Delete")),
    );
  }

  return el("div", { class: "popup" },
    el("h3", {}, marker.name),
    el("div", { class: "meta" },
      cat.name,
      marker.variant !== null ? ` · ${t("{label} {value}", { label: variantLabel, value: marker.variant })}` : "",
      found ? ` · ${t("Found")}` : ""),
    marker.notes ? el("p", {}, marker.notes) : null,
    cat.description ? el("p", { class: "meta" }, cat.description) : null,
    links.length ? el("p", {}, links.map((u, i) =>
      el("a", { href: u, target: "_blank", rel: "noopener noreferrer" }, links.length > 1 ? `${t("Link {n}", { n: i + 1 })} ` : t("Video / link")))) : null,
    noteBox(doneKey(marker)),
    actions,
  );
}

// ---------- progress ----------

async function toggleFound(marker) {
  const key = doneKey(marker);
  const nowFound = !state.found.has(key);
  const before = state.reveal;
  try {
    const r = await api("PUT", `${modeUrl()}/progress`, { item: key, done: nowFound });
    state.summary = r;
    if (r.reveal) state.reveal = r.reveal;
  } catch (err) {
    alert(t("Could not save: {error}", { error: tMessage(err.message) }));
    return;
  }
  if (nowFound) state.found.add(key);
  else state.found.delete(key);
  applyNeeds();
  map.closePopup();
  if (state.reveal !== before) {
    // Ticking a pin a checklist owns can reveal a level: show every pin it uncovers.
    if (state.pack.spoilers) $("#spoiler-select").value = state.reveal;
    renderMarkers();
  } else {
    refreshMarker(marker);
  }
  pruneWhere();
  renderWhereBlock();
  if (state.reveal !== before) {
    const hidden = whereHidden(state.where, whereGroupChoice);
    redrawWhereLayers(hidden);
    refreshWhereTitles(hidden);
  }
  renderProgress();
  renderNearby();
  if (state.view === "checklist") renderChecklists();  // it is open beside the map
}

function renderProgress() {
  const s = state.summary;
  $("#overall-text").textContent = t("{done} / {total} done", { done: s.done, total: s.total });
  $("#overall-pct").textContent = `${s.percent}%`;
  $("#overall-bar").style.width = `${s.percent}%`;
  for (const [id, c] of Object.entries(s.categories)) {
    const row = document.querySelector(`.cat[data-id="${CSS.escape(id)}"]`);
    if (!row) continue;
    row.querySelector(".count").textContent = `${c.done} / ${c.total}`;
    row.querySelector(".bar > div").style.width = c.total ? `${(100 * c.done) / c.total}%` : "0";
    row.title = c.placed < c.total ? t("{placed} of {total} placed on the map", { placed: c.placed, total: c.total }) : "";
  }
  for (const [id, c] of Object.entries(s.checklists || {})) {
    const row = document.querySelector(`.cat[data-list="${CSS.escape(id)}"]`);
    if (!row) continue;
    row.querySelector(".count").textContent = `${c.done} / ${c.total}`;
    row.querySelector(".bar > div").style.width = c.total ? `${(100 * c.done) / c.total}%` : "0";
  }
}

// ---------- sidebar ----------

// Sidebar groups (Landmarks, Collectibles, …) fold away; which are folded is kept per mode.
function collapsedKey() {
  return `cairn:${modeRef()}:collapsed`;
}

function collapsedGroups() {
  try { return new Set(JSON.parse(localStorage.getItem(collapsedKey()) || "[]")); } catch (_) { return new Set(); }
}

// Appends a group's heading to the sidebar and returns the element its rows go in.
function sidebarGroup(nav, key, label = key, { closed = false, force = false } = {}) {
  // A group that starts closed keeps the keys that were opened instead.
  const folded = !force && (closed ? !collapsedGroups().has(key) : collapsedGroups().has(key));
  const body = el("div", { class: "group-body", hidden: folded });
  const heading = el("h2", {},
    el("button", {
      type: "button", class: "group-toggle", "aria-expanded": String(!folded),
      onclick: (e) => {
        const set = collapsedGroups();
        const nowFolded = !body.hidden;
        body.hidden = nowFolded;
        e.currentTarget.setAttribute("aria-expanded", String(!nowFolded));
        if (nowFolded !== closed) set.add(key); else set.delete(key);
        try { localStorage.setItem(collapsedKey(), JSON.stringify([...set])); } catch (_) { /* storage unavailable */ }
      },
    }, el("span", { class: "chevron", "aria-hidden": "true" }, "▾"), label));
  nav.append(heading, body);
  return body;
}

function renderSidebar() {
  const nav = $("#categories");
  nav.replaceChildren();
  // One heading per group name, whether its rows are pin categories or checklists without pins
  // (Skyrim's Ingredients holds both); categories first, in pack order.
  const lists = state.pack.checklists;
  const plain = lists.filter((list) => !(list.markers && state.categories.has(list.markers)));
  const groups = new Map();
  for (const [group, row] of [...state.pack.categories.map((c) => [english(c, "group"), { cat: c }]),
                              ...plain.map((l) => [english(l, "group"), { list: l }])]) {
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(row);
  }
  for (const [group, rows] of groups) {
    const label = rows[0].cat ? rows[0].cat.group : rows[0].list.group;
    const body = sidebarGroup(nav, group, label);
    for (const { cat, list } of rows) {
      if (list) {  // a checklist without pins: opens the list
        body.append(el("div", {
          class: "cat list",
          "data-list": list.id,
          role: "button",
          tabindex: "0",
          onclick: () => openChecklist(list.id),
          onkeydown: (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); openChecklist(list.id); } },
        },
          el("span", { class: "dot list-dot" }),
          el("span", {}, ""),
          el("span", {}, list.name),
          el("span", { class: "count" }, ""),
          el("div", { class: "bar" }, el("div")),
        ));
        continue;
      }
      const owner = ownerOf(cat.id);
      if (owner) {  // one row: the checklist's count, the category's pins
        body.append(el("div", {
          class: `cat${state.visible.has(cat.id) ? "" : " off"}`,
          "data-id": cat.id,
          "data-list": owner.id,
          role: "checkbox",
          tabindex: "0",
          "aria-checked": String(state.visible.has(cat.id)),
          title: t("Show or hide the pins; the Checklist tab lists every step"),
          onclick: () => toggleCategory(cat.id),
          onkeydown: (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggleCategory(cat.id); } },
        },
          el("span", { class: "dot", style: `background:${cat.colour}` }),
          el("span", {}, ""),
          el("span", {}, owner.name),
          el("span", { class: "count" }, ""),
          el("div", { class: "bar" }, el("div")),
        ));
        continue;
      }
      const row = el("div", {
        class: `cat${state.visible.has(cat.id) ? "" : " off"}`,
        "data-id": cat.id,
        role: "checkbox",
        tabindex: "0",
        "aria-checked": String(state.visible.has(cat.id)),
        onclick: () => toggleCategory(cat.id),
        onkeydown: (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggleCategory(cat.id); } },
      },
        el("span", { class: "dot", style: `background:${cat.colour}` }),
        el("span", {}, ""),
        el("span", {}, cat.name),
        el("span", { class: "count" }, cat.tracked ? "" : String(state.pack.markers.filter((m) => m.category === cat.id).length)),
        cat.tracked ? el("div", { class: "bar" }, el("div")) : null,
      );
      body.append(row);
    }
  }

  const maps = state.pack.maps;
  // History is always there; the map and checklist tabs only when the mode has them.
  const tabs = { map: maps.length > 0, checklist: lists.length > 0, history: true, inventory: Boolean(state.pack.inventory) };
  $("#view-tabs").hidden = false;
  for (const b of document.querySelectorAll("#view-tabs button")) {
    b.hidden = !tabs[b.dataset.view];
    b.setAttribute("aria-pressed", String(b.dataset.view === state.view));
  }
  $("#map-controls").hidden = !mapShown();
  $("#map-wrap").hidden = maps.length < 2 || !mapShown();
  renderStylePicker();
  $("#map-select").replaceChildren(...maps.map((m) => el("option", { value: m.id }, m.name)));
  if (state.mapId) $("#map-select").value = state.mapId;

  const variant = state.pack.variant;
  $("#variant-wrap").hidden = !variant || !mapShown();
  if (variant) {
    $("#variant-label").textContent = variant.label;
    const sel = $("#variant-select");
    sel.replaceChildren(el("option", { value: "" }, t("All")), ...variant.values.map((v) => el("option", { value: v }, v)));
    sel.value = state.variant;
  }
  $("#hide-found").checked = state.hideFound;
  $("#hide-later").checked = state.hideLater;

  const spoilers = state.pack.spoilers;
  const hasAreas = (state.pack.spoiler_areas || []).length > 0;
  $("#spoiler-wrap").hidden = !spoilers || (!lists.length && !hasAreas);
  if (spoilers) {
    $("#spoiler-label").textContent = t("Revealed up to ({label})", { label: spoilers.label.toLowerCase() });
    const sel = $("#spoiler-select");
    sel.replaceChildren(...spoilers.levels.map((lv) => el("option", { value: lv.id }, lv.name)));
    sel.value = state.reveal;
  }

  const sources = state.pack.sources || [];
  $("#sources").replaceChildren(...(sources.length ? [t("Data:"), " "] : []), ...sources.flatMap((s, i) => {
    const url = safeUrl(s.url);
    const name = `${s.name}${s.licence ? ` (${s.licence})` : ""}`;
    return [i ? "; " : "", url ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, name) : name];
  }));
  renderWhereBlock();
}

function toggleCategory(id) {
  if (state.visible.has(id)) state.visible.delete(id);
  else state.visible.add(id);
  const row = document.querySelector(`.cat[data-id="${CSS.escape(id)}"]`);
  row.classList.toggle("off", !state.visible.has(id));
  row.setAttribute("aria-checked", String(state.visible.has(id)));
  saveView();
  renderMarkers();
}

// ---------- editing ----------

function setHint(text) {
  if (hintEl) hintEl.remove();
  hintEl = null;
  if (text) {
    hintEl = el("div", { class: "map-hint" }, text);
    $("#map").append(hintEl);
  }
}

function onMapClick(e) {
  // A panel button that redrew itself is gone by now, so Leaflet can't tell the click was the panel's.
  if (e.originalEvent && !e.originalEvent.target.isConnected) return;
  if (state.editMode) {
    if (state.moving) {
      finishMove(e.latlng);
      return;
    }
    const marker = { lat: e.latlng.lat, lng: e.latlng.lng };
    L.popup({ maxWidth: 320 })
      .setLatLng(e.latlng)
      .setContent(markerForm(marker, true))
      .openOn(map);
    return;
  }
  if (e.layer || e.propagatedFrom) return;  // a real pin's own popup takes the click
  if (openWhereAt(e)) return;
  if (lives.open) pickArea(e.latlng);
}

function markerForm(marker, isNew, container) {
  const cats = state.pack.categories;
  const variant = state.pack.variant;
  const lastCat = (() => { try { return localStorage.getItem(`cairn:${modeRef()}:lastcat`); } catch (_) { return null; } })();
  const error = el("div", { class: "error" });

  const form = el("form", {},
    isNew ? el("label", {}, t("Category"),
      el("select", { name: "category" }, cats.map((c) => el("option", { value: c.id, selected: c.id === lastCat }, `${c.group} – ${c.name}`)))) : null,
    el("label", {}, t("Name"), el("input", { name: "name", required: true, maxlength: "200", value: english(marker, "name") || "" })),
    el("label", {}, t("Notes"), el("textarea", { name: "notes", rows: "3", maxlength: "4000" }, english(marker, "notes") || "")),
    el("label", {}, t("Links (one per line)"), el("textarea", { name: "links", rows: "2" }, (marker.links || []).join("\n"))),
    variant ? el("label", {}, variant.label,
      el("select", { name: "variant" },
        el("option", { value: "" }, t("None")),
        variant.values.map((v) => el("option", { value: v, selected: v === (marker.variant ?? state.variant) }, v)))) : null,
    el("div", { class: "meta" }, t("Position {lat}, {lng}", { lat: marker.lat.toFixed(4), lng: marker.lng.toFixed(4) })),
    error,
    el("div", { class: "actions" },
      el("button", { type: "submit", class: "primary" }, isNew ? t("Add marker") : t("Save")),
      el("button", { type: "button", onclick: () => map.closePopup() }, t("Cancel"))),
  );

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = {
      name: fd.get("name").trim(),
      notes: fd.get("notes").trim(),
      links: fd.get("links").split("\n").map((s) => s.trim()).filter(Boolean),
      variant: variant ? (fd.get("variant") || null) : null,
    };
    try {
      if (isNew) {
        body.category = fd.get("category");
        body.map = state.mapId;
        body.lat = marker.lat;
        body.lng = marker.lng;
        try { localStorage.setItem(`cairn:${modeRef()}:lastcat`, body.category); } catch (_) { /* ignore */ }
        const created = await api("POST", `${modeUrl()}/markers`, body);
        localiseMarker(created, state.catalogue);
        state.pack.markers.push(created);
        state.visible.add(created.category);
      } else {
        const updated = await api("PATCH", markerUrl(marker), body);
        Object.assign(marker, updated);
        localiseMarker(marker, state.catalogue);
      }
    } catch (err) {
      error.textContent = tMessage(err.message);
      return;
    }
    map.closePopup();
    await reloadProgress();
    renderSidebar();
    renderProgress();
    renderMarkers();
  });

  if (container) {
    container.replaceChildren(form);
    return container;
  }
  return el("div", { class: "popup" }, form);
}

function showEditForm(marker, container) {
  markerForm(marker, false, container);
}

function startMove(marker) {
  state.moving = marker;
  map.closePopup();
  setHint(t('Click the new position for "{name}" (Esc to cancel)', { name: marker.name }));
}

async function finishMove(latlng) {
  const marker = state.moving;
  state.moving = null;
  setHint(null);
  try {
    const updated = await api("PATCH", markerUrl(marker), { lat: latlng.lat, lng: latlng.lng });
    Object.assign(marker, updated);
    localiseMarker(marker, state.catalogue);
  } catch (err) {
    alert(t("Could not move: {error}", { error: tMessage(err.message) }));
    return;
  }
  renderMarkers();
}

async function deleteMarker(marker) {
  if (!confirm(t('Delete "{name}" from the pack?', { name: marker.name }))) return;
  try {
    await api("DELETE", markerUrl(marker));
  } catch (err) {
    alert(t("Could not delete: {error}", { error: tMessage(err.message) }));
    return;
  }
  state.pack.markers = state.pack.markers.filter((m) => m.key !== marker.key);
  map.closePopup();
  await reloadProgress();
  renderSidebar();
  renderProgress();
  renderMarkers();
}

// ---------- checklists ----------

function levelIndex(id) {
  if (!id || !state.pack.spoilers) return -1;
  return state.pack.spoilers.levels.findIndex((lv) => lv.id === id);
}

function levelName(id) {
  const lv = state.pack.spoilers && state.pack.spoilers.levels.find((l) => l.id === id);
  return lv ? lv.name : id;
}

// An item or section is hidden when its spoiler level is past the reveal level.
// null or undefined (a pack without spoiler_areas) is never hidden.
function isHidden(spoiler) {
  return spoiler != null && levelIndex(spoiler) > levelIndex(state.reveal);
}

// A pin in a region that opens later stays out of sight unless it is already marked found or
// the player turned that hiding off.
function isSpoilerHidden(marker) {
  return state.hideLater && isHidden(marker.spoiler) && !state.found.has(doneKey(marker));
}

// Redraw any open search results after the reveal level changed.
function refreshSearchResults() {
  const input = $("#search");
  if (input.value && !$("#search-results").hidden) input.dispatchEvent(new Event("input"));
}

// The checklist opens beside the map, or in its place: this browser's choice, and always in its
// place where both don't fit.
const LIST_PLACE_KEY = "cairn:checklist-place";
const roomForBoth = window.matchMedia("(min-width: 1000px)");

function listBeside() {
  return roomForBoth.matches && state.pack.maps.length > 0 && remembered(LIST_PLACE_KEY) !== "full";
}

function mapShown() {
  return state.pack.maps.length > 0 && (state.view === "map" || (state.view === "checklist" && listBeside()));
}

function setView(view) {
  state.view = view;
  saveView();
  applyView();
  renderSidebar();
  renderProgress();
}

function applyView() {
  const hasMaps = state.pack.maps.length > 0;
  const hasLists = state.pack.checklists.length > 0;
  if (state.view === "checklist" && !hasLists) state.view = "map";
  if (state.view === "map" && !hasMaps && hasLists) state.view = "checklist";
  if (state.view === "inventory" && !state.pack.inventory) state.view = hasMaps ? "map" : "checklist";
  const showInventory = state.view === "inventory";
  $("#inventory").hidden = !showInventory;
  const showList = state.view === "checklist";
  const showHistory = state.view === "history";
  $("#checklist").hidden = !showList;
  $("#history").hidden = !showHistory;
  document.body.classList.toggle("list-beside", showList && listBeside());
  $("#map").hidden = !mapShown();
  $("#no-map").hidden = showList || showHistory || showInventory || hasMaps;
  if (mapShown() && map) {
    map.invalidateSize();
    refreshWhereHeat();
  }
  if (showList) renderChecklists();
  if (showHistory) renderHistory();
  if (showInventory) renderInventory();
}

// ---------- inventory ----------

const closedInventoryGroups = new Set();
let inventoryQuery = "";

// Text from the local inventory file: a string, or {language: string}.
function localText(value) {
  if (!value || typeof value !== "object") return value || "";
  return value[state.language] || value.en || Object.values(value)[0] || "";
}

async function loadInventory() {
  const ref = modeRef();
  let data = null;
  if (state.pack.inventory) {
    try {
      data = await api("GET", `${modeUrl()}/inventory`);
    } catch (e) {
      console.warn("inventory not loaded", e);  // the guide just shows no save counts
    }
  }
  if (modeRef() === ref) state.inventory = data;
}

// The list entry a use makes ("<checklist>/<item>"), when this mode has it.
function inventoryUseTarget(use) {
  const [checklist, item] = String(use.entry || "").split("/");
  return item ? guideWhereTarget({ checklist, item }) : null;
}

// What a row says on hover: the description and, in short, what the item is used for.
function inventoryHint(row) {
  const names = [...new Set((row.uses || []).map((use) => localText(use.name)))];
  const more = names.length > 4 ? ` +${names.length - 4}` : "";
  const used = names.length ? `${t("Used in")}: ${names.slice(0, 4).join(", ")}${more}` : "";
  return [localText(row.about), used].filter(Boolean).join("\n");
}

function inventoryDialog() {
  let dialog = $("#inventory-dialog");
  if (!dialog) {
    dialog = el("dialog", { id: "inventory-dialog", class: "guide", "aria-labelledby": "inventory-dialog-title" });
    document.body.append(dialog);
    dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
  }
  return dialog;
}

// An item's window: what it is, where the save holds it, what it makes and what it sells for.
function openInventoryItem(row, trigger) {
  const dialog = inventoryDialog();
  const leave = (next) => { dialog.close(); next(); };
  const held = guideHeld(state.inventory.holdings, state.inventory.places, row.id)
    .map(({ place, qty }) => `${localText(state.inventory.places[place]) || t("Elsewhere")}: ${qty}`).join(" · ");
  const body = el("div", { class: "guide-body" });
  if (row.about) body.append(el("p", { class: "guide-text" }, localText(row.about)));
  if (held) body.append(guideSection(t("You have"), el("p", { class: "guide-text" }, held)));
  if (row.note) body.append(el("p", { class: "guide-warning" }, localText(row.note)));
  const makers = new Map();
  for (const use of row.uses || []) {
    const by = localText(use.by);
    makers.set(by, [...(makers.get(by) || []), use]);
  }
  for (const [by, uses] of makers) {
    const lines = uses.map((use) => {
      const target = inventoryUseTarget(use);
      const hiddenEntry = target && isHidden(target.item.spoiler);
      return { use, target, hiddenEntry, done: Boolean(target && state.found.has(target.item.key)) };
    }).filter((line) => !line.hiddenEntry).sort((a, b) => a.done - b.done);
    if (!lines.length) continue;
    body.append(guideSection(by ? `${t("Used in")} · ${by}` : t("Used in"), el("ul", { class: "inventory-uses" }, lines.map(({ use, target, done }) => {
      const label = localText(use.name);
      const guided = target && (target.list.guided || []).includes(target.item.id);
      return el("li", { class: done ? "done" : "" },
        el("span", { class: "name" },
          guided ? el("button", { type: "button", class: "link", onclick: () => leave(() => openGuide(target.list, target.item, trigger)) }, label) : label,
          use.set ? el("span", { class: "set" }, localText(use.set)) : null),
        done ? el("span", { class: "guide-badge" }, t("Done")) : null,
        el("span", { class: "guide-qty" }, `×${use.qty}`));
    }))));
  }
  if (row.value) body.append(guideSection(t("Sells for"), el("p", { class: "guide-text" }, localText(row.value))));
  const where = guideWhereTarget(row.where);
  if (where) {
    body.append(el("button", { type: "button", class: "link guide-where", onclick: () => leave(() => showLocations(where.list, where.item)) },
      t("Where to find: {name}", { name: where.item.name })));
  }
  dialog.replaceChildren(el("div", { class: "guide-box" },
    el("header", { class: "guide-head" },
      el("h2", { id: "inventory-dialog-title" }, row.icon ? el("img", { src: row.icon, alt: "" }) : null, localText(row.name)),
      el("button", { type: "button", class: "guide-close", "aria-label": t("Close"), title: t("Close"), onclick: () => dialog.close() })),
    body));
  dialog.onclose = () => { if (trigger && document.contains(trigger)) trigger.focus({ preventScroll: true }); };
  dialog.showModal();
}

function renderInventory() {
  const box = $("#inventory");
  const data = state.inventory;
  const head = el("h2", {}, t("Inventory"));
  if (!data || !data.imported) {
    box.replaceChildren(el("div", { class: "list" }, head,
      el("p", { class: "hint" }, t("No inventory yet: update your save in Settings."))));
    return;
  }
  const saved = data.saved_at
    ? new Date(data.saved_at).toLocaleString(pageLocale(), { dateStyle: "long", timeStyle: "short" }) : null;
  const results = el("div", {});
  const search = el("input", {
    type: "search", value: inventoryQuery, placeholder: t("Search items…"), "aria-label": t("Search items…"),
    autocomplete: "off", oninput: (e) => { inventoryQuery = e.target.value; draw(); },
  });
  const draw = () => {
    const searching = Boolean(inventoryQuery.trim());
    const groups = inventoryFilter(data.groups, inventoryQuery, localText);
    const parts = groups.map((group) => {
      const rows = [...group.rows].sort((a, b) => localText(a.name).localeCompare(localText(b.name), pageLocale()));
      return el("details", {
        class: "section", open: searching || !closedInventoryGroups.has(group.id),
        ontoggle: (e) => {
          if (searching) return;
          if (e.target.open) closedInventoryGroups.delete(group.id); else closedInventoryGroups.add(group.id);
        },
      },
      el("summary", {}, el("span", { class: "section-name" }, localText(group.name)),
        el("span", { class: "count" }, String(rows.length))),
      el("ul", {}, rows.map((row) => el("li", {},
        el("button", { type: "button", class: "inventory-item", title: inventoryHint(row), onclick: (e) => openInventoryItem(row, e.currentTarget) },
          row.icon ? el("img", { src: row.icon, alt: "", loading: "lazy" }) : null,
          el("span", { class: "name" }, localText(row.name)),
          el("span", { class: "qty" }, `×${row.qty}`))))));
    });
    if (!parts.length) parts.push(el("p", { class: "hint" }, t("No matching items.")));
    if (!searching && data.unknown) {
      parts.push(el("p", { class: "unknown" }, t("Items without a known name: {count}", { count: data.unknown })));
    }
    results.replaceChildren(...parts);
  };
  draw();
  box.replaceChildren(el("div", { class: "list" }, head,
    saved ? el("p", { class: "saved" }, t("Save of {date}", { date: saved })) : null, search, results));
}

// The sidebar toggle: on a narrow screen it slides the sidebar over the map; on a wide one it
// collapses the sidebar so the map or checklist gets the whole window, and that is remembered.
function setupSidebarToggle() {
  const button = $("#sidebar-toggle");
  const narrow = window.matchMedia("(max-width: 700px)");
  const key = "cairn:sidebar-collapsed";
  const update = () => {
    const open = narrow.matches
      ? document.body.classList.contains("sidebar-open")
      : !document.body.classList.contains("sidebar-collapsed");
    button.setAttribute("aria-expanded", String(open));
    button.title = open ? t("Hide the sidebar") : t("Show the sidebar");
    $("#sidebar-hide").setAttribute("aria-expanded", String(open));
    if (map) setTimeout(() => map.invalidateSize(), 0);
  };
  try { document.body.classList.toggle("sidebar-collapsed", localStorage.getItem(key) === "1"); } catch (_) { /* ignore */ }
  const toggle = () => {
    if (narrow.matches) {
      document.body.classList.toggle("sidebar-open");
    } else {
      const collapsed = document.body.classList.toggle("sidebar-collapsed");
      try { localStorage.setItem(key, collapsed ? "1" : "0"); } catch (_) { /* ignore */ }
    }
    update();
  };
  button.addEventListener("click", toggle);
  $("#sidebar-hide").addEventListener("click", () => { toggle(); button.focus(); });
  narrow.addEventListener("change", update);
  sidebarToggleUpdate = update;
  update();
}

// ---------- settings (the group pinned to the foot of the sidebar) ----------

let sidebarScroll = 0; // where the sidebar was before Settings took its place

// Open, Settings replaces what is under the search box, so the sidebar is the only thing that scrolls.
function openSettings(open) {
  const sidebar = $("#sidebar");
  const was = sidebar.classList.contains("settings-open");
  if (open && !was) sidebarScroll = sidebar.scrollTop;
  sidebar.classList.toggle("settings-open", open);
  $("#settings-body").hidden = !open;
  if (open !== was) sidebar.scrollTop = open ? 0 : sidebarScroll;
  $("#settings-toggle").setAttribute("aria-expanded", String(open));
}

// Says on the closed group that something inside it failed.
function settingsAlert(on) {
  $("#settings-alert").hidden = !on;
}

function setupSettings() {
  // Always closed when the page opens: the map's own lists come first.
  $("#settings-toggle").addEventListener("click", () => openSettings($("#settings-body").hidden));
  $("#theme-select").addEventListener("change", (e) => {
    remember(THEME_KEY, e.target.value);
    applyTheme(state.pack.game.theme || {});
    refreshWhereHeat();
  });
  $("#list-place-select").value = remembered(LIST_PLACE_KEY) === "full" ? "full" : "beside";
  $("#list-place-select").addEventListener("change", (e) => {
    remember(LIST_PLACE_KEY, e.target.value);
    redrawView();
  });
  roomForBoth.addEventListener("change", redrawView);
}

// The same view again, after what decides its layout changed.
function redrawView() {
  if (state.pack) setView(state.view);
}

// The names follow the language on screen; the game's own colours come first.
function showThemes() {
  const select = $("#theme-select");
  select.replaceChildren(el("option", { value: "" }, t("The game's colours")),
    ...Object.entries(THEMES).map(([id, theme]) => el("option", { value: id }, t(theme.name))));
  select.value = savedTheme() || "";
}

function openChecklist(id, itemKey = null) {
  if (state.view !== "checklist") setView("checklist");
  let target = document.getElementById(`list-${id}`);
  const row = itemKey && target && target.querySelector(`[data-item="${CSS.escape(itemKey)}"]`);
  if (row) {
    const section = row.closest("details");
    if (section) section.open = true;
    row.classList.remove("flash");
    void row.offsetWidth;  // restart the highlight
    row.classList.add("flash");
    target = row;
  }
  if (target) target.scrollIntoView({ block: row ? "center" : "start" });
  document.body.classList.remove("sidebar-open");
}

// ---------- where to find entries on the map ----------

// The groups above the categories list every checklist entry with points; up to WHERE_LIMIT
// can be on the map at once, each in its own colour. The same layers serve the checklist's link.

function whereStorageKey() {
  return `cairn:${modeRef()}:where`;
}

function savedWhere() {
  try {
    const raw = JSON.parse(localStorage.getItem(whereStorageKey()) || "[]");
    return Array.isArray(raw)
      ? raw.filter((e) => e && typeof e.list === "string" && typeof e.item === "string")
      : [];
  } catch (_) {
    return [];
  }
}

function saveWhere() {
  try {
    localStorage.setItem(whereStorageKey(), JSON.stringify(state.where.filter((r) => !r.within).map((r) => ({
      list: r.listId, item: r.itemId, colour: r.colour,
    }))));
  } catch (_) { /* storage unavailable */ }
}

function whereGroupsKey() {
  return `cairn:${modeRef()}:where-groups`;
}

// Only the reader's explicit group choices are kept, { id: true|false }, true meaning shown;
// anything unreadable is ignored, so the group's own switch applies.
function savedWhereGroups() {
  try {
    const raw = JSON.parse(localStorage.getItem(whereGroupsKey()) || "{}");
    const out = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [id, on] of Object.entries(raw)) if (typeof on === "boolean") out[id] = on;
    }
    return out;
  } catch (_) {
    return {};
  }
}

function saveWhereGroups() {
  try {
    localStorage.setItem(whereGroupsKey(), JSON.stringify(whereGroupChoice));
  } catch (_) { /* storage unavailable */ }
}

// Checklist entries with points that the reader can see now, sorted by their shown name.
function whereLists() {
  const out = [];
  for (const list of state.pack.checklists) {
    const located = new Set(list.located || []);
    if (!located.size) continue;
    const items = [];
    for (const section of list.sections) {
      if (isHidden(section.spoiler)) continue;
      for (const item of section.items) {
        if (!located.has(item.id) || isHidden(item.spoiler)) continue;
        if (item.secret && !state.found.has(item.key)) continue;
        items.push(item);
      }
    }
    if (!items.length) continue;
    items.sort((a, b) => a.name.localeCompare(b.name, pageLocale()));
    out.push({ list, items });
  }
  return out;
}

function whereEntry(listId, itemId) {
  for (const { list, items } of whereLists()) {
    if (list.id !== listId) continue;
    const item = items.find((i) => i.id === itemId);
    if (item) return { list, item };
  }
  return null;
}

// Regions on this map that are still closed to the reader, while "Hide regions not open yet"
// is on; their polygons are left out of the spots, the title counts and the clicks.
function whereHiddenRegions(mapId = state.mapId) {
  if (!state.hideLater || !state.pack) return [];
  return (state.pack.spoiler_areas || [])
    .filter((area) => area.map === mapId && isHidden(area.spoiler))
    .map((area) => area.polygon);
}

// The chip's hover title counts the spots the reader sees now, not hidden groups or regions.
function whereTitle(rec, hidden = whereHidden(state.where, whereGroupChoice), regions = whereHiddenRegions(rec.map)) {
  if (!rec.points) return t("Loading…");
  const n = whereDotCount(rec, hidden, regions);
  const areas = whereAreas(rec, regions).length;
  if (areas && !n) {
    return areas === 1
      ? t("{item}: {m} habitat area", { item: rec.name, m: areas })
      : t("{item}: {m} habitat areas", { item: rec.name, m: areas });
  }
  if (areas) {
    return t("{item}: {n} spots, {m} habitat areas", { item: rec.name, n, m: areas });
  }
  return n === 1
    ? t("{item}: {n} spot where it can turn up", { item: rec.name, n })
    : t("{item}: {n} spots where it can turn up", { item: rec.name, n });
}

function removeWhereLayer(rec) {
  if (rec.layer && map) map.removeLayer(rec.layer);
  rec.layer = null;
}

function detachWhereLayers() {
  for (const rec of state.where) removeWhereLayer(rec);
}

// ---------- where: local images ----------

const WHERE_IMAGE_RADIUS = 12; // the disc behind an entry's image, in CSS pixels
const whereImages = new Map(); // url -> Image
let WhereImageMarker = null;

function whereImageUrl(rec) {
  return map ? whereIcon(state.pack.icons, rec, map.getZoom() >= pinZoom()) : null;
}

function whereImage(url) {
  let image = whereImages.get(url);
  if (!image) {
    image = new Image();
    image.onload = () => redrawWhereLayers(whereHidden(state.where, whereGroupChoice));
    image.src = url;
    whereImages.set(url, image);
  }
  return image;
}

// A circle marker on the shared canvas with an image on it: no page element per spot, and
// Leaflet draws only those on screen, so thousands of spots stay cheap.
function whereImageMarker(latlng, options) {
  WhereImageMarker = WhereImageMarker || L.CircleMarker.extend({
    _updatePath() {
      const renderer = this._renderer;
      if (!renderer._drawing || this._empty()) return;
      renderer._updateCircle(this);
      const image = this.options.image;
      if (!image.complete || !image.naturalWidth) return;
      const size = this.options.radius * 1.6;
      const scale = size / Math.max(image.naturalWidth, image.naturalHeight);
      const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
      renderer._ctx.drawImage(image, this._point.x - w / 2, this._point.y - h / 2, w, h);
    },
  });
  return new WhereImageMarker(latlng, options);
}

function itemIcon(list, item) {
  const url = (state.pack.icons || {})[`${list.id}/${item.id}`];
  return url ? el("img", { class: "item-icon", src: url, alt: "", loading: "lazy" }) : null;
}

function drawWhereLayer(rec, hidden = whereHidden(state.where, whereGroupChoice), regions = whereHiddenRegions(rec.map)) {
  if (!map || rec.layer || !rec.points || rec.map !== state.mapId) return;
  const url = whereImageUrl(rec);
  // An entry limited to an area is always dots: they are few and each one matters.
  const showPoints = Boolean(url || rec.within) || whereDisplay !== "heat";
  const dots = showPoints ? whereDots(rec, hidden, regions) : [];
  const areas = whereAreas(rec, regions);
  if (!dots.length && !areas.length) return;
  const marks = [];
  // Habitat areas first, so the points draw on top of them.
  // A faint dashed ring in the colour of the entry for each area.
  for (const p of areas) {
    marks.push(L.circleMarker(p, {
      radius: 11, weight: 2, dashArray: "4 4", color: rec.colour, opacity: 0.95, fillColor: rec.colour, fillOpacity: 0.12,
      interactive: false,
    }));
  }
  // A point whose group has fill true is filled with the colour of the entry; the rest and
  // points without groups draw white with the colour as a ring, whatever their position.
  for (const { point, group } of dots) {
    const filled = Boolean(group && group.fill);
    if (url) {
      marks.push(whereImageMarker(whereLatLng(point), {
        radius: WHERE_IMAGE_RADIUS, weight: 2, color: rec.colour, fillColor: filled ? rec.colour : "#1b1b1b",
        fillOpacity: 0.85, interactive: false, image: whereImage(url),
      }));
      continue;
    }
    marks.push(L.circleMarker(whereLatLng(point), {
      radius: 4, weight: 2, color: rec.colour, opacity: 0.9,
      fillColor: filled ? rec.colour : "#fff", fillOpacity: 0.85, interactive: false,
    }));
  }
  if (marks.length) rec.layer = L.layerGroup(marks).addTo(map);
}

// ---------- where: the combined heat map ----------

const WHERE_HEAT_PAD = 0.35; // extra canvas around the view so a drag shows no blank strip

function removeWhereHeat() {
  if (whereHeatFrame) { cancelAnimationFrame(whereHeatFrame); whereHeatFrame = 0; }
  if (whereHeatCanvas) { whereHeatCanvas.remove(); whereHeatCanvas = null; }
  whereHeatRef = 0;
  whereHeatKey = "";
}

// The animated zoom scales the whole map pane; hiding the canvas until zoomend redraws it
// avoids a frozen or stretched heat layer mid-animation.
function hideWhereHeat() {
  if (whereHeatCanvas) whereHeatCanvas.style.visibility = "hidden";
}

function whereHeatPane() {
  let pane = map.getPane("whereHeat");
  if (!pane) {
    pane = map.createPane("whereHeat");
    pane.style.zIndex = "380";
    pane.style.pointerEvents = "none";
  }
  return pane;
}

function ensureWhereHeatCanvas() {
  if (whereHeatCanvas && whereHeatCanvas.isConnected) return whereHeatCanvas;
  const canvas = document.createElement("canvas");
  canvas.className = "where-heat";
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.position = "absolute";
  canvas.style.left = "0";
  canvas.style.top = "0";
  canvas.style.pointerEvents = "none";
  whereHeatPane().append(canvas);
  whereHeatCanvas = canvas;
  return canvas;
}

// A soft round kernel in low-resolution pixels: offsets and weights for each covered pixel.
function whereHeatKernel(radius, weight) {
  const R = Math.max(1, Math.round(radius));
  const dx = [], dy = [], w = [];
  for (let y = -R; y <= R; y++) {
    for (let x = -R; x <= R; x++) {
      const d = Math.hypot(x, y) / R;
      if (d >= 1) continue;
      dx.push(x);
      dy.push(y);
      w.push(weight * (d < 0.45 ? 1 : (1 - (d - 0.45) / 0.55) * 0.45));
    }
  }
  return { radius: R, dx, dy, w };
}

function scheduleWhereHeat() {
  if (whereDisplay !== "heat" || !map || whereHeatFrame) return;
  whereHeatFrame = requestAnimationFrame(() => {
    whereHeatFrame = 0;
    renderWhereHeat();
  });
}

function refreshWhereHeat() {
  if (whereDisplay !== "heat") { removeWhereHeat(); return; }
  if (!map || !state.where.some((rec) => rec.points && rec.map === state.mapId)) {
    removeWhereHeat();
    return;
  }
  renderWhereHeat();
}

// Sums every visible point of the active entries on this map into one canvas anchored to the
// map pane, with a border around the view so drags stay covered. It redraws after the map
// settles, sits below pins and areas, and takes no pointer events.
function renderWhereHeat() {
  if (!map) return;
  if (whereDisplay !== "heat") { removeWhereHeat(); return; }
  const hidden = whereHidden(state.where, whereGroupChoice);
  const regions = whereHiddenRegions();
  // Entries showing their image now are drawn as spots, not summed.
  const summed = state.where.filter((rec) => !whereImageUrl(rec) && !rec.within);
  const points = whereHeatPoints(summed, state.mapId, hidden, regions);
  const size = map.getSize();
  if (!points.length || size.x < 1 || size.y < 1) { removeWhereHeat(); return; }
  const canvas = ensureWhereHeatCanvas();
  canvas.style.visibility = "visible";
  const padX = Math.round(size.x * WHERE_HEAT_PAD);
  const padY = Math.round(size.y * WHERE_HEAT_PAD);
  const cssW = size.x + 2 * padX, cssH = size.y + 2 * padY;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const pixelW = Math.max(1, Math.round(cssW * dpr));
  const pixelH = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== pixelW) canvas.width = pixelW;
  if (canvas.height !== pixelH) canvas.height = pixelH;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([-padX, -padY]));

  const zoom = map.getZoom();
  const minZoom = (currentMap() || {}).min_zoom ?? 0;
  const z = Math.max(0, zoom - minZoom);
  const radiusCss = Math.min(24, 8 + z * 2.6);
  const weight = Math.min(0.4, 0.14 + z * 0.04);
  const lowScale = Math.min(0.8, 0.5 * Math.sqrt(dpr));
  const lw = Math.max(1, Math.ceil(cssW * lowScale));
  const lh = Math.max(1, Math.ceil(cssH * lowScale));
  if (!whereHeatLow) whereHeatLow = document.createElement("canvas");
  if (whereHeatLow.width !== lw) whereHeatLow.width = lw;
  if (whereHeatLow.height !== lh) whereHeatLow.height = lh;
  const lowCtx = whereHeatLow.getContext("2d");
  if (!whereHeatAcc || whereHeatAcc.length !== lw * lh) whereHeatAcc = new Float32Array(lw * lh);
  const acc = whereHeatAcc;
  acc.fill(0);
  const kernel = whereHeatKernel(radiusCss * lowScale, weight);
  const R = kernel.radius, kdx = kernel.dx, kdy = kernel.dy, kw = kernel.w, kn = kdx.length;
  for (const point of points) {
    const p = map.latLngToContainerPoint(whereLatLng(point));
    const x = Math.round((p.x + padX) * lowScale), y = Math.round((p.y + padY) * lowScale);
    if (x < -R || y < -R || x > lw + R || y > lh + R) continue;
    for (let k = 0; k < kn; k++) {
      const xx = x + kdx[k], yy = y + kdy[k];
      if (xx < 0 || yy < 0 || xx >= lw || yy >= lh) continue;
      acc[yy * lw + xx] += kw[k];
    }
  }
  const key = [
    state.mapId, zoom, [...hidden].sort().join(","), regions.length,
    summed.map((r) => `${r.key}:${r.token ?? 0}:${r.map || ""}:${r.points ? r.points.length : 0}`).join(","),
  ].join("|");
  if (key !== whereHeatKey || !whereHeatRef) {
    whereHeatRef = whereHeatReference(acc, 0.95);
    if (!whereHeatRef) { removeWhereHeat(); return; }
    whereHeatKey = key;
  }
  if (!whereHeatImage || whereHeatImage.width !== lw || whereHeatImage.height !== lh) {
    whereHeatImage = lowCtx.createImageData(lw, lh);
  }
  const pixels = whereHeatImage;
  const data = pixels.data;
  const lookup = whereHeatLookup();
  const inv = 255 / whereHeatRef;
  for (let i = 0, j = 0; i < acc.length; i++, j += 4) {
    const v = acc[i];
    if (!(v > 0)) { data[j + 3] = 0; continue; }
    const k = Math.min(255, Math.max(1, Math.round(v * inv))) * 4;
    data[j] = lookup[k];
    data[j + 1] = lookup[k + 1];
    data[j + 2] = lookup[k + 2];
    data[j + 3] = lookup[k + 3];
  }
  lowCtx.putImageData(pixels, 0, 0);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pixelW, pixelH);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(whereHeatLow, 0, 0, pixelW, pixelH);
}

function drawWhereLayers() {
  if (!map) return;
  const hidden = whereHidden(state.where, whereGroupChoice);
  const regions = whereHiddenRegions();
  for (const rec of state.where) {
    if (rec.points && rec.map === state.mapId) drawWhereLayer(rec, hidden, regions);
    else if (rec.layer) removeWhereLayer(rec);
  }
  refreshWhereHeat();
}

// Rebuilds the active layers from the data in memory: no server call, no map movement and no
// change to any entry's colour or order.
function redrawWhereLayers(hidden, regions = whereHiddenRegions()) {
  for (const rec of state.where) {
    removeWhereLayer(rec);
    if (rec.points && rec.map === state.mapId) drawWhereLayer(rec, hidden, regions);
  }
  refreshWhereHeat();
}

// Updates the chips' hover titles after the visible spots change.
function refreshWhereTitles(hidden) {
  for (const rec of state.where) {
    const chip = document.querySelector(`.where-chip[data-chip-key="${CSS.escape(rec.key)}"]`);
    if (chip) chip.title = whereTitle(rec, hidden, whereHiddenRegions(rec.map));
  }
}

// One group checkbox changed: remember the choice, redraw from memory and keep the list where
// it is. A popup showing that group closes when the group is hidden.
function toggleWhereGroup(id, on) {
  whereGroupChoice[id] = on;
  saveWhereGroups();
  if (!on && wherePopup && wherePopupGroups.has(id)) closeWherePopup();
  const hidden = whereHidden(state.where, whereGroupChoice);
  redrawWhereLayers(hidden);
  refreshWhereTitles(hidden);
  refreshCounts();
}

// Switches this mode between the summed heat map and the point dots, remembering the choice.
function toggleWhereDisplay() {
  whereDisplay = whereDisplay === "heat" ? "points" : "heat";
  const button = document.querySelector("#where .where-display");
  if (button) button.textContent = whereDisplay === "heat" ? t("Show points") : t("Show heat map");
  redrawWhereLayers(whereHidden(state.where, whereGroupChoice));
}

function closeWherePopup() {
  if (!wherePopup) return;
  const popup = wherePopup;
  wherePopup = null;
  wherePopupGroups = new Set();
  if (map) map.closePopup(popup);
}

function switchWhereMap(mapId) {
  if (!mapId || mapId === state.mapId || !state.pack.maps.some((m) => m.id === mapId)) return;
  const select = $("#map-select");
  select.value = mapId;
  select.dispatchEvent(new Event("change"));
}

function fitWhere(rec) {
  if (!map || rec.map !== state.mapId || !rec.points) return;
  const spots = whereSpots(rec, whereHidden(state.where, whereGroupChoice), whereHiddenRegions());
  if (!spots.length) return;
  map.fitBounds(L.latLngBounds(spots.map(whereLatLng)), { padding: [40, 40], maxZoom: map.getMaxZoom() - 2 });
}

function wherePointInView(rec) {
  if (!map || rec.map !== state.mapId || !rec.points) return false;
  const bounds = map.getBounds();
  const regions = whereHiddenRegions();
  return whereSpots(rec, whereHidden(state.where, whereGroupChoice), regions)
    .some((p) => bounds.contains(whereLatLng(p)));
}

// Drops active entries that no longer exist or are hidden now (story level, progress reset).
function pruneWhere() {
  const keys = new Set();
  for (const { items } of whereLists()) for (const item of items) keys.add(item.key);
  const kept = state.where.filter((rec) => keys.has(rec.key));
  if (kept.length === state.where.length) return;
  for (const rec of state.where) if (!kept.includes(rec)) removeWhereLayer(rec);
  state.where = kept;
  closeWherePopup();
  saveWhere();
  refreshWhereHeat();
}

// Draws the spots of one active entry; an answer that arrives after it was turned off or after
// the mode was left is dropped.
async function loadWherePoints(rec) {
  const token = rec.token;
  const seq = whereLoadSeq;
  let data;
  try {
    data = await api("GET", `${modeUrl()}/locations/${encodeURIComponent(rec.listId)}/${encodeURIComponent(rec.itemId)}`);
  } catch (err) {
    if (seq !== whereLoadSeq || rec.token !== token || !state.where.includes(rec)) return;
    state.where = removeWhere(state.where, rec.key);
    renderWhereBlock();
    // A remembered choice stays in storage when its request fails during a restore.
    if (rec.restored) {
      console.warn(`Could not load where to find ${rec.name}; leaving it off.`, err);
      return;
    }
    saveWhere();
    alert(t("Couldn't load where to find {item}: {error}", { item: rec.name, error: tMessage(err.message) }));
    return;
  }
  if (seq !== whereLoadSeq || rec.token !== token || !state.where.includes(rec)) return;
  rec.points = data.points || [];
  rec.areas = data.areas || [];
  rec.areasLabel = data.areas_label || null;
  rec.areasSource = data.areas_source || null;
  rec.groups = data.groups || [];
  rec.note = data.note || null;
  rec.map = data.map || state.mapId;
  rec.loading = false;
  // What was restored from storage never switches the map or moves the reader's view.
  if (!rec.restored) switchWhereMap(rec.map);
  renderWhereGroups();
  renderWhereNotes();
  drawWhereLayer(rec);
  refreshWhereHeat();
  const chip = document.querySelector(`.where-chip[data-chip-key="${CSS.escape(rec.key)}"]`);
  if (chip) chip.title = whereTitle(rec);
  if (!rec.restored && !rec.within && (rec.fitOnLoad || !wherePointInView(rec))) fitWhere(rec);
  rec.fitOnLoad = false;
}

function turnOnWhere(list, item, { fit = false, within = null } = {}) {
  const existing = state.where.find((r) => r.key === item.key);
  if (existing) {
    if (fit) {
      if (existing.within) showAllPoints(existing.key);
      existing.restored = false;  // asked for now, so it may move the view
      existing.fitOnLoad = true;
      if (existing.points) {
        switchWhereMap(existing.map);
        drawWhereLayer(existing);
        fitWhere(existing);
        existing.fitOnLoad = false;
      }
    }
    return;
  }
  const { active, dropped } = addWhere(state.where, {
    listId: list.id, itemId: item.id, key: item.key, name: item.name, listName: list.name,
    token: ++whereToken, loading: true, points: null, areas: null, areasLabel: null, areasSource: null,
    groups: null, note: null, map: null, layer: null, fitOnLoad: fit, restored: false, within,
  }, WHERE_COLOURS, WHERE_LIMIT);
  if (dropped.length) closeWherePopup();
  for (const old of dropped) removeWhereLayer(old);
  whereNotice = dropped.length
    ? t("The map shows {n} at once: {name} was turned off.", { n: WHERE_LIMIT, name: dropped.map((r) => r.name).join(", ") })
    : "";
  state.where = active;
  saveWhere();
  renderWhereBlock();
  loadWherePoints(active[active.length - 1]);
}

function turnOffWhere(key) {
  const rec = state.where.find((r) => r.key === key);
  if (!rec) return;
  closeWherePopup();
  removeWhereLayer(rec);
  whereNotice = "";
  state.where = removeWhere(state.where, key);
  saveWhere();
  refreshWhereHeat();
  renderWhereBlock();
}

function toggleWhere(list, item) {
  if (state.where.some((r) => r.key === item.key)) turnOffWhere(item.key);
  else turnOnWhere(list, item);
  const button = document.querySelector(`#where .where-entry[data-where-key="${CSS.escape(item.key)}"]`);
  if (button) button.focus({ preventScroll: true });
}

function clearWhere() {
  closeWherePopup();
  for (const rec of state.where) removeWhereLayer(rec);
  state.where = [];
  whereNotice = "";
  saveWhere();
  refreshWhereHeat();
  renderWhereBlock();
  const next = document.querySelector("#where .where-search");
  if (next) next.focus();
}

// The checklist's "Show where to find it on the map" link: turns the entry on, switches to the
// map and fits its spots.
function showLocations(list, item) {
  if (!mapShown()) setView("map");
  document.body.classList.remove("sidebar-open");
  turnOnWhere(list, item, { fit: true });
}

function restoreWhere() {
  if (!state.pack.maps.length) {
    state.where = [];
    return;
  }
  state.where = [];
  for (const saved of savedWhere()) {
    if (state.where.length >= WHERE_LIMIT) break;
    const found = whereEntry(saved.list, saved.item);
    if (!found) continue;
    state.where = addWhere(state.where, {
      listId: found.list.id, itemId: found.item.id, key: found.item.key, name: found.item.name,
      listName: found.list.name, colour: saved.colour || null,
      token: ++whereToken, loading: true, points: null, areas: null, areasLabel: null, areasSource: null,
      groups: null, note: null, map: null, layer: null, fitOnLoad: false, restored: true,
    }, WHERE_COLOURS, WHERE_LIMIT).active;
  }
  saveWhere();
  for (const rec of state.where) loadWherePoints(rec);
}

// A click on the map near an active spot: every active entry with a point or habitat area
// there, and its "Turn off". One handler, so 15,000 points stay as one non-interactive layer.
function openWhereAt(e) {
  if (!map || !state.where.length) return false;
  const hidden = whereHidden(state.where, whereGroupChoice);
  const regions = whereHiddenRegions();
  const layers = state.where.filter((rec) => rec.points && rec.map === state.mapId);
  if (!layers.length) return false;
  const at = e.containerPoint;
  const distance = (point) => map.latLngToContainerPoint(whereLatLng(point)).distanceTo(at);
  const hits = [];
  for (const rec of layers) {
    const hit = nearestWherePoint([rec], at, distance, { point: whereImageUrl(rec) ? WHERE_IMAGE_RADIUS : 10, area: 14 }, hidden, regions);
    if (hit) hits.push(hit);
  }
  if (!hits.length) return false;
  hits.sort((a, b) => a.distance - b.distance);
  const content = el("div", { class: "popup where-popup" }, hits.flatMap((hit) => {
    const rec = hit.layer;
    const habitat = wherePopupHabitat(hit);
    // Only game points carry a time window; public points and habitat areas have none.
    const time = hit.kind === "point" ? wherePointTime(hit.point) : null;
    return [
      el("div", { class: "where-popup-row" },
        el("span", { class: "dot", style: `background:${rec.colour}` }),
        el("span", { class: "where-popup-name" }, rec.name),
        el("button", {
          type: "button",
          "aria-label": t("Turn off {name}", { name: rec.name }),
          onclick: () => { closeWherePopup(); turnOffWhere(rec.key); },
        }, t("Turn off"))),
      // The group name of a hit is local data, shown as plain text; areas have no group.
      hit.group ? el("div", { class: "where-popup-group meta" }, hit.group.name) : null,
      time ? el("div", { class: "where-popup-time meta" },
        time.start === 0 && time.end === 0
          ? t("Any time")
          : t("Hours: {start}h–{end}h", { start: time.start, end: time.end })) : null,
      // The habitat text is shown only when the click landed on an area, not on a point.
      habitat
        ? el("div", { class: "where-popup-habitat" },
            el("div", { class: "meta" }, habitat.label
              ? t("Habitat area: {group} in general", { group: habitat.label })
              : t("Habitat area")),
            habitat.source ? el("div", { class: "meta" }, t("Source: {source}", { source: habitat.source })) : null)
        : null,
      // A local note of the entry (for example a persistent animal), added as plain text.
      rec.note ? el("div", { class: "where-popup-note meta" }, rec.note) : null,
    ];
  }));
  const popup = L.popup({ maxWidth: 280 }).setLatLng(hits[0].point).setContent(content);
  wherePopup = popup;
  wherePopupGroups = new Set(hits.filter((hit) => hit.group).map((hit) => hit.group.id));
  popup.on("remove", () => {
    if (wherePopup !== popup) return;
    wherePopup = null;
    wherePopupGroups = new Set();
  });
  map.openPopup(popup);
  return true;
}

function whereEntryButton(list, item) {
  const rec = state.where.find((r) => r.key === item.key);
  const done = state.found.has(item.key);
  return el("button", {
    type: "button",
    class: `where-entry${rec ? " on" : ""}${done ? " done" : ""}`,
    "aria-pressed": String(Boolean(rec)),
    "data-where-key": item.key,
    onclick: () => toggleWhere(list, item),
  },
    el("span", { class: "dot", style: rec ? `background:${rec.colour}` : undefined }),
    itemIcon(list, item),
    el("span", { class: "where-name" }, item.name),
    done ? el("span", { class: "where-done", title: t("Done") }, "✓") : null,
    el("span", { class: "count", "data-count-key": `${list.id}/${item.id}`, title: t("Spawn points") },
      String(state.counts[`${list.id}/${item.id}`] || 0)));
}

// The groups shown: the local file's species types, then one per list for whatever no type
// holds (every list, without the file).
function whereTypeGroups() {
  const entries = new Map();
  const lists = whereLists();
  for (const { list, items } of lists) for (const item of items) entries.set(`${list.id}/${item.id}`, { list, item });
  const groups = [];
  const taken = new Set();
  for (const type of state.areas.types) {
    const found = type.entries.filter((key) => entries.has(key) && !taken.has(key));
    found.forEach((key) => taken.add(key));
    if (found.length) groups.push({ id: type.id, name: localText(type.name), on: type.on, rows: found.map((key) => entries.get(key)) });
  }
  for (const { list, items } of lists) {
    const rows = items.filter((item) => !taken.has(`${list.id}/${item.id}`)).map((item) => ({ list, item }));
    if (rows.length) groups.push({ id: `list:${list.id}`, name: list.name, on: true, rows });
  }
  for (const group of groups) group.rows.sort((a, b) => a.item.name.localeCompare(b.item.name, pageLocale()));
  return groups;
}

function renderWhereLists() {
  const host = document.querySelector("#where .where-lists");
  if (!host) return;
  const words = fold(whereQuery).split(/\s+/).filter(Boolean);
  const searching = words.length > 0;
  host.replaceChildren();
  for (const group of whereTypeGroups()) {
    const rows = searching
      ? group.rows.filter(({ item }) => searchRank({ names: searchTexts(item.name, english(item, "name")) }, words) !== null)
      : group.rows;
    if (!rows.length) continue;
    const body = sidebarGroup(host, `where-type:${group.id}`, group.name, { closed: true, force: searching });
    body.append(...rows.map(({ list, item }) => whereEntryButton(list, item)));
  }
  if (searching && !host.children.length) host.append(el("p", { class: "hint where-empty" }, t("Nothing found")));
}

// Spoiler levels still closed to the reader.
function closedLevels() {
  if (!state.hideLater || !state.pack.spoilers) return [];
  return state.pack.spoilers.levels.map((level) => level.id).filter((id) => isHidden(id));
}

function livesQuery(area) {
  const query = new URLSearchParams({
    off: [...whereHidden([{ groups: state.areas.groups }], whereGroupChoice)].join(","),
    hide: closedLevels().join(","),
  });
  if (area && area.region) query.set("region", area.region);
  if (area && area.circle) for (const [k, v] of Object.entries(area.circle)) query.set(k, v);
  return query.toString();
}

// Fetches the totals (and the open area's counts) again only when what they depend on changed.
async function refreshCounts() {
  const url = modeUrl();
  const area = lives.area;
  const key = `${url}?${livesQuery(area)}`;
  if (key === countsKey) return;
  countsKey = key;
  try {
    const totals = await api("GET", `${url}/lives-here?${livesQuery(null)}`);
    const inside = area ? await api("GET", `${url}/lives-here?${livesQuery(area)}`) : null;
    if (countsKey !== key) return;
    state.counts = totals.counts;
    lives.counts = inside && inside.counts;
  } catch (err) {
    if (countsKey !== key) return;
    console.warn("Could not count the spawn points.", err);
    countsKey = "";
    if (!area) return;
    lives.note = t("Couldn't count what lives here: {error}", { error: tMessage(err.message) });
    lives.area = null;
    lives.counts = null;
    drawArea();
  }
  for (const node of document.querySelectorAll("#where [data-count-key]")) {
    node.textContent = String(state.counts[node.dataset.countKey] || 0);
  }
  renderLives();
}

// ---------- what lives here ----------

function livesTypesKey() {
  return `cairn:${modeRef()}:lives-types`;
}

function livesTypeChoices() {
  try { return JSON.parse(localStorage.getItem(livesTypesKey()) || "{}") || {}; } catch (_) { return {}; }
}

function livesControl() {
  const control = L.control({ position: "topleft" });
  control.onAdd = () => {
    const button = el("button", { type: "button", class: "lives-button", onclick: () => (lives.open ? closeLives() : openLives()) },
      t("What lives here"));
    const box = el("div", { class: "leaflet-bar leaflet-control" }, button);
    L.DomEvent.disableClickPropagation(box);
    return box;
  };
  return control;
}

function openLives() {
  lives.open = true;
  lives.note = "";
  if (!state.areas.regions.length) lives.mode = "circle";
  if (!state.areas.circle) lives.mode = "region";
  lives.radius = lives.radius || (state.areas.circle && state.areas.circle.default) || 0;
  lives.panel = el("section", { class: "lives-panel", "aria-label": t("What lives here") });
  L.DomEvent.disableClickPropagation(lives.panel);
  L.DomEvent.disableScrollPropagation(lives.panel);
  $("#map").append(lives.panel);
  renderLives();
  drawArea();
}

// Light fills that tell neighbouring regions apart while one is being chosen.
const REGION_TINTS = ["#2f6fb3", "#3d8b40", "#8e44ad", "#d9730d", "#00838f"];

// Gives each region the first tint no region next to it has: two touch when they have
// outline points close together.
function tintRegions(regions) {
  const near = (a, b) => a.some(([y, x]) => b.some(([v, u]) => Math.abs(y - v) < 1 && Math.abs(x - u) < 1));
  const outlines = regions.map((region) => region.polygons.flat());
  const tints = [];
  outlines.forEach((outline, i) => {
    const taken = new Set(tints.filter((_, j) => near(outline, outlines[j])));
    tints.push(REGION_TINTS.find((tint) => !taken.has(tint)) || REGION_TINTS[i % REGION_TINTS.length]);
  });
  return tints;
}

// Every region the reader can see by name, coloured; the chosen one is left to drawArea.
function drawRegionTints() {
  if (lives.tints) lives.tints.remove();
  lives.tints = null;
  if (!map || !lives.open || lives.mode !== "region") return;
  const regions = state.areas.regions;
  const tints = state.areas.tints || (state.areas.tints = tintRegions(regions));
  const closed = closedLevels();
  const chosen = lives.area && lives.area.region;
  lives.tints = L.layerGroup(regions.map((region, i) => (closed.includes(region.spoiler) || region.id === chosen ? null
    : L.polygon(region.polygons.map((p) => [p]), {
      interactive: false, stroke: false, fillRule: "nonzero", fillColor: tints[i], fillOpacity: chosen ? 0.12 : 0.2,
    }))).filter(Boolean)).addTo(map);
  lives.tints.eachLayer((layer) => layer.bringToBack());  // under the markers
}

// Takes the area off the map, with the entries still limited to it.
function dropArea() {
  for (const rec of state.where.filter((r) => r.within)) turnOffWhere(rec.key);
  lives.area = null;
  lives.counts = null;
  countsKey = ""; // the same area picked again has to be counted again
  drawArea();
}

function closeLives() {
  lives.open = false;
  if (lives.panel) lives.panel.remove();
  lives.panel = null;
  dropArea();
}

// The chosen area as whereInArea takes it.
function areaShape() {
  const area = lives.area;
  if (!area) return null;
  if (area.circle) return { circle: area.circle };
  const region = state.areas.regions.find((r) => r.id === area.region);
  return region ? { polygons: region.polygons } : null;
}

function drawArea() {
  if (lives.shape) lives.shape.remove();
  lives.shape = null;
  drawRegionTints();
  const shape = areaShape();
  if (!map || !shape) return;
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  const style = { interactive: false, color: accent, fillColor: accent, fillOpacity: 0.28 };
  lives.shape = (shape.circle
    ? L.circle([shape.circle.lat, shape.circle.lng], { ...style, radius: shape.circle.radius, weight: 2 })
    // Several overlapping parts make one region, so no inner outlines.
    : L.polygon(shape.polygons.map((p) => [p]), { ...style, stroke: false, fillRule: "nonzero" })
  ).addTo(map).bringToBack();
}

function pickArea(latlng) {
  let area = null;
  let note = "";
  if (lives.mode === "circle") {
    area = { circle: { lat: +latlng.lat.toFixed(3), lng: +latlng.lng.toFixed(3), radius: lives.radius } };
  } else {
    const closed = closedLevels();
    const region = whereRegionAt([latlng.lat, latlng.lng], state.areas.regions.filter((r) => !closed.includes(r.spoiler)));
    if (region) area = { region: region.id };
    else note = t("No named region here. Try a circle.");
  }
  dropArea();
  lives.note = note;
  lives.area = area;
  drawArea();
  renderLives();
  refreshCounts();
  // The whole area fits beside the panel, which covers the right side, or the bottom on a phone.
  const bounds = area && map && lives.panel && lives.shape ? lives.shape.getBounds() : null;
  if (bounds && bounds.isValid()) {
    const sheet = window.matchMedia("(max-width: 700px)").matches;
    const padding = { paddingTopLeft: [60, 20], paddingBottomRight: sheet ? [20, lives.panel.offsetHeight + 20] : [lives.panel.offsetWidth + 30, 20] };
    if (area.region) map.fitBounds(bounds, padding);
    else map.panInside(latlng, padding);
  }
}

function setLivesMode(mode) {
  lives.mode = mode;
  lives.note = "";
  dropArea();
  renderLives();
}

function showAllPoints(key) {
  const rec = state.where.find((r) => r.key === key);
  if (!rec) return;
  rec.within = null;
  saveWhere();
  redrawWhereLayers(whereHidden(state.where, whereGroupChoice));
  refreshWhereTitles(whereHidden(state.where, whereGroupChoice));
  fitWhere(rec);
  renderLives();
}

// Names of the items wanting each entry's pelt, leaving out items the reader can't see yet.
function peltNeeds() {
  const holdings = state.inventory && state.inventory.holdings;
  const visible = new Map(); // key -> the item's name in the reader's language
  for (const list of state.pack.checklists) {
    for (const section of list.sections) {
      if (isHidden(section.spoiler)) continue;
      for (const item of section.items) if (!isHidden(item.spoiler)) visible.set(item.key, item.name);
    }
  }
  const out = {};
  const needs = guidePeltNeeds(state.areas.deposit_groups, state.delivered, state.found, holdings);
  for (const [key, members] of Object.entries(needs)) {
    const names = members.filter((m) => visible.has(m.key)).map((m) => visible.get(m.key));
    if (names.length) out[key] = names;
  }
  return out;
}

function livesRow({ list, item }, count, pelt) {
  const rec = state.where.find((r) => r.key === item.key);
  return el("div", { class: `lives-row${rec ? " on" : ""}${pelt ? " pelt" : ""}` },
    el("button", {
      type: "button", class: "lives-entry", "aria-pressed": String(Boolean(rec)), "data-lives-key": item.key,
      onclick: () => {
        if (rec) turnOffWhere(item.key);
        else turnOnWhere(list, item, { within: areaShape() });
        renderLives();
        const next = lives.panel && lives.panel.querySelector(`[data-lives-key="${CSS.escape(item.key)}"]`);
        if (next) next.focus({ preventScroll: true });
      },
    },
      el("span", { class: "dot", style: rec ? `background:${rec.colour}` : undefined }),
      itemIcon(list, item),
      el("span", { class: "lives-name" }, item.name,
        pelt ? el("span", { class: "lives-pelt" }, t("Pelt still missing for {items}", { items: pelt.join(", ") })) : null),
      el("span", { class: "count" }, String(count))),
    rec && rec.within ? el("button", { type: "button", class: "link lives-all", onclick: () => showAllPoints(item.key) }, t("All points")) : null);
}

// Turns on a type's entries in the area, as many as the limit still allows: the ones whose
// pelt is missing first, then those with more points. None already on is turned off for it.
function selectLivesType(rows, pelts) {
  const waiting = rows.filter(([row]) => !state.where.some((r) => r.key === row.item.key));
  const wanted = ([row]) => (pelts[`${row.list.id}/${row.item.id}`] ? 0 : 1);
  const order = [...waiting].sort((a, b) => wanted(a) - wanted(b) || b[1] - a[1]);
  const fitting = order.slice(0, Math.max(0, WHERE_LIMIT - state.where.length));
  const within = areaShape();
  for (const [row] of fitting) turnOnWhere(row.list, row.item, { within });
  const left = order.length - fitting.length;
  whereNotice = left ? t("The map shows {n} at once: {left} were left off.", { n: WHERE_LIMIT, left }) : "";
  renderWhereBlock();
  renderLives();
}

function livesTypeHead(group, rows, pelts) {
  const on = rows.filter(([row]) => state.where.some((r) => r.key === row.item.key));
  const action = (id, label, run) => el("button", {
    type: "button", class: "link", "data-lives-action": `${group.id}:${id}`, "aria-label": `${label}: ${group.name}`,
    onclick: () => {
      run();
      const same = lives.panel.querySelector(`[data-lives-action^="${CSS.escape(group.id)}:"]`);
      if (same) same.focus({ preventScroll: true });
    },
  }, label);
  return el("div", { class: "lives-type-head" }, el("h3", {}, group.name),
    on.length < rows.length ? action("all", t("Select all"), () => selectLivesType(rows, pelts)) : null,
    on.length ? action("none", t("Clear"), () => {
      for (const [row] of on) turnOffWhere(row.item.key);
      renderLives();
    }) : null);
}

function renderLives() {
  const panel = lives.panel;
  if (!lives.open || !panel) return;
  const scroll = panel.querySelector(".lives-body") ? panel.querySelector(".lives-body").scrollTop : 0;
  const region = lives.area && state.areas.regions.find((r) => r.id === lives.area.region);
  const title = region ? localText(region.name) : lives.area ? t("Inside the circle") : t("What lives here");
  const modes = el("div", { class: "lives-modes", role: "group", "aria-label": t("Area") },
    [["region", t("Tap a region"), state.areas.regions.length], ["circle", t("Draw a circle"), state.areas.circle]]
      .filter((m) => m[2]).map(([id, label]) =>
        el("button", { type: "button", "aria-pressed": String(lives.mode === id), onclick: () => setLivesMode(id) }, label)));
  panel.classList.toggle("empty", !lives.area);
  const body = el("div", { class: "lives-body" });
  if (lives.mode === "circle" && state.areas.circle) {
    const { min, max } = state.areas.circle;
    const range = el("input", { type: "range", min: String(min), max: String(max), step: "any" });
    range.value = String(lives.radius);
    // Resize while dragging, count once it is let go.
    range.addEventListener("input", () => {
      lives.radius = +Number(range.value).toFixed(3);
      if (lives.shape) lives.shape.setRadius(lives.radius);
    });
    range.addEventListener("change", () => {
      if (!lives.area || !lives.area.circle) return;
      const { lat, lng } = lives.area.circle;
      pickArea({ lat, lng });
    });
    body.append(el("label", { class: "lives-radius" }, el("span", {}, t("Circle size")), range));
  }
  if (lives.note) body.append(el("p", { class: "lives-note", role: "status" }, lives.note));
  if (whereNotice) body.append(el("p", { class: "lives-note", role: "status" }, whereNotice));
  if (!lives.area) {
    body.append(el("p", { class: "hint" }, lives.mode === "circle" ? t("Tap the map to place the circle.") : t("Tap the map inside a region.")));
  } else if (!lives.counts) {
    body.append(el("p", { class: "hint" }, t("Loading…")));
  } else {
    body.append(el("p", { class: "hint" }, t("Numbers are spawn points, not the chance of meeting one.")));
    const groups = whereTypeGroups();
    const choices = livesTypeChoices();
    const filters = el("div", { class: "lives-types", role: "group", "aria-label": t("Types shown") });
    body.append(filters);
    const pelts = peltNeeds();
    let shown = 0;
    for (const group of groups) {
      const on = whereGroupShown(group.id, group.on, choices);
      const rows = group.rows
        .map((row) => [row, lives.counts[`${row.list.id}/${row.item.id}`] || 0])
        .filter((row) => row[1])
        .sort((a, b) => b[1] - a[1]);
      filters.append(el("button", {
        type: "button", "aria-pressed": String(on), "data-type": group.id,
        onclick: () => {
          try { localStorage.setItem(livesTypesKey(), JSON.stringify({ ...choices, [group.id]: !on })); } catch (_) { /* storage unavailable */ }
          renderLives();
          const next = lives.panel.querySelector(`[data-type="${CSS.escape(group.id)}"]`);
          if (next) next.focus({ preventScroll: true });
        },
      }, group.name, el("span", { class: "count" }, String(rows.length))));
      if (!on || !rows.length) continue;
      shown += rows.length;
      body.append(livesTypeHead(group, rows, pelts),
        ...rows.map(([row, count]) => livesRow(row, count, pelts[`${row.list.id}/${row.item.id}`])));
    }
    if (!shown) body.append(el("p", { class: "hint" }, t("Nothing of the chosen types here.")));
  }
  panel.replaceChildren(
    el("header", {}, el("h2", {}, title),
      el("button", { type: "button", class: "lives-close", "aria-label": t("Close"), onclick: closeLives }, "×")),
    modes, body);
  body.scrollTop = scroll;
}

// The local notes of active entries (such as a persistent animal whose script schedule is not
// known); local data, added as plain text and never translated.
function renderWhereNotes() {
  const host = document.querySelector("#where .where-notes");
  if (!host) return;
  const notes = state.where.filter((rec) => typeof rec.note === "string" && rec.note);
  host.replaceChildren(...notes.map((rec) => el("div", { class: "where-note meta" }, rec.note)));
  host.hidden = !notes.length;
}

// The group checkboxes under the chips: one per group id, shared by every active entry; the
// labels and notes are local data, added as text and never translated. The boxes are rebuilt
// only when the list or the checked state changed, so keyboard focus survives an answer.
function renderWhereGroups() {
  const host = document.querySelector("#where .where-groups");
  if (!host) return;
  // The file's mode boxes are there before anything is on; otherwise those of the entries on.
  const groups = state.areas.groups.length ? state.areas.groups : whereGroups(state.where);
  const hidden = whereHidden([{ groups }], whereGroupChoice);
  const boxes = [...host.querySelectorAll("input[data-where-group]")];
  const same = boxes.length === groups.length && groups.every((group, i) => {
    const box = boxes[i];
    const label = box.closest(".where-group");
    const name = label && label.querySelector("span");
    return box.dataset.whereGroup === group.id
      && box.checked === !hidden.has(group.id)
      && Boolean(name) && label.title === (group.note || "")
      && name.textContent === group.name;
  });
  if (same) {
    host.hidden = !groups.length;
    return;
  }
  host.replaceChildren(...groups.map((group) => {
    const box = el("input", { type: "checkbox", "data-where-group": group.id });
    box.checked = !hidden.has(group.id);
    box.addEventListener("change", () => toggleWhereGroup(group.id, box.checked));
    return el("label", { class: "where-group", title: group.note || null }, box, el("span", {}, group.name));
  }));
  host.hidden = !host.children.length;
}

function renderWhereBlock() {
  const root = $("#where");
  const lists = state.pack && mapShown() ? whereLists() : [];
  const show = lists.length > 0;
  root.hidden = !show;
  if (!show) {
    root.replaceChildren();
    return;
  }
  root.setAttribute("aria-label", t("Where to find"));
  root.replaceChildren();

  const chips = el("div", { class: "where-chips" });
  for (const rec of state.where) {
    chips.append(el("span", { class: "where-chip", "data-chip-key": rec.key, title: whereTitle(rec) },
      el("span", { class: "dot", style: `background:${rec.colour}` }),
      el("span", { class: "where-chip-name" }, rec.name),
      el("button", {
        type: "button", class: "where-chip-x", "aria-label": t("Turn off {name}", { name: rec.name }),
        onclick: () => {
          turnOffWhere(rec.key);
          const next = document.querySelector("#where .where-chip-x") || document.querySelector("#where .where-search");
          if (next) next.focus();
        },
      }, "×")));
  }
  if (state.where.length) {
    chips.append(el("button", { type: "button", class: "link where-clear-all", onclick: () => clearWhere() }, t("Clear all")));
  }

  const search = el("input", {
    type: "search", class: "where-search", placeholder: t("Search"), "aria-label": t("Search"), autocomplete: "off",
  });
  search.value = whereQuery;
  search.addEventListener("input", () => { whereQuery = search.value; renderWhereLists(); });
  search.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && whereQuery) {
      e.stopPropagation();
      whereQuery = "";
      search.value = "";
      renderWhereLists();
    }
  });

  const displayToggle = el("button", {
    type: "button",
    class: "where-display",
    onclick: toggleWhereDisplay,
  }, whereDisplay === "heat" ? t("Show points") : t("Show heat map"));
  root.append(search, chips, el("p", { class: "where-notice", role: "status", hidden: !whereNotice }, whereNotice),
    el("div", { class: "where-notes" }), el("div", { class: "where-toolbar" }, displayToggle),
    el("div", { class: "where-groups" }), el("div", { class: "where-lists" }));
  renderWhereGroups();
  renderWhereNotes();
  renderWhereLists();
  renderLives();
  refreshCounts();
}

// ---------- the player's own notes ----------

// Shows a note under an entry or in a marker popup, with a link to add or edit it.
function noteBox(key) {
  const box = el("div", { class: "my-note" });
  const show = () => {
    const text = state.notes[key];
    box.replaceChildren(
      text ? el("p", { class: "note-text" }, text) : "",
      el("button", { type: "button", class: "link note-edit", onclick: edit }, text ? t("Edit note") : t("Add a note")));
  };
  const edit = () => {
    const area = el("textarea", { rows: 3, maxlength: 2000, "aria-label": t("Your note"), placeholder: t("Came back at night, need a better bow…") });
    area.value = state.notes[key] || "";
    const status = el("span", { class: "hint" });
    const save = async () => {
      status.textContent = t("Saving…");
      try {
        const r = await api("PUT", `${modeUrl()}/notes`, { item: key, text: area.value });
        if (r.text) state.notes[key] = r.text; else delete state.notes[key];
        show();
      } catch (err) {
        status.textContent = t("Not saved: {error}", { error: tMessage(err.message) });
      }
    };
    area.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) save();
      if (e.key === "Escape") { e.stopPropagation(); show(); }
    });
    box.replaceChildren(area, el("div", { class: "note-actions" },
      el("button", { type: "button", class: "primary", onclick: save }, t("Save")),
      el("button", { type: "button", onclick: show }, t("Cancel")), status));
    area.focus();
  };
  show();
  return box;
}

// ---------- install as an app ----------

function setupInstall() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => { /* not over HTTPS, or blocked: the page works anyway */ });
  }
  // Chrome and Edge offer their own prompt; keep it for the button. (Safari: Share > Add to Home Screen.)
  let prompt = null;
  const button = $("#install");
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); prompt = e; button.hidden = false; });
  window.addEventListener("appinstalled", () => { button.hidden = true; prompt = null; });
  button.addEventListener("click", async () => {
    if (!prompt) return;
    prompt.prompt();
    await prompt.userChoice;
    prompt = null;
    button.hidden = true;
  });
}

// ---------- search ----------

// A shown name or place plus its English original, when they differ: search matches both.
function searchTexts(shown, original) {
  return original && original !== shown ? [shown, original] : [shown];
}

// Everything in the mode that can be looked up by name: checklist entries and markers.
// Each entry keeps the shown name and the shown place first, then the English ones.
function searchIndex() {
  const out = [];
  for (const l of state.pack.checklists) {
    for (const s of l.sections) {
      if (isHidden(s.spoiler)) continue;
      for (const i of s.items) {
        if (isHidden(i.spoiler) || (i.secret && !state.found.has(i.key))) continue;
        out.push({
          name: i.name,
          names: searchTexts(i.name, english(i, "name")),
          where: searchTexts(`${l.name} · ${s.name}`, `${english(l, "name")} · ${english(s, "name")}`),
          key: i.key, open: () => openChecklist(l.id, i.key),
        });
      }
    }
  }
  const maps = new Map(state.pack.maps.map((m) => [m.id, m.name]));
  for (const m of state.pack.markers) {
    if (ownerOf(m.category)) continue;  // its checklist entry is listed already
    if (isSpoilerHidden(m)) continue;
    const cat = state.categories.get(m.category);
    const suffix = maps.size > 1 ? ` · ${maps.get(m.map) || m.map}` : "";
    out.push({
      name: m.name,
      names: searchTexts(m.name, english(m, "name")),
      where: searchTexts((cat ? cat.name : m.category) + suffix, (cat ? english(cat, "name") : m.category) + suffix),
      key: m.key, open: () => showMarker(m),
    });
  }
  return out;
}

function setupSearch() {
  const input = $("#search");
  const list = $("#search-results");
  let results = [];
  const close = () => { list.hidden = true; list.replaceChildren(); input.setAttribute("aria-expanded", "false"); };
  const choose = (r) => { input.value = ""; close(); r.open(); };
  const run = () => {
    const words = fold(input.value).split(/\s+/).filter(Boolean);
    if (!words.length || !state.pack) { close(); return; }
    results = [];
    for (const r of searchIndex()) {
      const note = state.notes[r.key] || "";
      const rank = searchRank({ names: r.names, where: r.where, note }, words);
      if (rank === null) continue;
      results.push({ ...r, rank, note });
    }
    results.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name, pageLocale()));
    const shown = results.slice(0, 40);
    list.replaceChildren(...(shown.length ? shown.map((r, i) => el("li", { role: "option", id: `search-${i}` },
      el("button", { type: "button", onclick: () => choose(r) },
        el("span", { class: "result-name" }, r.name, state.found.has(r.key) ? el("span", { class: "result-done" }, " ✓") : ""),
        el("span", { class: "result-where" }, r.where[0]),
        r.note && r.rank === 2 ? el("span", { class: "result-where" }, t("Note: {note}", { note: r.note })) : ""))) : [el("li", { class: "hint" }, t("Nothing found"))]),
      ...(results.length > shown.length ? [el("li", { class: "hint" }, t("{n} more: keep typing to narrow it down", { n: results.length - shown.length }))] : []));
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  };
  input.addEventListener("input", run);
  input.addEventListener("focus", run);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && results.length) { e.preventDefault(); choose(results[0]); }
    if (e.key === "Escape") { input.value = ""; close(); input.blur(); }
    if (e.key === "ArrowDown") { const first = list.querySelector("button"); if (first) { e.preventDefault(); first.focus(); } }
  });
  list.addEventListener("keydown", (e) => {
    const buttons = [...list.querySelectorAll("button")];
    const i = buttons.indexOf(document.activeElement);
    if (e.key === "ArrowDown" && i < buttons.length - 1) { e.preventDefault(); buttons[i + 1].focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); (i > 0 ? buttons[i - 1] : input).focus(); }
    if (e.key === "Escape") { input.focus(); close(); }
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".search")) close(); });
  // "/" jumps to the search box, as on many sites, unless you're typing somewhere.
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) { e.preventDefault(); input.focus(); }
  });
}

async function setReveal(levelId) {
  try {
    const r = await api("PUT", `${modeUrl()}/settings`, { reveal: levelId });
    state.reveal = r.reveal;
  } catch (err) {
    alert(t("Could not save: {error}", { error: tMessage(err.message) }));
    return;
  }
  $("#spoiler-select").value = state.reveal;
  pruneWhere();
  const hidden = whereHidden(state.where, whereGroupChoice);
  redrawWhereLayers(hidden);
  refreshWhereTitles(hidden);
  renderChecklists();
  renderMarkers();  // pins and "Left near here"
  refreshSearchResults();
  if (state.view === "history") renderHistory();
  renderWhereBlock();
}

async function toggleItem(item, done) {
  try {
    const r = await api("PUT", `${modeUrl()}/progress`, { item: item.key, done });
    state.summary = r;
    state.reveal = r.reveal;
  } catch (err) {
    alert(t("Could not save: {error}", { error: tMessage(err.message) }));
    renderChecklists();
    return;
  }
  if (done) state.found.add(item.key);
  else state.found.delete(item.key);
  applyNeeds();
  delete state.sources[item.key];
  if (map) renderMarkers();  // pins of a category this checklist owns, and revealed areas
  if (state.pack.spoilers) $("#spoiler-select").value = state.reveal;
  pruneWhere();
  renderProgress();
  renderChecklists();
  renderWhereBlock();
}

// Entries with needs ("any 50 animals") are done while enough of what they count is,
// or when ticked by hand; the server's summary says which, after every change.
function applyNeeds() {
  for (const [key, n] of Object.entries(state.summary.needs || {})) {
    if (n.ticked || n.have >= n.want) state.found.add(key);
    else state.found.delete(key);
  }
}

function renderChecklists() {
  const root = $("#checklist");
  const open = new Set([...root.querySelectorAll("details[open]")].map((d) => d.dataset.key));
  const firstRender = !root.childElementCount;
  // The pin of each entry that has one (a category's pins can belong to a checklist).
  const pins = new Map();
  for (const marker of state.pack.markers) {
    if (ownerOf(marker.category) && !isSpoilerHidden(marker) && !pins.has(doneKey(marker))) pins.set(doneKey(marker), marker);
  }
  const summary = state.summary.checklists || {};
  const head = listBeside() ? el("div", { class: "checklist-head" }, el("span", {}, t("Checklist")), el("button", {
    type: "button", id: "checklist-close", "aria-label": t("Close the checklist"), title: t("Close the checklist"),
    onclick: () => { setView("map"); document.querySelector('#view-tabs [data-view="checklist"]').focus(); },
  })) : "";
  root.replaceChildren(head, ...state.pack.checklists.map((list) => {
    const ls = summary[list.id] || { done: 0, total: 0, sections: {} };
    return el("section", { class: "list", id: `list-${list.id}` },
      el("h2", {}, list.name, el("span", { class: "count" }, `${ls.done} / ${ls.total}`)),
      list.sections.map((sec) => {
        const ss = ls.sections[sec.id] || { done: 0, total: 0 };
        const key = `${list.id}/${sec.id}`;
        if (isHidden(sec.spoiler)) {
          return el("div", { class: "section hidden-section" },
            el("span", {}, ss.total === 1
              ? t("{level} · {n} item hidden", { level: levelName(sec.spoiler), n: ss.total })
              : t("{level} · {n} items hidden", { level: levelName(sec.spoiler), n: ss.total })),
            el("button", {
              type: "button",
              onclick: () => {
                if (confirm(t("Reveal everything up to {level}? This may show story spoilers.", { level: levelName(sec.spoiler) }))) setReveal(sec.spoiler);
              },
            }, t("Reveal")));
        }
        // Sections start open until finished; after that, keep what the user chose.
        const isOpen = firstRender ? ss.done < ss.total : open.has(key);
        return el("details", { class: "section", "data-key": key, open: isOpen },
          el("summary", {},
            el("span", { class: "section-name" }, sec.name),
            el("span", { class: "count" }, `${ss.done} / ${ss.total}`),
            el("div", { class: "bar" }, el("div", { style: `width:${ss.total ? (100 * ss.done) / ss.total : 0}%` }))),
          el("ul", {}, sec.items.map((item) => {
            if (isHidden(item.spoiler)) {
              return el("li", { class: "item hidden-item" }, t("Hidden until {level}", { level: levelName(item.spoiler) }));
            }
            const done = state.found.has(item.key);
            const links = item.links.map(safeUrl).filter(Boolean);
            // Like a hidden achievement: keep name and notes back until done.
            const secret = item.secret && !done;
            const source = state.sources[item.key];
            const needs = (state.summary.needs || {})[item.key];
            const met = needs && needs.have >= needs.want;
            return el("li", { class: `item${done ? " done" : ""}${secret ? " secret" : ""}`, "data-item": item.key },
              el("label", { title: met ? t("Done: {have} of the {want} needed", { have: needs.have, want: needs.want }) : null },
                el("input", { type: "checkbox", checked: done, disabled: met, onchange: (e) => toggleItem(item, e.target.checked) }),
                secret ? null : itemIcon(list, item),
                el("span", { class: "item-name" }, secret ? t("Hidden achievement") : item.name),
                needs && needs.want > 1 ? el("span", { class: `badge needs${met ? " met" : ""}` }, `${Math.min(needs.have, needs.want)} / ${needs.want}`) : null,
                source ? el("span", { class: "badge", title: t("Ticked by {source} sync", { source }) }, source) : null),
              item.notes && !secret ? el("p", { class: "notes" }, item.notes) : null,
              links.length ? el("p", { class: "notes" }, links.map((u, i) =>
                el("a", { href: u, target: "_blank", rel: "noopener noreferrer" }, `${new URL(u).hostname}${links.length > 1 ? ` (${i + 1})` : ""} `))) : null,
              secret || !(list.guided || []).includes(item.id) ? null
                : el("button", { type: "button", class: "link guide-button", onclick: (e) => openGuide(list, item, e.currentTarget) },
                  t("How to get it")),
              secret || !(list.located || []).includes(item.id) || !state.pack.maps.length ? null
                : el("button", { type: "button", class: "link where-button", onclick: () => showLocations(list, item) },
                  t("Show where to find it on the map")),
              secret || !pins.has(item.key) ? null
                : el("button", { type: "button", class: "link where-button marker-button", onclick: () => showMarker(pins.get(item.key)) },
                  t("Show on the map")),
              secret ? null : noteBox(item.key));
          })));
      }));
  }));
}

// ---------- item guide ("How to get it") ----------

let guideTrigger = null; // button that opened the guide window, focused again on close
let guideList = null; // checklist whose entry the open guide belongs to
let guideItem = null; // the open checklist entry
let guideData = null; // the served guide: { source, item, key, entry, group }

function guideDialog() {
  let dialog = $("#guide-dialog");
  if (!dialog) {
    dialog = el("dialog", { id: "guide-dialog", class: "guide", "aria-labelledby": "guide-title" });
    document.body.append(dialog);
    // Esc cancels and closes; clicking the backdrop (the dialog element itself) closes too.
    dialog.addEventListener("cancel", (e) => { e.preventDefault(); closeGuide(); });
    dialog.addEventListener("click", (e) => { if (e.target === dialog) closeGuide(); });
  }
  return dialog;
}

function closeGuide(restoreFocus = true) {
  const dialog = $("#guide-dialog");
  const trigger = guideTrigger;
  guideTrigger = null;
  guideList = null;
  guideItem = null;
  guideData = null;
  if (dialog && dialog.open) {
    if (typeof dialog.close === "function") dialog.close(); else dialog.removeAttribute("open");
  }
  if (restoreFocus && trigger && document.contains(trigger)) trigger.focus();
}

async function openGuide(list, item, trigger) {
  let data;
  try {
    data = await api("GET", `${modeUrl()}/guides/${encodeURIComponent(list.id)}/${encodeURIComponent(item.id)}`);
  } catch (err) {
    alert(t("Couldn't load the guide: {error}", { error: tMessage(err.message) }));
    return;
  }
  closeGuide(false);
  guideTrigger = trigger || null;
  guideList = list;
  guideItem = item;
  guideData = data;
  const dialog = guideDialog();
  renderGuide();
  if (typeof dialog.showModal === "function") dialog.showModal(); else dialog.setAttribute("open", "");
  const first = dialog.querySelector(".guide-close");
  if (first) first.focus();
}

function guideWhereTarget(where) {
  if (!where) return null;
  const list = state.pack.checklists.find((l) => l.id === where.checklist);
  if (!list) return null;
  for (const section of list.sections) {
    const item = section.items.find((i) => i.id === where.item);
    if (item) return { list, item };
  }
  return null;
}

function guideSection(title, ...children) {
  return el("section", { class: "guide-section" }, el("h3", {}, title), ...children);
}

// The group's still-needed block: ingredients summed across its unfinished items, each item
// with what is left, and "Next" on the unfinished item with the fewest ingredients missing.
function guideGroupBlock(group, itemKey) {
  const needs = guideGroupNeeds(group, guideDelivered(), state.found);
  const materials = needs.materials.length
    ? el("ul", { class: "guide-materials" }, needs.materials.map((m) =>
      el("li", {}, el("span", {}, guideLabel(m)), el("span", { class: "guide-qty" }, `×${m.missing}`))))
    : el("p", { class: "guide-ready" }, t("Nothing left."));
  const members = el("ol", { class: "guide-members" }, needs.items.map((member) => {
    // The served name is the pack's own; the list's entry carries the translated one.
    const target = guideWhereTarget({ checklist: guideList.id, item: member.id });
    const name = target ? target.item.name : member.name;
    const opens = target && member.entry && member.key !== itemKey;
    const isNext = needs.next && needs.next.id === member.id;
    const missing = member.missing === null ? ""
      : member.done ? t("Done")
      : member.missing === 0 ? t("Ready")
      : member.left.map((x) => `${guideLabel(x)} ×${x.missing}`).join(" · ");
    return el("li", {
      class: `guide-member${member.done ? " done" : ""}${isNext ? " next" : ""}${member.key === itemKey ? " current" : ""}`,
    },
      el("div", { class: "guide-member-head" },
        opens
          ? el("button", {
            type: "button", class: "link guide-member-name",
            onclick: () => openGuide(target.list, target.item, guideTrigger),
          }, name)
          : el("span", { class: "guide-member-name" }, name),
        isNext ? el("span", { class: "guide-badge next" }, t("Next")) : null,
        member.done ? el("span", { class: "guide-badge" }, t("Done")) : null),
      missing ? el("span", { class: "guide-member-left" }, missing) : null);
  }));
  return el("section", { class: "guide-group", "aria-labelledby": "guide-group-title" },
    el("h3", { id: "guide-group-title" }, `${t("Still needed")} · ${group.title}`),
    group.note ? el("p", { class: "guide-note" }, group.note) : null,
    materials,
    members);
}

// Manual marks plus what the save shows as deposited for the open guide's group.
function guideDelivered() {
  const holdings = state.inventory && state.inventory.holdings;
  return guideWithSave(guideData && guideData.group, state.delivered, state.found, holdings);
}

function guideHeldText(hash) {
  const data = state.inventory;
  if (!hash || !data || !data.imported) return null;
  const held = guideHeld(data.holdings, data.places, hash);
  if (!held.length) return t("Not in your inventory");
  return held.map((x) => `${data.places[x.place] ? localText(data.places[x.place]) : t("Elsewhere")}: ${x.qty}`).join(" · ");
}

function guideIngredients(itemKey, ingredients) {
  const effective = guideDelivered();
  const rows = ingredients.map((ing) => {
    const qty = Number.isInteger(ing.qty) && ing.qty > 0 ? ing.qty : 1;
    const delivered = guideDeliveredCount(effective, itemKey, ing.id, qty);
    // The part the save accounts for: what is left of the total without any manual mark.
    const fromSave = guideDeliveredCount(guideWithSave(guideData.group, {}, state.found,
      state.inventory && state.inventory.holdings), itemKey, ing.id, qty);
    const held = guideHeldText(ing.save);
    const control = qty === 1
      ? el("input", {
        type: "checkbox", checked: delivered === 1, disabled: fromSave === 1, "aria-label": `${t("Delivered")}: ${ing.name}`,
        onchange: (e) => saveDelivered(itemKey, ing.id, e.target.checked ? 1 : 0, qty),
      })
      : el("input", {
        type: "number", min: String(fromSave), max: String(qty), step: "1", inputmode: "numeric", value: String(delivered),
        "aria-label": `${t("Delivered")}: ${ing.name}`,
        onchange: (e) => saveDelivered(itemKey, ing.id, Math.trunc(Number(e.target.value)), qty),
      });
    const where = guideWhereTarget(ing.where);
    return el("li", { class: "guide-ingredient", "data-ingredient": ing.id },
      el("div", { class: "guide-ingredient-row" },
        el("span", { class: "guide-ingredient-name" }, guideLabel(ing)),
        el("span", { class: "guide-qty" }, `×${qty}`),
        el("label", { class: "guide-delivered" }, control, el("span", {}, t("Delivered")))),
      fromSave ? el("p", { class: "guide-from-save" }, t("From your save: {count}", { count: fromSave })) : null,
      held ? el("p", { class: "guide-held" }, held) : null,
      where ? el("button", {
        type: "button", class: "link guide-where", onclick: () => openWhereFromGuide(where),
      }, t("Where to find: {name}", { name: where.item.name })) : null);
  });
  return guideSection(t("Ingredients"), el("ul", { class: "guide-ingredients" }, rows));
}

function renderGuide(focusIngredient = null) {
  const dialog = guideDialog();
  if (!guideData || !guideItem) return;
  const { entry, group, source } = guideData;
  const itemKey = guideData.key || guideItem.key;
  const head = el("header", { class: "guide-head" },
    el("h2", { id: "guide-title" }, guideItem.name),
    el("button", {
      type: "button", class: "guide-close", "aria-label": t("Close"), title: t("Close"),
      onclick: () => closeGuide(),
    }));
  const body = el("div", { class: "guide-body" });
  if (entry.confirmed === false) {
    body.append(el("p", { class: "guide-warning", role: "status" },
      el("strong", {}, t("Not confirmed")),
      entry.conflict ? el("span", {}, ` — ${entry.conflict}`) : null));
  }
  if (entry.ingredients && entry.ingredients.length) body.append(guideIngredients(itemKey, entry.ingredients));
  if (entry.how) body.append(guideSection(t("How"), el("p", { class: "guide-text" }, entry.how)));
  if (entry.unlock && entry.unlock.length) {
    body.append(guideSection(t("Unlock"), el("ul", { class: "guide-list" }, entry.unlock.map((x) => el("li", {}, x)))));
  }
  if (entry.available) body.append(guideSection(t("Available"), el("p", { class: "guide-text" }, entry.available)));
  if (entry.missable) body.append(guideSection(t("Missable"), el("p", { class: "guide-text" }, entry.missable)));
  if (entry.effect) body.append(guideSection(t("Effect"), el("p", { class: "guide-text" }, entry.effect)));
  if (entry.price) body.append(guideSection(t("Price"), el("p", { class: "guide-text" }, entry.price)));
  if (entry.places && entry.places.length) {
    body.append(guideSection(t("Places"), el("ul", { class: "guide-list" }, entry.places.map((x) => el("li", {}, x)))));
  }
  if (entry.conflict && entry.confirmed !== false) {
    body.append(guideSection(t("Conflict"), el("p", { class: "guide-text" }, entry.conflict)));
  }
  // The group's sum only says something when its entries have ingredients.
  const sums = group && group.items.some((m) => m.entry && (m.entry.ingredients || []).length);
  if (sums) body.append(guideGroupBlock(group, itemKey));
  if (entry.sources && entry.sources.length) {
    const links = entry.sources.map((s) => {
      const url = safeUrl(s.url);
      if (!url) return null;
      let label = s.label || "";
      if (!label) { try { label = new URL(url).hostname; } catch (_) { label = url; } }
      return el("li", {}, el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, label));
    }).filter(Boolean);
    if (links.length) body.append(guideSection(t("Sources"), el("ul", { class: "guide-links" }, links)));
  }
  if (source) body.append(el("p", { class: "guide-source" }, t("Source: {source}", { source })));
  dialog.replaceChildren(el("div", { class: "guide-box" }, head, body));
  if (focusIngredient) {
    const control = body.querySelector(`[data-ingredient="${CSS.escape(focusIngredient)}"] .guide-delivered input`);
    if (control) control.focus();
  }
}

async function saveDelivered(itemKey, ingredientId, count, qty) {
  const previous = state.delivered;
  state.delivered = guideSetDelivered(state.delivered, itemKey, ingredientId, count, qty);
  renderGuide(ingredientId);
  try {
    const r = await api("PUT", `${modeUrl()}/settings`, { delivered: state.delivered });
    if (r && r.delivered) state.delivered = r.delivered;
  } catch (err) {
    state.delivered = previous;
    renderGuide(ingredientId);
    alert(t("Could not save: {error}", { error: tMessage(err.message) }));
    return;
  }
  renderGuide(ingredientId);
}

// An ingredient's "Where to find" button: closes the guide so the map shows, even on a phone,
// then uses the existing where-to-find layer for the target entry.
function openWhereFromGuide({ list, item }) {
  closeGuide(false);
  showLocations(list, item);
}

// ---------- loading ----------

async function reloadProgress() {
  const p = await api("GET", `${modeUrl()}/progress`);
  state.found = new Set(p.done);
  state.summary = p.summary;
  state.reveal = p.reveal;
  state.delivered = p.delivered || {};
  state.sources = p.sources || {};
  state.notes = p.notes || {};
  state.steam = p.steam || { available: false, last_sync: null };
  state.save = p.save || { available: false, set_up: false, last_import: null };
  await loadInventory();
}

// ---------- save file import ----------

function renderSave() {
  const panel = $("#save-panel");
  panel.hidden = !state.save.available;
  settingsAlert(Boolean(state.save.available && state.save.problem));
  if (!state.save.available) return;
  const body = $("#save-body");
  const last = state.save.last_import;
  const status = el("p", { class: state.save.problem ? "hint error" : "hint", id: "save-status" },
    state.save.problem ? t("Save import isn't set up yet: {problem}", { problem: tMessage(state.save.problem) })
      : last ? t("Last import {when}: {found} done in the save, {added} newly ticked.", {
        when: new Date(last.at).toLocaleString(pageLocale()), found: last.found, added: last.added,
      })
      : t("Pick your save file to tick off what it shows as done. Nothing is ever unticked."));
  const file = el("input", { type: "file", hidden: true, "aria-label": t("Save file"), onchange: async (e) => {
    const chosen = e.target.files[0];
    e.target.value = "";
    if (chosen) await uploadSave(chosen);
  } });
  const browse = el("button", { type: "button", class: "primary", onclick: () => pickSave(file) }, t("Upload save file…"));
  const drive = state.config.onedrive && !state.save.problem ? el("div", { class: "onedrive", id: "onedrive-box" }) : "";
  const again = el("div", { class: "buttons", hidden: true });
  body.replaceChildren(file, again, el("div", { class: "buttons" }, browse), status, (last && tickedList(last.ticked)) || "",
    state.save.problem ? "" : el("p", { class: "hint" }, t("Or drop a save anywhere on the page.")), drive);
  if (drive) renderOneDrive();
  if (!state.save.problem) offerSavedFile(again, browse);
}

// ---------- the save picked last time (Chrome and Edge) ----------

// The browser can keep a reference to a picked file, never its path, and only in IndexedDB.
const HANDLES = "handles";

// One per person and mode, so two people sharing a browser never import each other's save.
function saveHandleKey() {
  return `${state.config.email || (state.me && state.me.steam_id) || ""}:${modeRef()}`;
}

function handleStore(mode, use) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("cairn", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(HANDLES);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(HANDLES, mode);
      const req = use(tx.objectStore(HANDLES));
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

// Puts "Update from <file>" first when this browser remembers the save.
async function offerSavedFile(box, browse) {
  if (!window.showOpenFilePicker) return;
  let handle;
  try {
    handle = await handleStore("readonly", (s) => s.get(saveHandleKey()));
  } catch (_) { return; /* storage unavailable: picking still works */ }
  if (!handle) return;
  box.replaceChildren(el("button", { type: "button", class: "primary", id: "save-again", onclick: () => updateFromSaved(handle) },
    t("Update from {name}", { name: handle.name })));
  box.hidden = false;
  browse.classList.remove("primary");
  browse.textContent = t("Choose another file…");
}

async function updateFromSaved(handle) {
  let chosen;
  try {
    if (await handle.requestPermission({ mode: "read" }) !== "granted") {
      $("#save-status").textContent = t("The browser wasn't allowed to read the save. Press the button again and allow it.");
      return;
    }
    chosen = await handle.getFile();
  } catch (_) {
    $("#save-status").textContent = t("Couldn't read {name}. It may have been moved: choose the file again.", { name: handle.name });
    return;
  }
  await uploadSave(chosen);
}

// Redraw everything an import can change.
async function refreshAfterImport() {
  await reloadProgress();
  if (state.pack.spoilers) $("#spoiler-select").value = state.reveal;
  pruneWhere();
  renderSidebar();
  renderProgress();
  renderMarkers();
  if (state.view === "checklist") renderChecklists();
  if (state.view === "history") renderHistory();
  if (state.view === "inventory") renderInventory();
  renderSave();
}

// ---------- OneDrive: fetch the save automatically (ADR 0005) ----------

// What the last OneDrive sign-in came back with (?onedrive=… after Microsoft returns), shown once.
let oneDriveNotice = null;
const ONEDRIVE_RESULTS = {
  connected: "Connected. Now pick the folder and file name.",
  declined: "The sign-in was cancelled, or permission wasn't given.",
  blocked: "Your organisation's sign-in rules (Conditional Access) blocked it. The server log (docker logs cairn) has Microsoft's error code.",
  tenant: "The Microsoft app only accepts its own organisation's accounts: set CAIRN_ONEDRIVE_TENANT to its Directory (tenant) ID and restart Cairn.",
  expired: "The sign-in took too long, or was finished in another browser. Connect again.",
  failed: "Connecting failed. The server log (docker logs cairn) has Microsoft's reason.",
};

async function renderOneDrive() {
  const box = $("#onedrive-box");
  if (!box) return;
  let status;
  try {
    status = await api("GET", "/api/onedrive");
  } catch (err) {
    box.replaceChildren(el("p", { class: "hint error" }, t("OneDrive: {error}", { error: tMessage(err.message) })));
    return;
  }
  if (!status.enabled) { box.replaceChildren(); return; }
  const heading = el("h3", {}, "OneDrive");
  const accountError = status.account && status.account.error;
  const notice = oneDriveNotice;
  if (notice) openSettings(true);
  oneDriveNotice = null;
  const noticeLine = (text, error) => el("p", { class: error ? "hint error" : "hint", id: "onedrive-status" }, text);
  if (!status.connected) {
    const connect = el("button", { type: "button", onclick: () => {
      // To Microsoft's sign-in page and back; the server keeps what it needs to finish.
      location.href = `/auth/onedrive/login?back=${encodeURIComponent(modeRef())}`;
    } }, t("Connect OneDrive"));
    box.replaceChildren(heading,
      el("p", { class: "hint" }, t("Connect the OneDrive your saves sync to, and Cairn fetches the save and imports it whenever it changes. Cairn only asks to read your files.")),
      el("div", { class: "buttons" }, connect),
      notice ? noticeLine(t(ONEDRIVE_RESULTS[notice] || ONEDRIVE_RESULTS.failed), notice !== "connected")
        : noticeLine((accountError && tMessage(accountError)) || "", Boolean(accountError)));
    return;
  }
  const link = state.save.onedrive;
  const folder = el("input", { type: "text", value: link ? link.folder : "", "aria-label": t("OneDrive folder"),
    placeholder: t("Folder, e.g. Documents/Rockstar Games/…/Profiles/1234ABCD") });
  const name = el("input", { type: "text", value: link ? link.file : "", "aria-label": t("Save file name"),
    placeholder: t("File, e.g. SRDR30015 (SRDR3* = newest)") });
  const line = el("p", { class: (link && link.error) || accountError ? "hint error" : "hint", id: "onedrive-status" },
    accountError ? tMessage(accountError)
      : notice === "connected" && !link ? t(ONEDRIVE_RESULTS.connected)
      : !link ? t("Pick the folder and file name to fetch.")
      : link.error ? t("Last check failed: {error}", { error: tMessage(link.error) })
      : link.checked_at ? t("Checked {when}. Cairn checks every few minutes and imports the save when it changes.", {
        when: new Date(link.checked_at).toLocaleString(pageLocale()),
      })
      : t("Not checked yet: Cairn checks every few minutes, or check now."));
  // Shows a problem from saving or disconnecting the OneDrive link in the status line.
  const oneDriveProblem = (text) => {
    line.className = "hint error";
    line.textContent = tMessage(text);
  };
  const save = el("button", { type: "button", onclick: async () => {
    try {
      const r = await api("PUT", `${modeUrl()}/onedrive`, { folder: folder.value, file: name.value, tz: new Date().getTimezoneOffset() });
      state.save.onedrive = r.onedrive;
      renderOneDrive();
    } catch (err) {
      oneDriveProblem(err.message);
    }
  } }, link ? t("Update") : t("Save"));
  const check = el("button", { type: "button", class: "primary", disabled: !link, onclick: async (e) => {
    e.target.disabled = true;
    line.className = "hint";
    line.textContent = t("Fetching the save from OneDrive…");
    try {
      const r = await api("POST", `${modeUrl()}/sync/onedrive`);
      await refreshAfterImport();
      $("#save-status").textContent += r.added.length ? "" : " " + t("Nothing new.");
    } catch (err) {
      await reloadProgress();  // the failed check is recorded with its reason
      renderSave();
    }
  } }, t("Check now"));
  const disconnect = el("button", { type: "button", onclick: async () => {
    if (!confirm(t("Disconnect OneDrive? Cairn forgets the sign-in and the folders you picked."))) return;
    try {
      await api("DELETE", "/api/onedrive");
      state.save.onedrive = null;
      renderOneDrive();
    } catch (err) {
      oneDriveProblem(err.message);
    }
  } }, t("Disconnect"));
  box.replaceChildren(heading,
    el("p", { class: "hint" }, status.account.name
      ? t("Connected as {name}.", { name: status.account.name })
      : t("Connected.")),
    el("div", { class: "steam-row" }, folder), el("div", { class: "steam-row" }, name, save),
    el("div", { class: "buttons" }, check, disconnect), line);
}

// Chrome and Edge's file picker reopens in the folder last used for the same id, so the
// game's save folder is one click away after the first upload; other browsers use the input.
async function pickSave(input) {
  if (!window.showOpenFilePicker) return input.click();
  let handle;
  try {
    [handle] = await window.showOpenFilePicker({ id: "cairn-save" });
  } catch (err) {
    if (err.name !== "AbortError") input.click();  // AbortError: the player cancelled
    return;
  }
  // Remembered only once it imported, so a wrong file never takes the save's place.
  const key = saveHandleKey();
  if (!await uploadSave(await handle.getFile())) return;
  try {
    await handleStore("readwrite", (s) => s.put(handle, key));
  } catch (_) { return; /* storage unavailable: it's picked again next time */ }
  const status = $("#save-status").textContent;
  renderSave();
  $("#save-status").textContent = status;
}

// Imports a save; true when it worked.
async function uploadSave(chosen) {
  openSettings(true);  // a save can be dropped with the group closed
  const status = $("#save-status");
  status.textContent = t("Reading the save…");
  try {
    const tz = new Date().getTimezoneOffset();
    const res = await fetch(`${modeUrl()}/sync/save?name=${encodeURIComponent(chosen.name)}&tz=${tz}`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Save-Name": chosen.name }, body: chosen,
    });
    if (res.status === 401) { showSignIn(); throw new Error(t("Please sign in.")); }
    const r = await res.json();
    if (!res.ok) throw new Error(typeof r.detail === "string" ? r.detail : res.statusText);
    await refreshAfterImport();
    $("#save-status").scrollIntoView({ block: "nearest" });
    $("#save-status").textContent += r.added.length ? "" : " " + t("Nothing new.");
    return true;
  } catch (err) {
    $("#save-status").textContent = t("Import failed: {error}", { error: tMessage(err.message) });
    settingsAlert(true);
    return false;
  }
}

// Dropping a file anywhere on the page imports it as a save, when this mode reads saves.
function savesDropped(e) {
  return state.save && state.save.available && !state.save.problem && e.dataTransfer && [...e.dataTransfer.types].includes("Files");
}
let dragDepth = 0;
document.addEventListener("dragenter", (e) => {
  if (!savesDropped(e)) return;
  dragDepth++;
  document.body.classList.add("dropping");
});
document.addEventListener("dragleave", () => {
  if (dragDepth && !--dragDepth) document.body.classList.remove("dropping");
});
document.addEventListener("dragover", (e) => {
  if (!savesDropped(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
});
document.addEventListener("drop", (e) => {
  dragDepth = 0;
  document.body.classList.remove("dropping");
  if (!savesDropped(e)) return;
  e.preventDefault();
  const chosen = e.dataTransfer.files[0];
  if (chosen) uploadSave(chosen);
});

// What a save import or Steam sync ticked: a list under its status line, by checklist or
// map category. A pin opens on the map; a checklist entry opens its list.
function tickedList(keys) {
  if (!keys || !keys.length) return null;
  const lists = new Map(state.pack.checklists.map((l) => [l.id, l]));
  const items = new Map();
  for (const l of state.pack.checklists) for (const s of l.sections) for (const i of s.items) items.set(i.key, [l, i]);
  const markers = new Map(state.pack.markers.map((m) => [m.key, m]));
  const groups = new Map();
  const add = (label, entry) => { if (!groups.has(label)) groups.set(label, []); groups.get(label).push(entry); };
  for (const key of keys) {
    if (items.has(key)) {
      const [list, item] = items.get(key);
      add(list.name, el("li", {}, el("button", { type: "button", class: "link", onclick: () => openChecklist(list.id) }, item.name)));
    } else if (markers.has(key)) {
      const m = markers.get(key);
      const cat = state.categories.get(m.category);
      add(cat ? cat.name : m.category, el("li", {}, el("button", { type: "button", class: "link", onclick: () => showMarker(m) }, m.name)));
    }
  }
  if (!groups.size) return null;
  return el("details", { class: "ticked" },
    el("summary", {}, t("Show what was ticked ({n})", { n: keys.length })),
    ...[...groups].map(([label, entries]) => el("div", {}, el("h3", {}, `${label} (${entries.length})`), el("ul", {}, entries))));
}

// ---------- history ----------

const SOURCE_NAMES = { user: "", steam: "Steam", save: "Save file" };

// What a done key is called and where it opens, or null when the pack no longer has it.
function describeKey(key) {
  for (const l of state.pack.checklists) {
    for (const s of l.sections) {
      const item = s.items.find((i) => i.key === key);
      if (item) {
        const hidden = isHidden(item.spoiler) || isHidden(s.spoiler);
        return { name: hidden ? t("Hidden entry") : item.name, where: hidden ? l.name : `${l.name} · ${s.name}`,
                 open: () => openChecklist(l.id) };
      }
    }
  }
  const m = state.pack.markers.find((mk) => mk.key === key);
  if (!m) return null;
  const cat = state.categories.get(m.category);
  return { name: m.name, where: cat ? cat.name : m.category, open: () => showMarker(m) };
}

// ---------- progress over time ----------

const SVG_NS = "http://www.w3.org/2000/svg";
function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

// Which chart scopes a done key counts towards: its checklist, or its marker category.
function scopesOf(key) {
  const out = ["all"];
  if (key.startsWith("check:")) {
    const id = key.slice(6).split("/")[0];
    const list = state.pack.checklists.find((l) => l.id === id);
    if (list && list.counted === false) out.pop();
    out.push(`list:${id}`);
  }
  else if (key.startsWith("marker:")) out.push(`cat:${key.slice(7).split("/")[0]}`);
  return out;
}

function historyScopes() {
  const s = state.summary || { done: 0, total: 0, checklists: {}, categories: {} };
  const scopes = [{ id: "all", name: t("Everything"), total: s.total }];
  for (const l of state.pack.checklists) scopes.push({ id: `list:${l.id}`, name: l.name, total: (s.checklists[l.id] || {}).total || 0 });
  for (const c of state.pack.categories) {
    if (c.tracked && !ownerOf(c.id)) scopes.push({ id: `cat:${c.id}`, name: c.name, total: (s.categories[c.id] || {}).total || 0 });
  }
  return scopes;
}

let chartScope = "all";

// A step line of how many entries were done over time, from the history's dates.
function progressChart(entries) {
  const scopes = historyScopes();
  if (!scopes.some((s) => s.id === chartScope)) chartScope = "all";
  const scope = scopes.find((s) => s.id === chartScope);
  const times = entries.filter((e) => scopesOf(e.item).includes(chartScope)).map((e) => Date.parse(e.at)).sort((a, b) => a - b);
  const select = el("select", { "aria-label": t("Show progress for"), onchange: (e) => {
    chartScope = e.target.value;
    $("#progress-chart").replaceWith(progressChart(entries));
  } }, scopes.map((s) => el("option", { value: s.id }, s.name)));
  select.value = chartScope;
  const head = el("div", { class: "chart-head" },
    el("h3", {}, t("{done} of {total} done", { done: times.length, total: scope.total })), select);
  if (times.length < 2) {
    return el("div", { id: "progress-chart", class: "chart" }, head,
      el("p", { class: "hint" }, times.length ? t("One entry done so far: the chart starts with the second.") : t("Nothing done here yet.")));
  }
  // Points: (time, done count after it), one per distinct time.
  const pts = [];
  times.forEach((time, i) => { if (pts.length && pts[pts.length - 1].t === time) pts[pts.length - 1].n = i + 1; else pts.push({ t: time, n: i + 1 }); });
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
  const fmt = (time, opts) => new Date(time).toLocaleDateString(pageLocale(), opts);
  const span = t1 - t0 > 300 * 86400e3 ? { year: "numeric", month: "short" } : { day: "numeric", month: "short" };
  const xTicks = [t0, (t0 + t1) / 2, t1].map((time, i) =>
    svg("text", { x: x(time), y: H - 8, "text-anchor": ["start", "middle", "end"][i], class: "tick" }, i === 2 ? t("Now") : fmt(time, span)));
  const cross = svg("line", { y1: T, y2: H - B, class: "cross", visibility: "hidden" });
  const dot = svg("circle", { r: 4.5, class: "dot", visibility: "hidden" });
  const area = svg("path", { d: `${d}V${y(0)}Z`, class: "area" });
  const line = svg("path", { d, class: "line" });
  const hit = svg("rect", { x: L, y: T, width: W - L - R, height: H - T - B, fill: "transparent" });
  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img",
    "aria-label": t("{scope}: {n} done, from {from} to now", {
      scope: scope.name, n: times.length, from: fmt(t0, { day: "numeric", month: "short", year: "numeric" }),
    }) },
    ...grid, area, line, ...xTicks, cross, dot, hit);
  const tip = el("div", { class: "chart-tip", hidden: true });
  const show = (clientX) => {
    const box = chart.getBoundingClientRect();
    const time = t0 + ((clientX - box.left) / box.width * W - L) / (W - L - R) * (t1 - t0);
    let i = pts.findIndex((p) => p.t > time) - 1;
    if (i === -2) i = pts.length - 1;
    if (i < 0) { hide(); return; }
    const p = pts[i];
    const added = p.n - (i ? pts[i - 1].n : 0);
    for (const [k, v] of [["x1", x(p.t)], ["x2", x(p.t)]]) cross.setAttribute(k, v);
    dot.setAttribute("cx", x(p.t)); dot.setAttribute("cy", y(p.n));
    cross.setAttribute("visibility", "visible"); dot.setAttribute("visibility", "visible");
    tip.textContent = t("{when}: {n} done (+{added})", {
      when: new Date(p.t).toLocaleString(pageLocale(), { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }),
      n: p.n, added,
    });
    tip.hidden = false;
    tip.style.left = `${(x(p.t) / W) * 100}%`;
    tip.style.top = `${(y(p.n) / H) * 100}%`;
  };
  const hide = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); };
  hit.addEventListener("pointermove", (e) => show(e.clientX));
  hit.addEventListener("pointerdown", (e) => show(e.clientX));
  hit.addEventListener("pointerleave", hide);
  return el("div", { id: "progress-chart", class: "chart" }, head, el("div", { class: "chart-plot" }, chart, tip));
}

async function renderHistory() {
  const box = $("#history");
  const ref = modeRef();
  let data;
  try {
    data = await api("GET", `${modeUrl()}/history?limit=5000`);
  } catch (e) {
    box.replaceChildren(el("p", { class: "hint error" }, t("Couldn't load the history: {error}", { error: tMessage(e.message) })));
    return;
  }
  if (modeRef() !== ref || state.view !== "history") return;  // switched away meanwhile
  const days = new Map();
  const LISTED = 500;
  for (const entry of data.entries.slice(0, LISTED)) {
    const info = describeKey(entry.item);
    if (!info) continue;
    const at = new Date(entry.at);
    const day = at.toLocaleDateString(pageLocale(), { weekday: "long", year: "numeric", month: "long", day: "numeric" });
    if (!days.has(day)) days.set(day, []);
    const source = t(SOURCE_NAMES[entry.source] ?? entry.source);
    days.get(day).push(el("li", { class: "item" },
      el("span", { class: "time" }, at.toLocaleTimeString(pageLocale(), { hour: "2-digit", minute: "2-digit" })),
      el("span", {}, el("button", { type: "button", class: "link", onclick: info.open }, info.name),
        el("span", { class: "where" }, info.where)),
      source ? el("span", { class: "source" }, source) : null));
  }
  const intro = el("p", { class: "hint" },
    data.total
      ? [
        data.total === 1
          ? t("When each of the 1 done entry was ticked, newest first.")
          : t("When each of the {total} done entries were ticked, newest first.", { total: data.total }),
        data.total > LISTED ? t("Showing the latest {n}.", { n: LISTED }) : "",
        t("Unticking an entry removes it from here."),
      ].filter(Boolean).join(" ")
      : t("Nothing ticked yet. Entries you tick, and those Steam or a save file tick, show up here with when."));
  box.replaceChildren(el("div", { class: "list" }, el("h2", {}, t("History")), data.total ? progressChart(data.entries) : "", intro,
    ...[...days].map(([day, entries]) => el("section", { class: "day" },
      el("h3", {}, `${day} `, el("span", { class: "count" }, `(${entries.length})`)), el("ul", {}, entries)))));
}

function showMarker(marker) {
  if (isSpoilerHidden(marker)) return;  // not revealed yet
  if (!mapShown()) setView("map");
  if (!state.visible.has(marker.category)) toggleCategory(marker.category);
  if (marker.map !== state.mapId) {
    $("#map-select").value = marker.map;
    $("#map-select").dispatchEvent(new Event("change"));
  }
  document.body.classList.remove("sidebar-open");
  setTimeout(() => openMarker(marker), 50);
}

// ---------- backup ----------

function setupBackup() {
  const status = $("#backup-status");
  const say = (text, error = false) => { status.hidden = !text; status.textContent = text; status.className = error ? "hint error" : "hint"; };
  // The server sends these as attachments, so navigating to them downloads the file and stays on the page.
  $("#backup-download").addEventListener("click", () => { say(""); window.location.href = "/api/backup"; });
  $("#export-csv").addEventListener("click", () => {
    say("");
    const lang = state.language && state.language !== "en" ? `?lang=${encodeURIComponent(state.language)}` : "";
    window.location.href = `${modeUrl()}/export.csv${lang}`;
  });
  $("#backup-restore").addEventListener("click", () => $("#backup-file").click());
  $("#backup-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    say(t("Restoring…"));
    try {
      const res = await fetch("/api/backup", { method: "POST", headers: { "Content-Type": "application/json" }, body: file });
      if (res.status === 401) { showSignIn(); throw new Error(t("Please sign in.")); }
      const r = await res.json();
      if (!res.ok) throw new Error(typeof r.detail === "string" ? r.detail : res.statusText);
      const n = r.added.done;
      say(n ? (n === 1
        ? t("Restored {n} done entry across your games ({already} were already done).", { n, already: r.in_file - n })
        : t("Restored {n} done entries across your games ({already} were already done).", { n, already: r.in_file - n }))
        : t("Nothing new: all {n} done entries in the backup are already done here.", { n: r.in_file }));
      await reloadProgress();
      renderSidebar();
      renderProgress();
      renderMarkers();
      if (state.view === "checklist") renderChecklists();
      if (state.view === "history") renderHistory();
    } catch (err) {
      say(t("Restore failed: {error}", { error: tMessage(err.message) }), true);
    }
  });
}

// ---------- Steam sync ----------

function renderSteam() {
  const panel = $("#steam-panel");
  panel.hidden = !state.steam.available;
  if (!state.steam.available) return;
  const body = $("#steam-body");
  if (!state.config.steam) {
    body.replaceChildren(el("p", { class: "hint" },
      t("Steam sync is not set up on the server. Set STEAM_API_KEY in its environment.")));
    return;
  }
  const signedIn = state.config.auth === "steam";
  const last = state.steam.last_sync;
  const status = el("p", { class: "hint", id: "steam-status" },
    last ? t("Last sync {when}: {unlocked} unlocked, {added} newly ticked.", {
      when: new Date(last.at).toLocaleString(pageLocale()), unlocked: last.unlocked, added: last.added,
    }) : t("Not synced yet."));
  const input = el("input", { type: "text", inputmode: "numeric", placeholder: "SteamID64 (7656119…)", value: state.steamId || "", "aria-label": "SteamID64" });
  const save = el("button", { type: "button", onclick: async () => {
    try {
      const r = await api("PUT", "/api/profile", { steam_id: input.value.trim() || null });
      state.steamId = r.steam_id;
      renderSteam();
    } catch (err) {
      status.textContent = tMessage(err.message);
    }
  } }, state.steamId ? t("Update") : t("Link"));
  const sync = el("button", { type: "button", class: "primary", disabled: !state.steamId && !signedIn, onclick: async (e) => {
    e.target.disabled = true;
    status.textContent = t("Syncing…");
    try {
      const r = await api("POST", `${modeUrl()}/sync/steam`);
      await reloadProgress();
      if (state.pack.spoilers) $("#spoiler-select").value = state.reveal;
      renderSidebar();
      renderProgress();
      renderMarkers();
      if (state.view === "checklist") renderChecklists();
      if (state.view === "history") renderHistory();
      renderSteam();
      $("#steam-status").textContent += r.added.length ? "" : " " + t("Nothing new.");
    } catch (err) {
      status.textContent = t("Sync failed: {error}", { error: tMessage(err.message) });
      settingsAlert(true);
      e.target.disabled = false;
    }
  } }, t("Sync now"));
  body.replaceChildren(
    signedIn
      ? el("p", { class: "hint" }, state.me
        ? t("Syncing achievements for {player}.", { player: state.me.name })
        : t("Syncing achievements for your account."))
      : el("div", { class: "steam-row" }, input, save),
    el("div", { class: "buttons" }, sync), status, (last && tickedList(last.ticked)) || "");
}

// ---------- static interface text ----------

// Elements whose text is pack data or filled by the page itself. Their own static
// attributes are still translated; nothing inside them is.
const STATIC_SKIP = "#categories, #checklist, #history, #inventory, #sources, #game-menu, #mode-tabs, #search-results, "
  + "#map-select, #style-select, #variant-select, #spoiler-select, #language-select, #theme-select, #steam-body, #save-body, "
  + "#overall-text, #overall-pct, #backup-status, #signin-error, #me-name, #account-email, #game-name, #variant-label, #spoiler-label";
const STATIC_ATTRS = ["title", "placeholder", "aria-label"];

let staticTextNodes = [];
let staticAttributes = [];
let sidebarToggleUpdate = null;

// Remembers each static text node and translatable attribute with its English original,
// once at startup, so switching to a pack without the language restores English.
function collectStaticText() {
  const skipped = (node, own = false) => {
    const hit = node.closest(STATIC_SKIP);
    return Boolean(hit && (!own || hit !== node));
  };
  const remember = (node, original) => {
    const match = original.match(/^(\s*)(.*?)(\s*)$/s);
    const text = match[2];
    // Symbols and the product name stay as they are.
    if (!text || text === "Cairn" || !/\p{L}/u.test(text)) return;
    staticTextNodes.push({ node, text, lead: match[1], trail: match[3] });
  };
  const titleNode = document.querySelector("title")?.firstChild;
  if (titleNode) remember(titleNode, titleNode.nodeValue);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement && !skipped(node.parentElement)) remember(node, node.nodeValue);
  }
  for (const node of document.querySelectorAll(STATIC_ATTRS.map((attr) => `[${attr}]`).join(", "))) {
    if (skipped(node, true)) continue;
    for (const attr of STATIC_ATTRS) {
      if (!node.hasAttribute(attr)) continue;
      const text = node.getAttribute(attr).trim();
      if (!text || text === "Cairn" || !/\p{L}/u.test(text)) continue;
      staticAttributes.push({ node, attr, text });
    }
  }
}

// Applies the interface text for the pack on screen (null for English) to the page frame.
function applyInterface(table) {
  setInterface(table);
  for (const { node, text, lead, trail } of staticTextNodes) node.nodeValue = lead + t(text) + trail;
  for (const { node, attr, text } of staticAttributes) node.setAttribute(attr, t(text));
  if (sidebarToggleUpdate) sidebarToggleUpdate();
}

// ---------- language ----------

// Dates and name sorting use the chosen language when it isn't English; in English the browser's own locale.
function pageLocale() {
  return state.language && state.language !== "en" ? state.language : undefined;
}

// The languages the page offers: English plus every translation the pack ships.
function packLanguages(pack) {
  return ["en", ...(pack.languages || []).filter((lang, i, all) => lang && lang !== "en" && all.indexOf(lang) === i)];
}

function languageName(code) {
  try {
    const name = new Intl.DisplayNames([code], { type: "language" }).of(code);
    if (name) return name;
  } catch (_) { /* unknown tag or no Intl.DisplayNames */ }
  return code;
}

// The number of loadPack calls so far; only the newest one may show its pack.
let loadSeq = 0;

// Fetches the interface text for a language (web/i18n/<lang>.json): a flat
// {English phrase: translated} object. Any failure warns and leaves the interface in English.
async function loadInterface(language) {
  try {
    const res = await fetch(`/i18n/${encodeURIComponent(language)}.json`);
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    const table = await res.json();
    if (!table || typeof table !== "object" || Array.isArray(table)) throw new Error("not a JSON object");
    return table;
  } catch (err) {
    console.warn(`Could not load the ${language} interface text; showing English.`, err);
    return null;
  }
}

// Picks a pack's language (saved, browser's exact match, else English) and fetches its
// catalogue from the pack itself and the interface text, never from shared state. A failed
// catalogue fetch warns and falls back to English; a failed interface fetch keeps the pack
// in its language with the interface in English.
async function loadTranslation(pack) {
  const language = pickLanguage(remembered("cairn:lang"), navigator.languages || [navigator.language], packLanguages(pack));
  if (language === "en") return { language, catalogue: null, text: null };
  const base = `/api/games/${encodeURIComponent(pack.game.id)}/modes/${encodeURIComponent(pack.id)}`;
  const [catalogue, text] = await Promise.all([
    api("GET", `${base}/i18n/${encodeURIComponent(language)}`).catch((err) => {
      console.warn(`Could not load the ${language} translation; showing English.`, err);
      return null;
    }),
    loadInterface(language),
  ]);
  if (!catalogue) return { language: "en", catalogue: null, text: null };
  return { language, catalogue, text };
}

// Shows the selector and <html lang> for the pack now on screen.
function showLanguage(pack, language) {
  const available = packLanguages(pack);
  const select = $("#language-select");
  $("#language-wrap").hidden = available.length < 2;
  select.replaceChildren(...available.map((code) => el("option", { value: code }, languageName(code))));
  select.value = language;
  document.documentElement.lang = language;
}

async function loadPack(ref) {
  const load = ++loadSeq;
  closeGuide(false);
  const [gameId, modeId] = ref.split("/");
  const pack = await api("GET", `/api/games/${encodeURIComponent(gameId)}/modes/${encodeURIComponent(modeId)}`);
  const { language, catalogue, text } = await loadTranslation(pack);
  if (load !== loadSeq) return;
  if (catalogue) localise(pack, catalogue);
  applyInterface(text);
  state.pack = pack;
  state.language = language;
  state.catalogue = catalogue;
  showLanguage(pack, language);
  showThemes();
  applyGameLook(pack.game);
  state.categories = new Map(state.pack.categories.map((c) => [c.id, c]));
  const view = loadView();
  // Categories added to the pack since the view was saved get their default
  // visibility instead of looking hidden. (Views saved before "known" existed
  // treat every category they don't list as new.)
  const savedKnown = new Set(view && view.known ? view.known : view ? view.visible : []);
  state.visible = new Set(state.pack.categories
    .filter((c) => (view && savedKnown.has(c.id) ? view.visible.includes(c.id) : c.shown !== false))
    .map((c) => c.id));
  state.variant = view && state.pack.variant && state.pack.variant.values.includes(view.variant) ? view.variant : "";
  state.hideFound = Boolean(view && view.hideFound);
  state.hideLater = !(view && view.hideLater === false);  // on unless turned off
  const mapIds = state.pack.maps.map((m) => m.id);
  state.mapId = view && mapIds.includes(view.mapId) ? view.mapId : (mapIds[0] || null);
  state.view = view && ["checklist", "history", "inventory"].includes(view.view) ? view.view : "map";
  $("#checklist").replaceChildren();
  $("#history").replaceChildren();
  $("#inventory").replaceChildren();
  inventoryQuery = "";
  state.moving = null;
  setHint(null);
  await reloadProgress();
  const areas = await api("GET", `${modeUrl()}/areas`).catch((err) => {
    console.warn("Could not load the areas; grouping by list.", err);
    return noAreas();
  });
  // A later switch that failed leaves this pack on screen; still finish drawing it.
  if (state.pack !== pack) return;
  // Not closeLives(): that turns entries off, and saveWhere would write them under the new mode.
  if (lives.tints) lives.tints.remove();
  lives.tints = null;
  if (lives.panel) lives.panel.remove();
  Object.assign(lives, { open: false, panel: null, area: null, counts: null, note: "", radius: 0 });
  state.areas = areas;
  state.counts = {};
  countsKey = "";
  whereNotice = "";
  whereLoadSeq++;
  closeWherePopup();
  detachWhereLayers();
  removeWhereHeat();
  state.where = [];
  whereQuery = "";
  whereGroupChoice = savedWhereGroups();
  whereDisplay = "points";
  setupMap();
  restoreWhere();
  applyView();
  renderSidebar();
  renderProgress();
  renderMarkers();
  renderSteam();
  renderSave();
  if (location.hash !== `#${ref}`) history.replaceState(null, "", `#${ref}`);
  remember(LAST_REF_KEY, ref);
  remember(lastModeKey(gameId), modeId);
  renderModeTabs();
}

// The server only ever sends a code; the text shown is fixed here.
const SIGNIN_ERRORS = {
  cancelled: "Sign-in was cancelled.",
  not_steam: "That sign-in response did not come from Steam.",
  state_mismatch: "That sign-in was started in a different browser or took too long. Please try again.",
  wrong_address: "Steam returned to a different address. The server's CAIRN_PUBLIC_URL may be wrong.",
  bad_account: "Steam did not return a valid account.",
  unsigned: "The sign-in response was incomplete. Please try again.",
  expired: "The sign-in response expired. Please try again.",
  replayed: "That sign-in response was already used. Please try again.",
  not_confirmed: "Steam did not confirm the sign-in.",
  unreachable: "Could not reach Steam to confirm the sign-in. Please try again later.",
  not_allowed: "This Steam account isn't on this Cairn's list of players. Ask the owner to add you.",
};

function showSignIn(code) {
  $("#signin").hidden = false;
  const box = $("#signin-error");
  box.hidden = !code;
  box.textContent = code ? t(SIGNIN_ERRORS[code] || "Sign-in failed. Please try again.") : "";
}

function canEdit() {
  return state.config.editing && (state.config.auth !== "steam" || Boolean(state.me && state.me.admin));
}

async function init() {
  state.config = await api("GET", "/api/config");
  {
    const params = new URLSearchParams(location.search);
    if (params.has("onedrive")) {
      oneDriveNotice = params.get("onedrive");
      params.delete("onedrive");
      const rest = params.toString();
      history.replaceState(null, "", location.pathname + (rest ? `?${rest}` : "") + location.hash);
    }
  }
  if (state.config.email) {  // signed in through Cloudflare Access
    $("#account-panel").hidden = false;
    $("#account-email").textContent = state.config.email;
  }
  if (state.config.auth === "steam") {
    const params = new URLSearchParams(location.search);
    const error = params.get("signin_error");
    if (error) history.replaceState(null, "", location.pathname + location.hash);
    state.me = await api("GET", "/auth/me");
    if (!state.me.signed_in) {
      showSignIn(error);
      return;
    }
    $("#me").hidden = false;
    $("#me-name").textContent = state.me.name;
    $("#me-avatar").src = state.me.avatar || "";
    $("#signout").addEventListener("click", async () => {
      await api("POST", "/auth/logout");
      location.reload();
    });
  }
  try {
    state.steamId = (await api("GET", "/api/profile")).steam_id;
  } catch (_) {
    state.steamId = null;
  }
  const games = await api("GET", "/api/games");
  state.games = games;
  const refs = games.flatMap((g) => g.modes.map((m) => `${g.id}/${m.id}`));
  if (!refs.length) {
    $("#overall-text").textContent = t("No games installed");
    $("#game-switch").hidden = true;
    return;
  }
  // Start where the link says, else where this browser was last, else the first game.
  const fromHash = decodeURIComponent(location.hash.slice(1));
  const last = remembered(LAST_REF_KEY);
  const start = refs.includes(fromHash) ? fromHash : refs.includes(last) ? last : refs[0];
  setupGamePicker(refs);

  $("#map-select").addEventListener("change", (e) => {
    state.mapId = e.target.value;
    state.moving = null;
    setHint(null);
    saveView();
    setupMap();
    applyView();
    renderMarkers();
    renderStylePicker();
  });
  $("#style-select").addEventListener("change", (e) => {
    try { localStorage.setItem(styleKey(currentMap()), e.target.value); } catch (_) { /* storage unavailable */ }
    applyStyle();
  });
  $("#variant-select").addEventListener("change", (e) => { state.variant = e.target.value; saveView(); renderMarkers(); });
  $("#hide-found").addEventListener("change", (e) => { state.hideFound = e.target.checked; saveView(); renderMarkers(); });
  $("#hide-later").addEventListener("change", (e) => {
    state.hideLater = e.target.checked;
    saveView();
    renderMarkers();
    const hidden = whereHidden(state.where, whereGroupChoice);
    redrawWhereLayers(hidden);
    refreshWhereTitles(hidden);
    renderWhereBlock();
    refreshSearchResults();
  });
  $("#show-all").addEventListener("click", () => { state.visible = new Set(state.categories.keys()); saveView(); renderSidebar(); renderProgress(); renderMarkers(); });
  $("#show-none").addEventListener("click", () => { state.visible = new Set(); saveView(); renderSidebar(); renderProgress(); renderMarkers(); });
  setupBackup();
  setupSearch();
  setupInstall();
  $("#reset").addEventListener("click", async () => {
    if (!confirm(t("Reset all progress for {mode}?", { mode: modeTitle() }))) return;
    state.summary = await api("DELETE", `${modeUrl()}/progress`);
    state.reveal = state.summary.reveal;
    state.found = new Set();
    state.delivered = {};
    state.sources = {};
    pruneWhere();
    const hidden = whereHidden(state.where, whereGroupChoice);
    redrawWhereLayers(hidden);
    refreshWhereTitles(hidden);
    renderSidebar();
    renderProgress();
    renderMarkers();
    if (state.view === "checklist") renderChecklists();
    if (state.view === "history") renderHistory();
  });
  $("#edit-wrap").hidden = !canEdit();
  for (const b of document.querySelectorAll("#view-tabs button")) {
    b.addEventListener("click", () => {
      const view = b.dataset.view;
      // Beside the map, the Checklist tab also closes it.
      setView(view === "checklist" && state.view === view && listBeside() ? "map" : view);
    });
  }
  $("#language-select").addEventListener("change", (e) => {
    remember("cairn:lang", e.target.value);
    location.reload();
  });
  $("#spoiler-select").addEventListener("change", (e) => {
    const target = e.target.value;
    if (levelIndex(target) > levelIndex(state.reveal)
        && !confirm(t("Reveal everything up to {level}? This may show story spoilers.", { level: levelName(target) }))) {
      e.target.value = state.reveal;
      return;
    }
    setReveal(target);
  });
  $("#edit-mode").addEventListener("change", (e) => {
    state.editMode = e.target.checked;
    state.moving = null;
    setHint(null);
    if (map) map.closePopup();
    $("#map").classList.toggle("editing", state.editMode);
  });
  setupSidebarToggle();
  setupSettings();
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.moving) { state.moving = null; setHint(null); }
  });
  window.addEventListener("hashchange", () => {
    const ref = decodeURIComponent(location.hash.slice(1));
    if (ref && ref !== modeRef() && refs.includes(ref)) loadPack(ref);
  });

  await loadPack(start);
}

collectStaticText();
init().catch((err) => {
  $("#overall-text").textContent = t("Failed to load: {error}", { error: tMessage(err.message) });
});
