// Checks the screenless modules of web/next without a browser: node tests/next_check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { clusterPins, completable, inkOn, pinShape, pinSvg, setIcons } from "../web/next/js/map/pins.js";
import { mergeLayers } from "../web/next/js/prefs.js";
import { createProgress } from "../web/next/js/progress.js";
import { createStore } from "../web/next/js/store.js";
import { visiblePack } from "../web/next/js/visible.js";

// ---------- store.js ----------
{
  // one call per change, only for the keys that changed
  const s = createStore({ a: 1, b: 1 });
  const calls = [];
  const stop = s.subscribe(["a"], (state) => calls.push(state.a));
  s.set({ b: 2 }); s.set({ a: 1 }); s.set({ a: 2, b: 3 });
  assert.deepEqual(calls, [2]);
  assert.deepEqual(s.get(), { a: 2, b: 3 });
  stop(); s.set({ a: 9 });
  assert.deepEqual(calls, [2]);
  // two watched keys in one patch: still one call
  let both = 0;
  s.subscribe(["a", "b"], () => { both += 1; });
  s.set({ a: 10, b: 11 });
  assert.equal(both, 1);
}

// ---------- visible.js ----------
{
  const item = (id, extra = {}) => ({ id, key: `check:relics/${id}`, name: id, spoiler: null, notes: "", links: [], secret: false, ...extra });
  const marker = (category, id, extra = {}) => ({ id, category, key: `marker:${category}/${id}`, map: "main", name: id, spoiler: null, item: null, ...extra });
  const PACK = {
    spoilers: { label: "Chapter", levels: [{ id: "c1", name: "Chapter 1" }, { id: "c2", name: "Chapter 2" }] },
    maps: [{ id: "main" }],
    categories: [{ id: "bones", tracked: true, shown: false }, { id: "relics", tracked: false, shown: true }],
    markers: [marker("bones", "a"), marker("bones", "far", { spoiler: "c2" }), marker("relics", "coin")],
    checklists: [{
      id: "relics", markers: "relics", sections: [
        { id: "first", name: "First", spoiler: null, items: [
          item("coin"),
          item("late", { name: "Late item", spoiler: "c2" }),
          item("secret", { name: "Secret relic", notes: "Secret relic notes", secret: true }),
        ] },
        { id: "later", name: "Later", spoiler: "c2", items: [item("x"), item("y")] },
      ],
    }],
  };
  const view = (reveal, found = [], hideLater = true) => visiblePack(PACK, { reveal, found: new Set(found), hideLater });
  const itemOf = (v, sectionId, index) => v.checklists[0].sections.find((s) => s.id === sectionId).items[index];

  const closed = view("c1");
  assert.ok(closed.closedEntries instanceof Set && closed.closedEntries.has("check:relics/late") && !closed.closedEntries.has("check:relics/coin"));
assert.deepEqual(closed.markers.map((m) => m.key), ["marker:bones/a", "marker:relics/coin"]);
  assert.equal(closed.markers[1].doneKey, "check:relics/coin");
  assert.deepEqual(closed.levels, PACK.spoilers.levels);
  assert.deepEqual(closed.maps, PACK.maps);
  assert.deepEqual(closed.categories, [{ id: "bones", tracked: true, shown: false, list: null }, { id: "relics", tracked: false, shown: true, list: "relics" }]);
  const [first, later] = closed.checklists[0].sections;
  assert.equal(first.items[0].done, false);
  assert.deepEqual(later, { id: "later", hidden: true, level: "c2", levelName: "Chapter 2", count: 2 });
  assert.ok(!JSON.stringify(closed).includes("Secret relic"));
  // a found pin in a closed region stays; hideLater off shows them all; c2 opens the section
  assert.equal(view("c1", ["marker:bones/far"]).markers.length, 3);
  assert.equal(view("c1", [], false).markers.length, 3);
  assert.equal(view("c2").checklists[0].sections[1].hidden, false);
  // a closed item in an open section keeps its place without its name, unless done
  assert.deepEqual(itemOf(closed, "first", 1), { hidden: true, levelName: "Chapter 2" });
  assert.equal(itemOf(view("c1", ["check:relics/late"]), "first", 1).name, "Late item");
  // a secret entry not done gives no name and no notes
  assert.deepEqual(itemOf(closed, "first", 2), { key: "check:relics/secret", secret: true, done: false });
  assert.equal(itemOf(view("c1", ["check:relics/secret"]), "first", 2).name, "Secret relic");
  // regions follow their spoiler level, as long as hiding is on
  const regions = [{ id: "n" }, { id: "s", spoiler: "c2" }];
  assert.deepEqual(closed.regions(regions).map((r) => r.id), ["n"]);
  assert.equal(view("c2").regions(regions).length, 2);
  assert.equal(view("c1", [], false).regions(regions).length, 2);
}

// ---------- map/pins.js ----------
{
  // web/icons.js is a classic script: run it as the browser would and hand its art over
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(new URL("../web/icons.js", import.meta.url), "utf8"), context, { filename: "web/icons.js" });
  const { ICONS, ICON_DOT } = vm.runInContext("({ ICONS, ICON_DOT })", context);
  setIcons(ICONS, ICON_DOT);

  assert.equal(pinShape({ tracked: false }), "square");
  assert.equal(pinShape({ tracked: true, list: null, icon: "bone" }), "diamond");
  assert.equal(pinShape({ tracked: false, list: "relics", icon: "map" }), "diamond");
  assert.equal(pinShape({ tracked: true, icon: "paw" }), "circle");
  assert.equal(pinShape({ tracked: true, icon: "fish" }), "circle");
  assert.equal(completable({ tracked: false, list: null }), false);
  assert.equal(completable({ tracked: false, list: "relics" }), true);
  assert.equal(inkOn("#f2d024"), "#14181b");
  assert.equal(inkOn("#263238"), "#ffffff");

  const near = [{ key: "a", x: 10, y: 10 }, { key: "b", x: 14, y: 12 }, { key: "c", x: 20, y: 18 }, { key: "d", x: 400, y: 400 }];
  const groups = clusterPins(near);
  assert.deepEqual(groups.map((g) => g.members.length).sort(), [1, 3]);
  assert.equal(new Set(groups.map((g) => g.key)).size, 2);
  // two together stay two pins; the grid follows the map, so panning never regroups
  assert.deepEqual(clusterPins(near.slice(0, 2)).map((g) => [g.key, g.x, g.y]), [["a", 10, 10], ["b", 14, 12]]);

  const BONES = { id: "bones", tracked: true, list: null, icon: "bone", colour: "#263238" };
  assert.notEqual(pinSvg(BONES, true), pinSvg(BONES, false));
  assert.ok(pinSvg(BONES, false).includes(ICONS.bone));
  assert.ok(pinSvg({ ...BONES, icon: "constructor" }, false).includes(ICON_DOT));
  const bad = pinSvg({ ...BONES, colour: '"><script>' }, false);
  assert.ok(bad.includes("#808080") && !bad.includes("<script"));
}

// ---------- visible.js: review fixes ----------
{
  const item = (id, extra = {}) => ({ id, key: `check:a/${id}`, name: id, spoiler: null, ...extra });
  const pack = {
    name: "Main", game: { id: "g", name: "G", platforms: { pc: 1 }, theme: { bg: "#000000" }, extra: 1 },
    icons: { "category/c": "/i.png" }, sources: ["s"],
    spoilers: { label: "Chapter", levels: [{ id: "c1" }, { id: "c2" }] },
    maps: [], categories: [{ id: "c" }], markers: [{ id: "m", key: "marker:c/m", category: "c" }],
    checklists: [
      { id: "a", markers: "c", located: ["open", "closed", "secret", "shut", "gone"], guided: ["secret", "open"], sections: [
        { id: "s1", items: [item("open"), item("closed", { spoiler: "c2" }), item("secret", { secret: true })] },
        { id: "s2", spoiler: "c2", items: [item("shut")] },
      ] },
      { id: "b", markers: "c", sections: [] },
    ],
  };
  const v = visiblePack(pack, { reveal: "c1", found: new Set(), hideLater: true });
  assert.deepEqual(v.checklists[0].located, ["open"]);
  assert.deepEqual(v.checklists[0].guided, ["open"]);
  assert.equal(v.categories[0].list, "a");
  assert.equal(v.markers[0].doneKey, "check:a/m");
  assert.deepEqual(v.game, { id: "g", name: "G", platforms: { pc: 1 }, theme: { bg: "#000000" } });
  assert.deepEqual([v.name, v.spoilerLabel, v.icons, v.sources], ["Main", "Chapter", pack.icons, ["s"]]);
}

// ---------- prefs.js ----------
{
  const cats = [{ id: "x" }, { id: "y", shown: true }, { id: "z" }, { id: "w", shown: false }];
  assert.deepEqual(mergeLayers(null, cats), ["x", "y", "z"]);
  assert.deepEqual(mergeLayers({ layers: ["x"], known: ["x", "y"] }, cats), ["x", "z"]);
}

// ---------- progress.js ----------
{
  const setup = (found = []) => {
    const pending = [];
    const api = (method, url, body) => new Promise((resolve, reject) => pending.push({ method, url, body, resolve, reject }));
    const store = createStore({ ref: "g/m", found: new Set(found), summary: null, reveal: "c1", sources: {} });
    const progress = createProgress({ api, store, modeUrl: () => "/api/m" });
    return { pending, store, progress };
  };
  {
    const { pending, store, progress } = setup();
    const done = progress.markDone("k", true);
    assert.ok(store.get().found.has("k"));
    assert.equal(pending[0].url, "/api/m/progress");
    pending[0].resolve({ done: 1, total: 2, reveal: "c2" });
    assert.equal(await done, true);
    assert.deepEqual(store.get().summary, { done: 1, total: 2 });
    assert.equal(store.get().reveal, "c2");
  }
  {
    const { pending, store, progress } = setup(["old"]);
    const failed = progress.markDone("k", true);
    progress.markDone("other", true);
    pending[0].reject(new Error("offline"));
    assert.equal(await failed, false);
    assert.deepEqual([...store.get().found].sort(), ["old", "other"]);
  }
  {
    const { pending, store, progress } = setup();
    const first = progress.markDone("a", true);
    const second = progress.markDone("b", true);
    pending[1].resolve({ done: 2, reveal: "c2" });
    await second;
    pending[0].resolve({ done: 1, reveal: "c1" });
    await first;
    assert.equal(store.get().summary.done, 2);
    assert.equal(store.get().reveal, "c2");
  }
  { // both answers of a tick and its undo fail: back to what the server has, not to the first guess
    const { pending, store, progress } = setup();
    const on = progress.markDone("k", true);
    const off = progress.markDone("k", false);
    pending[0].reject(new Error("offline"));
    await on;
    pending[1].reject(new Error("offline"));
    await off;
    assert.equal(store.get().found.has("k"), false);
  }
  { // a mark made while load() waits for another one is not undone by its answer
    const { pending, store, progress } = setup();
    const settle = () => new Promise((done) => { setTimeout(done, 5); });
    const a = progress.markDone("a", true);
    const loading = progress.load();
    const b = progress.markDone("b", true);
    pending[0].resolve({ done: 1, reveal: "c1" });
    await a; await settle();
    pending.find((call) => call.url.endsWith("/progress") && call !== pending[0] && call !== pending[1])?.resolve({ done: ["a"], summary: {}, reveal: "c1" });
    await settle();
    pending[1].resolve({ done: 2, reveal: "c1" });
    await b; await settle();
    for (const call of pending.slice(2)) call.resolve({ done: ["a", "b"], summary: {}, reveal: "c1" });
    await settle();
    for (const call of pending.slice(3)) call.resolve({ done: ["a", "b"], summary: {}, reveal: "c1" });
    await loading;
    assert.deepEqual([...store.get().found].sort(), ["a", "b"]);
  }
  for (const [have, has] of [[2, true], [1, false]]) {
    const { pending, store, progress } = setup(["n"]);
    const done = progress.markDone("k", true);
    pending[0].resolve({ needs: { n: { have, want: 2, ticked: false } }, reveal: "c1" });
    await done;
    assert.equal(store.get().found.has("n"), has);
  }
}

// ---------- deliveries, late loads and a failing subscriber ----------
{
  const guide = vm.createContext({});
  vm.runInContext(fs.readFileSync(new URL("../web/guide.js", import.meta.url), "utf8") + ";globalThis.f = guideSetDelivered;", guide);
  const srv = { done: new Set(), delivered: {}, puts: 0 };
  let gate = null; // holds the next GET's answer, taken when it was asked
  const api = async (method, url, body) => {
    if (method === "GET") {
      const answer = { done: [...srv.done], summary: {}, reveal: null, delivered: structuredClone(srv.delivered) };
      const held = gate;
      gate = null;
      await held;
      return answer;
    }
    srv.puts += 1;
    if (url.endsWith("progress")) {
      if (body.done) srv.done.add(body.item); else srv.done.delete(body.item);
      return { needs: {} };
    }
    if (srv.fail) { srv.fail = false; throw new Error("offline"); }
    for (const [item, marks] of Object.entries(body.deliver)) { // as the server merges them
      srv.delivered[item] = { ...srv.delivered[item], ...marks };
    }
    return { delivered: structuredClone(srv.delivered) };
  };
  const tab = async () => {
    const store = createStore({ ref: "r", found: new Set(), delivered: {}, sources: {}, notes: {} });
    const progress = createProgress({ api, store, modeUrl: () => "x", guideSetDelivered: guide.f });
    await progress.load();
    return { store, progress };
  };
  const a = await tab();
  const b = await tab();
  await a.progress.setDelivered("check:x/1", "pelt", 1, 1);
  await b.progress.setDelivered("check:x/2", "feather", 1, 1);
  assert.deepEqual(Object.keys(srv.delivered).sort(), ["check:x/1", "check:x/2"], "two tabs");
  await Promise.all([a.progress.setDelivered("check:x/3", "a", 1, 2), a.progress.setDelivered("check:x/3", "b", 1, 1)]);
  assert.deepEqual({ ...srv.delivered["check:x/3"] }, { a: 1, b: 1 }, "two writes in a row");
  srv.fail = true;
  const lost = a.progress.setDelivered("check:x/4", "c", 1, 1);
  const kept = a.progress.setDelivered("check:x/5", "d", 1, 1);
  assert.ok(a.store.get().delivered["check:x/4"], "shown at once");
  assert.deepEqual([await lost, await kept], [false, true]);
  assert.deepEqual([Boolean(a.store.get().delivered["check:x/4"]), Boolean(a.store.get().delivered["check:x/5"])], [false, true]);

  let free;
  gate = new Promise((resolve) => { free = resolve; });
  const late = a.progress.load();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await a.progress.markDone("z", true);
  await a.progress.setDelivered("check:x/6", "e", 1, 1);
  free();
  await late;
  assert.ok(a.store.get().found.has("z"), "a late load keeps the mark");
  assert.ok(a.store.get().delivered["check:x/6"], "and the delivery");

  // a subscriber that throws stops neither the others nor the write
  const logged = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  let next = 0;
  a.store.subscribe(["found"], () => { throw new Error("broken front"); });
  a.store.subscribe(["found"], () => { next += 1; });
  srv.puts = 0;
  await a.progress.markDone("m", true);
  console.error = logged;
  assert.deepEqual([next, srv.puts, srv.done.has("m"), errors.length > 0], [1, 1, true, true]);
}
