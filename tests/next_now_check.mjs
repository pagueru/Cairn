// Checks web/next/js/views/now-data.js without a browser: node tests/next_now_check.mjs
import assert from "node:assert/strict";
import { almostDone, changedLately, readyToMake, towardsCompletion } from "../web/next/js/views/now-data.js";

// Days are the browser's: 02:00 UTC is still the evening before in São Paulo.
process.env.TZ = "America/Sao_Paulo";
const at = (item, when) => ({ item, at: when, source: "user" });
const history = { total: 3, entries: [
  at("c", "2026-12-31T12:00:00Z"), at("b", "2026-12-31T02:00:00Z"), at("a", "2026-12-30T15:00:00Z"),
] };
assert.deepEqual(changedLately(history).entries.map((e) => e.item), ["c"]);
assert.deepEqual(changedLately({ total: 2, entries: history.entries.slice(1) }).entries.map((e) => e.item), ["b", "a"]);
assert.deepEqual(changedLately(null), { at: null, entries: [] });

const thing = (key, ingredients, extra = {}) => ({ key, done: false, owned: false, guide: { ingredients }, miss: 0, ...extra });
const things = [
  thing("ready", [1]), thing("one", [1, 2], { miss: 1 }), thing("only", [1], { miss: 1 }),
  thing("two", [1, 2], { miss: 2 }), thing("done", [1], { done: true }), thing("owned", [1], { owned: true }),
  { key: "plain", done: false, owned: false, guide: null },
];
const made = readyToMake({ all: () => things, missing: (key) => Array(things.find((x) => x.key === key).miss).fill({}) });
assert.deepEqual(made.ready.map((r) => r.entity.key), ["ready"]);
assert.deepEqual(made.oneShort.map((r) => r.entity.key), ["one"]);

const items = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ key: `check:x/${i}`, name: `x${i}`, done: false, ...extra }));
const list = (id, its, extra = {}) => ({ id, name: id, counted: true, sections: [{ id: "s", hidden: false, items: its }], ...extra });
const ids = Array.from({ length: 8 }, (_, i) => `l${i}`);
const goals = list("goals", [
  { key: "check:goals/low", name: "Low", done: false, needs: {} },
  { key: "check:goals/high", name: "High", done: false, needs: {} },
  { key: "check:goals/got", name: "Got", done: true, needs: {} },
  { key: "check:goals/free", name: "Free", done: false },
]);
goals.sections.push({ id: "later", hidden: true, count: 2 });
const view = {
  checklists: [...ids.map((id) => list(id, items(1))), list("full", items(1)), list("extra", items(1), { counted: false }), goals],
  categories: [{ id: "bones", name: "Bones", list: null }, { id: "owned", name: "Owned", list: "l0" }, { id: "towns", name: "Towns", tracked: false, list: null }],
};
const count = (done, total) => ({ done, total });
const summary = {
  checklists: { ...Object.fromEntries(ids.map((id, i) => [id, count(i, 10)])), full: count(3, 3), extra: count(9, 10), goals: count(5, 6) },
  categories: { bones: count(19, 20), owned: count(9, 10) },
};
assert.deepEqual(almostDone(view, summary).map((c) => c.id), ["bones", "l7", "l6", "l5", "l4", "l3", "l2"]);

const needs = { "check:goals/low": { have: 1, want: 10 }, "check:goals/high": { have: 8, want: 10 }, "check:goals/got": { have: 2, want: 2 } };
const full = towardsCompletion(view, needs);
assert.deepEqual(full.items.map((i) => i.name), ["High", "Low", "Free"]);
assert.deepEqual([full.done, full.total], [1, 6]);
assert.equal(towardsCompletion({ checklists: view.checklists.slice(0, 2) }, {}), null);

// One entry with needs is enough: the whole list is the road to 100%.
const mixed = list("mixed", [{ key: "check:mixed/a", name: "A", done: false, needs: {} }, ...items(2, { done: true }), ...items(1)]);
const road = towardsCompletion({ checklists: [mixed] }, { "check:mixed/a": { have: 0, want: 2 } });
assert.deepEqual([road.done, road.total, road.items.length], [2, 4, 2]);
assert.deepEqual(almostDone({ checklists: [mixed], categories: [] }, { checklists: { mixed: count(2, 4) } }), []);

// Things made once come first; a single material held in part is one short.
const recipe = (key, miss = []) => ({ key, done: false, owned: false, guide: { ingredients: [1] }, miss });
const all = [recipe("check:ammo/a"), recipe("check:gear/hat"), recipe("check:kit/bag"),
  recipe("check:ammo/part", [{ have: 9, missing: 1 }]), recipe("check:ammo/none", [{ have: 0, missing: 10 }])];
const sorted = readyToMake(
  { all: () => all, missing: (key) => all.find((x) => x.key === key).miss },
  { view: { checklists: [list("gear", [], { counted: false }), list("ammo", []), list("kit", [])] },
    guides: { groups: [{ items: ["kit/bag"], deposit: "store" }, { items: ["ammo/a"] }] } },
);
assert.deepEqual(sorted.ready.map((r) => r.entity.key), ["check:gear/hat", "check:kit/bag", "check:ammo/a"]);
assert.deepEqual(sorted.oneShort.map((r) => r.entity.key), ["check:ammo/part"]);
