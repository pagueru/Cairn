// Builds the page: loads the mode, holds its state and hands every front the same ctx.
import { api, onSignIn } from "./api.js";
import { el, notify } from "./dom.js";
import { createEntities } from "./entity.js";
import { mount as mountArea } from "./area.js";
import { mount as mountFilters } from "./filters.js";
import { mount as mountHeader } from "./header.js";
import { t, applyTheme, guideSetDelivered, savedTheme, setInterface, tMessage } from "./legacy.js";
import { mount as mountEdit } from "./map/edit.js";
import { mount as mountMap } from "./map/map.js";
import { loadPack, packUrl } from "./pack.js";
import { mount as mountPanel } from "./panel.js";
import { loadPrefs, mergeLayers, readPref, savePrefs, writePref } from "./prefs.js";
import { createProgress } from "./progress.js";
import { mount as mountSave } from "./save.js";
import { mount as mountSearch } from "./search.js";
import { mount as mountSettings } from "./settings.js";
import { createStore } from "./store.js";
import { mount as mountBag } from "./views/bag.js";
import { mount as mountCollection } from "./views/collection.js";
import { mount as mountHistory } from "./views/history.js";
import { mount as mountNow } from "./views/now.js";
import { visiblePack } from "./visible.js";

const SCREEN_KEY = "cairn:next:screen";

// One line per front: [root selector, its mount(root, ctx)]. The header comes first: it makes the
// slots other fronts fill.
const fronts = [
  ["#top", mountHeader],
  ["#search-slot", mountSearch],
  ["#save-status", mountSave],
  ["#settings-slot", mountSettings],
  ["#screen-collection", mountCollection],
  ["#screen-bag", mountBag],
  ["#panel", mountPanel],
  ["#filters", mountFilters],
  ["#screen-now", mountNow],
  ["#screen-history", mountHistory],
  ["#map-area", mountMap],
  ["#map-area", mountEdit],
  ["#panel", mountArea], // after the map: it adds its button there
];

const STEAM_ART = "https://cdn.cloudflare.steamstatic.com/steam/apps";

// Who opened the panel, or the node that took its place when its screen was redrawn.
const OPENER_KEYS = ["data-key", "data-id", "data-open", "data-name", "data-goal"];
function sameOpener(node) {
  if (!node || node.isConnected) return node;
  const key = OPENER_KEYS.find((name) => node.hasAttribute(name));
  return key ? document.querySelector(`#stage > div:not([hidden]) [${key}="${CSS.escape(node.getAttribute(key))}"]`) : null;
}

const ready = () => { document.documentElement.dataset.ready = "true"; };

function showSignIn() {
  document.body.replaceChildren(el("a", { href: "/auth/steam/login" }, t("Sign in through Steam")));
}

async function start() {
  onSignIn(showSignIn);
  const config = await api("GET", "/api/config");
  if (config.auth === "steam" && !(await api("GET", "/auth/me")).signed_in) {
    showSignIn();
    return;
  }
  const games = await api("GET", "/api/games");
  const refs = games.flatMap((g) => g.modes.map((m) => `${g.id}/${m.id}`));
  if (!refs.length) {
    notify(t("No games installed"));
    return;
  }
  const ref = [decodeURIComponent(location.hash.slice(1)), readPref("cairn:last")].find((r) => refs.includes(r)) || refs[0];
  const { pack, language, text } = await loadPack(ref); // kept here: it never enters the store
  setInterface(text);
  document.documentElement.lang = language;

  const saved = loadPrefs();
  const store = createStore({
    ref, language, config, view: null, reveal: null, found: new Set(), summary: null, sources: {}, save: null,
    steam: null, notes: {}, delivered: {}, hideLater: saved?.hideLater !== false,
    layers: new Set(mergeLayers(saved, pack.categories)), onlyMissing: saved?.onlyMissing !== false,
    filtersOpen: saved?.filtersOpen !== false, panel: null, screen: "map", screens: [{ id: "map", label: t("Map"), order: 0 }],
    inventory: null, inventoryError: false, guides: null, guidesError: false, areas: null, areasError: false, starts: null, unlocks: null,
    history: null, historyError: false, species: new Map(), speciesMode: "points", speciesGroups: {},
  });
  const modeUrl = () => packUrl(store.get().ref);
  const progress = createProgress({
    api, store, modeUrl, guideSetDelivered,
    onError: (err) => notify(t("Could not save: {error}", { error: tMessage(err.message) })),
  });
  await progress.load();

  let areas = null; // as served; the store's copy has the closed regions taken out
  const shownAreas = () => areas && { ...areas, regions: store.get().view.regions(areas.regions) };
  const showPack = () => {
    const view = visiblePack(pack, store.get());
    store.set({ view });
    store.set({ areas: shownAreas() });
  };
  showPack();
  store.subscribe(["reveal", "found", "hideLater"], showPack);
  store.subscribe(["layers", "onlyMissing", "filtersOpen", "hideLater"], (s) => {
    savePrefs({ ...s, layers: [...s.layers], known: s.view.categories.map((c) => c.id) });
  });
  // The chosen theme, or the game's own colours and art.
  const applyLook = () => {
    const root = document.documentElement;
    applyTheme(pack.game.theme || {});
    if (savedTheme()) delete root.dataset.look; else root.dataset.look = "game";
    const app = pack.game.platforms?.steam?.app_id;
    if (app) root.style.setProperty("--hero", `url("${STEAM_ART}/${encodeURIComponent(app)}/library_hero.jpg")`);
  };
  applyLook();

  // The secondary data: one failing leaves the others.
  const loadExtra = async (key, path, use = (data) => data) => {
    try {
      const data = await api("GET", `${modeUrl()}/${path}`);
      const value = use(data);
      // The same answer is not set again: a redraw would drop the focus.
      const same = JSON.stringify(value) === JSON.stringify(store.get()[key]);
      store.set({ ...(same ? {} : { [key]: value }), [`${key}Error`]: false });
    } catch (err) {
      console.warn(`Could not load ${key}`, err);
      store.set({ [`${key}Error`]: true });
    }
  };
  const loadInventory = () => (pack.inventory ? loadExtra("inventory", "inventory") : null);
  const loadUnlocks = () => loadExtra("unlocks", "unlocks");
  const loadHistory = () => loadExtra("history", "history?limit=5000");

  const provided = {};
  let opener = null;
  const ctx = {
    store,
    api,
    modeUrl,
    entities: null,
    applyLook,
    // Changes the pack kept here (a point added, edited or removed) and redraws from it.
    updatePack(fn) {
      fn(pack);
      showPack();
    },
    packVariant: pack.variant ?? null, // what a point's form offers
    // A tab in the header, in `order`.
    addScreen(screen) {
      store.set({ screens: [...store.get().screens, screen].sort((a, b) => a.order - b.order) });
    },
    go(screen) {
      for (const node of document.querySelectorAll('[id^="screen-"]')) node.hidden = node.id !== `screen-${screen}`;
      writePref(SCREEN_KEY, screen);
      store.set({ screen });
    },
    openPanel(panel, trigger) {
      // A link inside the panel goes away with it: closing returns to who opened the first one.
      if (!(store.get().panel && trigger?.closest?.("#panel"))) opener = trigger || null;
      store.set({ panel });
    },
    closePanel() {
      store.set({ panel: null });
      sameOpener(opener)?.focus();
      opener = null;
    },
    markDone: progress.markDone,
    setReveal: progress.setReveal,
    saveNote: progress.saveNote,
    setDelivered: progress.setDelivered,
    provide(name, fn) { provided[name] = fn; },
    focusMarker: (key) => provided.focusMarker?.(key),
    showPlace: (at) => provided.showPlace?.(at), // a temporary mark, not a pin
    showSpecies: (key, options) => provided.showSpecies?.(key, options),
    hideSpecies: (key) => provided.hideSpecies?.(key),
    mapView: () => provided.mapView?.() ?? null, // { map, centre, zoom, bounds }
    regionShape: (id) => provided.regionShape?.(id) ?? null,
    openSave: () => provided.openSave?.(), // the save panel, with its file picker
    openCollection: (id) => provided.openCollection?.(id), // one list or category of the collection
    async reload() {
      await progress.load();
      await Promise.all([loadInventory(), loadUnlocks(), loadHistory()]);
    },
  };

  // Text from a local file: a string, or {language: string}.
  const localText = (value) => (value && typeof value === "object"
    ? value[language] || value.en || Object.values(value)[0] || "" : value || "");
  ctx.localText = localText;
  // Subscribed before any front, so a front that hears one of these keys finds the new entities.
  const buildEntities = () => {
    const { view, guides, inventory, notes, sources, summary, delivered, found, starts, unlocks } = store.get();
    ctx.entities = createEntities({ view, guides, inventory, notes, sources, delivered, found, starts, unlocks, needs: summary.needs || {}, text: localText });
  };
  buildEntities();
  store.subscribe(["view", "guides", "inventory", "notes", "sources", "summary", "delivered", "starts", "unlocks"], buildEntities);

  for (const [selector, mount] of fronts) mount(document.querySelector(selector), ctx);

  const last = readPref(SCREEN_KEY);
  ctx.go(store.get().screens.some((s) => s.id === last) ? last : "map");
  ready();

  // Coming back to the tab: what another tab, Steam or a save import changed meanwhile.
  let reloaded = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || Date.now() - reloaded < 60000) return;
    reloaded = Date.now();
    ctx.reload().catch((err) => console.warn("Could not reload", err));
  });

  loadInventory();
  loadExtra("guides", "guides");
  loadExtra("starts", "missions");
  loadExtra("areas", "areas", (data) => { areas = data; return shownAreas(); });
  loadUnlocks();
  loadHistory();
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => { /* not over HTTPS, or blocked: the page works anyway */ });
}

start()
  .catch((err) => notify(t("Failed to load: {error}", { error: tMessage(err.message) })))
  .finally(ready);
