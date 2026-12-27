// Checks web/where.js without a browser: node tests/where_check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const file = path.join(here, "..", "web", "where.js");
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: "web/where.js" });
const { WHERE_LIMIT, WHERE_COLOURS, addWhere, removeWhere, freeWhereColour, nearestWherePoint } = vm.runInContext(
  "({ WHERE_LIMIT, WHERE_COLOURS, addWhere, removeWhere, freeWhereColour, nearestWherePoint })",
  context,
);

// Values from the vm realm differ in prototype; compare plain copies.
const plain = (value) => JSON.parse(JSON.stringify(value));

// Three at once; turning on a fourth drops the oldest.
assert.equal(WHERE_LIMIT, 3);
assert.ok(WHERE_COLOURS.length >= WHERE_LIMIT);
assert.equal(new Set(WHERE_COLOURS).size, WHERE_COLOURS.length);

const palette = ["#1", "#2", "#3", "#4"];
let step = addWhere([], { key: "a" }, palette);
assert.deepEqual(plain(step.active.map((e) => [e.key, e.colour])), [["a", "#1"]]);
assert.deepEqual(plain(step.dropped), []);
step = addWhere(step.active, { key: "b" }, palette);
step = addWhere(step.active, { key: "c" }, palette);
assert.deepEqual(plain(step.active.map((e) => e.key)), ["a", "b", "c"]);
assert.deepEqual(plain(step.dropped), []);
// Every active entry has its own colour.
assert.equal(new Set(step.active.map((e) => e.colour)).size, 3);

const before = step.active;
step = addWhere(step.active, { key: "d" }, palette);
assert.deepEqual(plain(step.active.map((e) => e.key)), ["b", "c", "d"]);
assert.deepEqual(plain(step.dropped.map((e) => e.key)), ["a"]);
// Existing entries keep their colour object; the new one takes the freed colour.
assert.equal(step.active[0], before[1]);
assert.equal(step.active[1], before[2]);
assert.equal(step.active[2].colour, before[0].colour);
// The input list is not changed.
assert.deepEqual(plain(before.map((e) => e.key)), ["a", "b", "c"]);

// Turning on an entry that is already on changes nothing.
const same = addWhere(step.active, { key: "b" }, palette);
assert.deepEqual(plain(same.active.map((e) => e.key)), ["b", "c", "d"]);
assert.deepEqual(plain(same.dropped), []);
assert.equal(same.active[0], step.active[0]);

// A saved colour comes back when it is free; a repeated colour gets a free one.
const restored = addWhere([], { key: "x", colour: "#3" }, palette);
assert.equal(restored.active[0].colour, "#3");
const clash = addWhere([{ key: "x", colour: "#2" }], { key: "y", colour: "#2" }, palette);
assert.deepEqual(plain(clash.active.map((e) => e.colour)), ["#2", "#1"]);

// The first palette colour nobody uses.
assert.equal(freeWhereColour([], palette), "#1");
assert.equal(freeWhereColour([{ colour: "#1" }, { colour: "#3" }], palette), "#2");
assert.equal(freeWhereColour([{ colour: "#1" }, { colour: "#2" }], palette), "#3");

// Turning off removes only that entry.
const left = removeWhere(step.active, "c");
assert.deepEqual(plain(left.map((e) => e.key)), ["b", "d"]);
assert.equal(left[0], step.active[0]);

// Nearest drawn point within the reach; null when none is close enough.
const distance = (point, at) => Math.hypot(point[0] - at[0], point[1] - at[1]);
const layers = [
  { key: "a", points: [[0, 0], [10, 10]] },
  { key: "b", points: [[5, 5]] },
];
const hit = nearestWherePoint(layers, [9, 10], distance, 10);
assert.equal(hit.layer.key, "a");
assert.deepEqual(plain(hit.point), [10, 10]);
assert.equal(hit.distance, 1);
assert.equal(nearestWherePoint(layers, [5, 5], distance, 10).layer.key, "b");
assert.equal(nearestWherePoint(layers, [30, 30], distance, 10), null);
// The reach is inclusive.
assert.equal(nearestWherePoint(layers, [15, 10], distance, 5).distance, 5);
// A tie keeps the first layer in order.
assert.equal(nearestWherePoint([{ key: "a", points: [[0, 0]] }, { key: "b", points: [[0, 0]] }], [0, 0], distance, 1).layer.key, "a");
assert.equal(nearestWherePoint([], [0, 0], distance, 10), null);
assert.equal(nearestWherePoint([{ key: "a", points: [] }], [0, 0], distance, 10), null);

console.log("where checks passed");
