// Builds the page: loads the mode, holds its state and hands every front the same ctx.
import { api, onSignIn } from "./api.js";
import { el, notify } from "./dom.js";
import { t, applyTheme, guideSetDelivered, savedTheme, setInterface, tMessage } from "./legacy.js";
import { loadPack, packUrl } from "./pack.js";
import { loadPrefs, mergeLayers, readPref, savePrefs, writePref } from "./prefs.js";
import { createProgress } from "./progress.js";
import { createStore } from "./store.js";
import { visiblePack } from "./visible.js";

const SCREEN_KEY = "cairn:next:screen";

// One line per front: [root selector, its mount(root, ctx)].
const fronts = [];

const ready = () => { document.documentElement.dataset.ready = "true"; };

function showSignIn() {
  document.body.replaceChildren(el("a", { href: "/" }, t("Sign in on the current page")));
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
    filtersOpen: saved?.filtersOpen !== false, panel: null, screen: "map",
    inventory: null, inventoryError: false, guides: null, guidesError: false, areas: null, areasError: false,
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
  applyTheme(pack.game.theme || {});
  if (!savedTheme()) document.documentElement.dataset.look = "game";

  // The secondary data: one failing leaves the others.
  const loadExtra = async (key, path, use = (data) => data) => {
    try {
      const data = await api("GET", `${modeUrl()}/${path}`);
      store.set({ [key]: use(data), [`${key}Error`]: false });
    } catch (err) {
      console.warn(`Could not load ${key}`, err);
      store.set({ [`${key}Error`]: true });
    }
  };
  const loadInventory = () => (pack.inventory ? loadExtra("inventory", "inventory") : null);
  const loadHistory = () => loadExtra("history", "history?limit=5000");

  const provided = {};
  let opener = null;
  const ctx = {
    store,
    api,
    modeUrl,
    entities: null,
    screens: [{ id: "map", label: t("Map") }],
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
      if (opener?.isConnected) opener.focus();
      opener = null;
    },
    markDone: progress.markDone,
    setReveal: progress.setReveal,
    saveNote: progress.saveNote,
    setDelivered: progress.setDelivered,
    provide(name, fn) { provided[name] = fn; },
    focusMarker: (key) => provided.focusMarker?.(key),
    showSpecies: (key, options) => provided.showSpecies?.(key, options),
    hideSpecies: (key) => provided.hideSpecies?.(key),
    async reload() {
      await progress.load();
      await Promise.all([loadInventory(), loadHistory()]);
    },
  };

  // The single place to connect entity.js:
  // ctx.entities = createEntities({ ...store.get(), sources: store.get().view.sources, needs: store.get().summary.needs })
  const buildEntities = () => { ctx.entities = null; };
  buildEntities();
  store.subscribe(["view", "guides", "inventory", "notes", "summary"], buildEntities);

  for (const [selector, mount] of fronts) mount(document.querySelector(selector), ctx);

  // Stands in for the header's #progress while no front provides one.
  if (!document.getElementById("progress")) {
    const node = el("p", { id: "progress" });
    const show = ({ summary }) => { node.textContent = t("{done} of {total}", summary); };
    show(store.get());
    store.subscribe(["summary"], show);
    document.body.append(node);
  }

  const last = readPref(SCREEN_KEY);
  ctx.go(ctx.screens.some((s) => s.id === last) ? last : "map");
  ready();

  loadInventory();
  loadExtra("guides", "guides");
  loadExtra("areas", "areas", (data) => { areas = data; return shownAreas(); });
  loadHistory();
}

start()
  .catch((err) => notify(t("Failed to load: {error}", { error: tMessage(err.message) })))
  .finally(ready);
