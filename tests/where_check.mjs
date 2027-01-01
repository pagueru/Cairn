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
const { WHERE_LIMIT, WHERE_COLOURS, addWhere, removeWhere, freeWhereColour, nearestWherePoint, whereSpots,
  wherePopupHabitat, whereDots, whereDotCount, whereGroups, whereHidden, whereInPolygon, whereInHiddenRegion,
  whereAreas, whereHeatPoints, whereHeatLookup, whereHeatReference, WHERE_HEAT_STOPS, WHERE_HEAT_MAX_ALPHA,
  wherePointTime, whereLatLng,
  whereInArea, whereRegionAt } =
  vm.runInContext(
    "({ WHERE_LIMIT, WHERE_COLOURS, addWhere, removeWhere, freeWhereColour, nearestWherePoint, whereSpots, wherePopupHabitat, whereDots, whereDotCount, whereGroups, whereHidden, whereInPolygon, whereInHiddenRegion, whereAreas, whereHeatPoints, whereHeatLookup, whereHeatReference, WHERE_HEAT_STOPS, WHERE_HEAT_MAX_ALPHA, wherePointTime, whereLatLng, whereInArea, whereRegionAt })",
    context,
  );

// Values from the vm realm differ in prototype; compare plain copies.
const plain = (value) => JSON.parse(JSON.stringify(value));

// An area is a circle or a region's polygons; no area lets every point through.
{
  const box = [[0, 0], [0, 10], [10, 10], [10, 0]];
  const far = [[20, 20], [20, 30], [30, 30], [30, 20]];
  const region = { polygons: [box, far] };
  const circle = { circle: { lat: 0, lng: 0, radius: 5 } };
  assert.equal(whereInArea([50, 50], null), true);
  assert.equal(whereInArea([25, 25], region), true);
  assert.equal(whereInArea([15, 15], region), false);
  assert.equal(whereInArea([3, 4], circle), true);
  assert.equal(whereInArea([4, 4], circle), false);
  const regions = [{ id: "a", polygons: [box] }, { id: "b", polygons: [far] }];
  assert.equal(whereRegionAt([25, 25], regions).id, "b");
  assert.equal(whereRegionAt([50, 50], regions), null);
  const rec = { points: [[1, 1], [40, 40]], areas: [[2, 2], [60, 60]], within: circle };
  assert.equal(whereDots(rec).length, 1);
  assert.equal(whereDotCount(rec), 1);
  assert.equal(whereAreas(rec).length, 1);
  const distance = (p, at) => Math.hypot(p[0] - at[0], p[1] - at[1]);
  assert.equal(nearestWherePoint([rec], [40, 40], distance, 1), null);
}

// Three at once; turning on a fourth drops the oldest.
assert.equal(WHERE_LIMIT, 20);
assert.ok(WHERE_COLOURS.length >= WHERE_LIMIT);
assert.equal(new Set(WHERE_COLOURS).size, WHERE_COLOURS.length);

const palette = ["#1", "#2", "#3", "#4"];
let step = addWhere([], { key: "a" }, palette, 3);
assert.deepEqual(plain(step.active.map((e) => [e.key, e.colour])), [["a", "#1"]]);
assert.deepEqual(plain(step.dropped), []);
step = addWhere(step.active, { key: "b" }, palette, 3);
step = addWhere(step.active, { key: "c" }, palette, 3);
assert.deepEqual(plain(step.active.map((e) => e.key)), ["a", "b", "c"]);
assert.deepEqual(plain(step.dropped), []);
// Every active entry has its own colour.
assert.equal(new Set(step.active.map((e) => e.colour)).size, 3);

const before = step.active;
step = addWhere(step.active, { key: "d" }, palette, 3);
assert.deepEqual(plain(step.active.map((e) => e.key)), ["b", "c", "d"]);
assert.deepEqual(plain(step.dropped.map((e) => e.key)), ["a"]);
// Existing entries keep their colour object; the new one takes the freed colour.
assert.equal(step.active[0], before[1]);
assert.equal(step.active[1], before[2]);
assert.equal(step.active[2].colour, before[0].colour);
// The input list is not changed.
assert.deepEqual(plain(before.map((e) => e.key)), ["a", "b", "c"]);

// Turning on an entry that is already on changes nothing.
const same = addWhere(step.active, { key: "b" }, palette, 3);
assert.deepEqual(plain(same.active.map((e) => e.key)), ["b", "c", "d"]);
assert.deepEqual(plain(same.dropped), []);
assert.equal(same.active[0], step.active[0]);

// A saved colour comes back when it is free; a repeated colour gets a free one.
const restored = addWhere([], { key: "x", colour: "#3" }, palette, 3);
assert.equal(restored.active[0].colour, "#3");
const clash = addWhere([{ key: "x", colour: "#2" }], { key: "y", colour: "#2" }, palette, 3);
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
assert.equal(hit.kind, "point");

// Every spot of an entry: its points then its habitat areas; missing lists count as empty.
assert.deepEqual(plain(whereSpots({ points: [[1, 2]], areas: [[3, 4], [5, 6]] })), [[1, 2], [3, 4], [5, 6]]);
assert.deepEqual(plain(whereSpots({ points: [[1, 2]], areas: [] })), [[1, 2]]);
assert.deepEqual(plain(whereSpots({ points: [], areas: [[3, 4]] })), [[3, 4]]);
assert.deepEqual(plain(whereSpots({})), []);
assert.deepEqual(plain(whereSpots({ points: null, areas: null })), []);

// Areas are hits too, marked by kind; a tie goes to the point.
const areaLayers = [{ key: "a", points: [[0, 0]], areas: [[20, 0]] }];
const areaHit = nearestWherePoint(areaLayers, [19, 0], distance, 10);
assert.equal(areaHit.kind, "area");
assert.equal(areaHit.layer.key, "a");
assert.deepEqual(plain(areaHit.point), [20, 0]);
const tied = [{ key: "a", points: [[2, 0]], areas: [[-2, 0]] }];
assert.equal(nearestWherePoint(tied, [0, 0], distance, 10).kind, "point");
// A nearer area still wins; a tie between areas keeps the first layer in order.
assert.equal(nearestWherePoint([{ key: "a", points: [[2, 0]], areas: [[1, 0]] }], [0, 0], distance, 10).kind, "area");
assert.equal(nearestWherePoint(
  [{ key: "a", areas: [[2, 0]] }, { key: "b", areas: [[-2, 0]] }], [0, 0], distance, 10).layer.key, "a");
// Reach per kind: 10 px for points, 14 px for areas.
const reach = { point: 10, area: 14 };
assert.equal(nearestWherePoint([{ key: "a", points: [[11, 0]], areas: [] }], [0, 0], distance, reach), null);
assert.equal(nearestWherePoint([{ key: "a", points: [], areas: [[13, 0]] }], [0, 0], distance, reach).kind, "area");
assert.equal(nearestWherePoint([{ key: "a", points: [], areas: [[15, 0]] }], [0, 0], distance, reach), null);
assert.equal(nearestWherePoint([{ key: "a", points: [[10, 0]], areas: [] }], [0, 0], distance, reach).kind, "point");
assert.equal(nearestWherePoint([{ key: "a", points: [], areas: [[14, 0]] }], [0, 0], distance, reach).kind, "area");
// A point out of its own reach does not hide an area in reach.
const mixed = nearestWherePoint([{ key: "a", points: [[11, 0]], areas: [[13, 0]] }], [0, 0], distance, reach);
assert.equal(mixed.kind, "area");
assert.equal(mixed.distance, 13);

// What the popup adds for a hit: nothing on a point; label and source on an area, when known.
assert.equal(wherePopupHabitat({ kind: "point", layer: { areasLabel: "Forest", areasSource: "Notes" } }), null);
assert.equal(wherePopupHabitat({ layer: { areasLabel: "Forest" } }), null);
assert.equal(wherePopupHabitat(null), null);
assert.deepEqual(plain(wherePopupHabitat({ kind: "area", layer: { areasLabel: "Forest", areasSource: "Local notes" } })),
  { label: "Forest", source: "Local notes" });
assert.deepEqual(plain(wherePopupHabitat({ kind: "area", layer: { areasLabel: null, areasSource: null } })),
  { label: null, source: null });
assert.deepEqual(plain(wherePopupHabitat({ kind: "area", layer: {} })), { label: null, source: null });
assert.deepEqual(plain(wherePopupHabitat({ kind: "area", layer: { areasLabel: "Forest" } })),
  { label: "Forest", source: null });

// Groups: one per id across the active entries, in first-appearance order, keeping each
// entry's own order; entries without groups add nothing.
const groupedEntries = [
  { key: "a", groups: [
    { id: "g-glow", name: "Glimmer herd", on: true, note: "Along the cliffs", points: [[1, 1]], colour: "ignored" },
    { id: "g-mist", name: "Mist pack", on: false, note: null, points: [[2, 2]] },
  ] },
  { key: "b", groups: [
    { id: "g-dusk", name: "Dusk roost", on: true, note: "At nightfall", points: [[3, 3]] },
    { id: "g-glow", name: "Glimmer herd", on: true, note: "Along the cliffs", points: [[4, 4]] },
  ] },
  { key: "c", points: [[9, 9]] },
];
assert.deepEqual(plain(whereGroups(groupedEntries)), [
  { id: "g-glow", name: "Glimmer herd", on: true, note: "Along the cliffs" },
  { id: "g-mist", name: "Mist pack", on: false, note: null },
  { id: "g-dusk", name: "Dusk roost", on: true, note: "At nightfall" },
]);
assert.deepEqual(plain(whereGroups([])), []);
assert.deepEqual(plain(whereGroups(null)), []);
assert.deepEqual(plain(whereGroups([{ key: "c", points: [[9, 9]] }])), []);

// Hidden ids: the reader's explicit choice wins over the group's own on; without a choice, on
// applies. A malformed choice is ignored.
assert.deepEqual([...whereHidden(groupedEntries, {})], ["g-mist"]);
assert.deepEqual([...whereHidden(groupedEntries, { "g-mist": true, "g-glow": false })], ["g-glow"]);
assert.deepEqual([...whereHidden(groupedEntries, { "g-mist": "no", "g-dusk": null, "g-glow": false })], ["g-glow", "g-mist"]);
assert.deepEqual([...whereHidden([], {})], []);

// Dots: when an entry has groups, its groups' points (skipping hidden ids) replace its own
// points, each tagged with its group; an entry without groups keeps its points with group null.
const glowGroup = groupedEntries[0].groups[0];
const mistGroup = groupedEntries[0].groups[1];
const allDots = whereDots(groupedEntries[0], new Set());
assert.deepEqual(plain(allDots.map((d) => [d.point, d.group.id])), [[[1, 1], "g-glow"], [[2, 2], "g-mist"]]);
assert.equal(allDots[0].group.name, "Glimmer herd");
assert.equal(allDots[0].group, glowGroup);
const shownDots = whereDots(groupedEntries[0], new Set(["g-mist"]));
assert.deepEqual(plain(shownDots.map((d) => [d.point, d.group.id])), [[[1, 1], "g-glow"]]);
assert.deepEqual(plain(whereDots(groupedEntries[0], new Set(["g-glow", "g-mist"]))), []);
const replaced = { points: [[0, 0]], groups: [{ id: "g-glow", name: "Glimmer herd", on: true, note: null, points: [[1, 1]] }] };
assert.deepEqual(plain(whereDots(replaced, new Set()).map((d) => d.point)), [[1, 1]]);
assert.equal(whereDotCount(replaced, new Set()), 1);
assert.equal(whereDotCount(replaced, new Set(["g-glow"])), 0);
assert.deepEqual(plain(whereDots({ points: [[7, 7]], groups: [], areas: [] }, new Set())), [{ point: [7, 7], group: null }]);
assert.equal(whereDotCount({ points: [[7, 7], [8, 8]], groups: [] }, new Set()), 2);
assert.deepEqual(plain(whereDots({ points: [[7, 7]], groups: [] })), [{ point: [7, 7], group: null }]);
assert.deepEqual(plain(whereDots({}, new Set())), []);
assert.deepEqual(plain(whereDots(null, new Set())), []);
assert.deepEqual(plain(whereDots({ groups: [{ id: "g", name: "G", points: null }] }, new Set())), []);

// Spots: the visible dots' points then the areas, independent of groups.
assert.deepEqual(plain(whereSpots(groupedEntries[0], new Set())), [[1, 1], [2, 2]]);
assert.deepEqual(plain(whereSpots({ ...groupedEntries[0], areas: [[9, 9]] }, new Set(["g-mist"]))), [[1, 1], [9, 9]]);
assert.deepEqual(plain(whereSpots({ ...groupedEntries[0], areas: [[9, 9]] }, new Set(["g-glow", "g-mist"]))), [[9, 9]]);
assert.deepEqual(plain(whereSpots(replaced, new Set())), [[1, 1]]);

// Hits skip hidden groups and carry the group (null for plain points and areas).
const groupedLayer = { key: "g", points: [], areas: [], groups: [
  { id: "g-glow", name: "Glimmer herd", on: true, note: null, points: [[0, 0]] },
  { id: "g-mist", name: "Mist pack", on: true, note: null, points: [[0, 2]] },
] };
const groupHit = nearestWherePoint([groupedLayer], [0, 1], distance, 10, new Set());
assert.equal(groupHit.group.id, "g-glow");
assert.equal(groupHit.group.name, "Glimmer herd");
assert.deepEqual(plain(groupHit.point), [0, 0]);
assert.equal(nearestWherePoint([groupedLayer], [0, 1], distance, 10, new Set(["g-glow"])).group.id, "g-mist");
assert.equal(nearestWherePoint([groupedLayer], [0, 0], distance, 10, new Set(["g-glow", "g-mist"])), null);
assert.equal(nearestWherePoint([{ ...groupedLayer, points: [[0, 0]] }], [0, 0], distance, 10, new Set()).group.id, "g-glow");
assert.equal(nearestWherePoint(layers, [9, 10], distance, 10).group, null);
assert.equal(areaHit.group, null);
