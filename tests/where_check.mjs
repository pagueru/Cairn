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
  wherePopupHabitat, whereDots, whereDotCount, whereGroups, whereHidden } =
  vm.runInContext(
    "({ WHERE_LIMIT, WHERE_COLOURS, addWhere, removeWhere, freeWhereColour, nearestWherePoint, whereSpots, wherePopupHabitat, whereDots, whereDotCount, whereGroups, whereHidden })",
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

// Popup regression: run the real el() and openWhereAt() from web/app.js against a tiny fake DOM,
// so a nested array passed to el() cannot turn into "[object HTMLDivElement]" text.
const appSource = fs.readFileSync(path.join(here, "..", "web", "app.js"), "utf8");
function functionSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} not found in web/app.js`);
  const body = source.indexOf(") {", start);
  assert.notEqual(body, -1, `body of ${name} not found`);
  let depth = 0;
  let quote = null;
  for (let i = body + 2; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\"" || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`could not find the end of ${name}`);
}

class FakeNode {
  constructor(tag) { this.tag = tag; this.className = ""; this.attrs = {}; this.children = []; }
  append(child) { this.children.push(child); }
  setAttribute(key, value) { this.attrs[key] = value; }
  addEventListener() {}
}

context.Node = FakeNode;
context.document = {
  createElement: (tag) => new FakeNode(tag),
  createTextNode: (text) => ({ text }),
};
vm.runInContext(
  `${functionSource(appSource, "el")}\n${functionSource(appSource, "openWhereAt")}\n${functionSource(appSource, "drawWhereLayer")}`,
  context,
  { filename: "web/app.js (el, openWhereAt and drawWhereLayer)" },
);

const popups = [];
context.map = {
  latLngToContainerPoint: (p) => ({ distanceTo: (at) => Math.hypot(p[0] - at[0], p[1] - at[1]) }),
  openPopup: (popup) => { popups.push(popup); },
  added: [],
};
context.L = {
  popup: () => {
    const popup = {};
    popup.setLatLng = (latlng) => { popup.latlng = latlng; return popup; };
    popup.setContent = (content) => { popup.content = content; return popup; };
    popup.on = () => popup;
    return popup;
  },
  circleMarker: (point, opts) => ({ point, opts }),
  layerGroup: (marks) => {
    const layer = { marks, addTo: (m) => { m.added.push(layer); return layer; } };
    return layer;
  },
};
context.t = (english, values) => english.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name) =>
  (values && Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : whole));
context.closeWherePopup = () => {};
context.turnOffWhere = () => {};
context.wherePopup = null;
context.wherePopupGroups = new Set();
context.whereGroupChoice = {};
context.state = {
  mapId: "m1",
  where: [
    { key: "point", name: "Point entry", colour: "#111", points: [[0, 5]], areas: [], areasLabel: null, areasSource: null, map: "m1" },
    { key: "area", name: "Area entry", colour: "#222", points: [], areas: [[13, 0]], areasLabel: "Forest", areasSource: "Local notes", map: "m1" },
    { key: "bare", name: "Bare area", colour: "#333", points: [], areas: [[-12, 0]], areasLabel: null, areasSource: null, map: "m1" },
  ],
};
vm.runInContext("openWhereAt({ containerPoint: [0, 0] })", context);

const nodeText = (node) => (typeof node.text === "string"
  ? node.text
  : (node.children || []).map(nodeText).join(""));
assert.equal(popups.length, 1);
const popupNode = popups[0].content;
assert.equal(popupNode.tag, "div");
assert.equal(popupNode.className, "popup where-popup");
assert.ok(popupNode.children.every((child) => child instanceof FakeNode),
  `popup children must be nodes, got: ${JSON.stringify(popupNode.children.map(nodeText))}`);
assert.ok(!nodeText(popupNode).includes("[object"), nodeText(popupNode));
assert.deepEqual(popupNode.children.map((child) => child.className),
  ["where-popup-row", "where-popup-row", "where-popup-habitat", "where-popup-row", "where-popup-habitat"]);
// The point entry gets today's row only: no habitat text.
assert.equal(nodeText(popupNode.children[0]), "Point entryTurn off");
// An area without label or source: the plain line, no Source line.
assert.equal(nodeText(popupNode.children[1]), "Bare areaTurn off");
assert.equal(popupNode.children[2].children.length, 1);
assert.equal(nodeText(popupNode.children[2]), "Habitat area");
// An area with label and source: both lines, in order.
assert.equal(nodeText(popupNode.children[3]), "Area entryTurn off");
assert.equal(popupNode.children[4].children.length, 2);
assert.deepEqual(popupNode.children[4].children.map(nodeText),
  ["Habitat area: Forest in general", "Source: Local notes"]);

// Grouped hits: under the entry name, the hit group's name as text; an area hit keeps the
// habitat text and has no group line, even when its entry has groups. A hidden group is skipped.
popups.length = 0;
context.wherePopup = null;
context.wherePopupGroups = new Set();
context.whereGroupChoice = {};
context.state = {
  mapId: "m1",
  where: [
    { key: "herd", name: "Herd entry", colour: "#444", points: [], areas: [], areasLabel: null, areasSource: null, map: "m1",
      groups: [
        { id: "g-glow", name: "Glimmer herd", on: true, note: "Along the cliffs", points: [[1, 0]] },
        { id: "g-mist", name: "Mist pack", on: true, note: null, points: [[1.5, 0]] },
      ] },
    { key: "ring", name: "Ring entry", colour: "#555", points: [], areas: [[2, 0]], areasLabel: "Reed bed", areasSource: null, map: "m1",
      groups: [{ id: "g-ring", name: "Ring group", on: true, note: null, points: [[9, 9]] }] },
  ],
};
vm.runInContext("openWhereAt({ containerPoint: [0, 0] })", context);
assert.equal(popups.length, 1);
const groupedPopup = popups[0].content;
assert.ok(!nodeText(groupedPopup).includes("[object"), nodeText(groupedPopup));
assert.deepEqual(groupedPopup.children.map((child) => child.className),
  ["where-popup-row", "where-popup-group meta", "where-popup-row", "where-popup-habitat"]);
assert.equal(nodeText(groupedPopup.children[0]), "Herd entryTurn off");
assert.equal(groupedPopup.children[1].children.length, 1);
assert.equal(nodeText(groupedPopup.children[1]), "Glimmer herd");
assert.equal(nodeText(groupedPopup.children[2]), "Ring entryTurn off");
assert.deepEqual(groupedPopup.children[3].children.map(nodeText), ["Habitat area: Reed bed in general"]);
assert.deepEqual([...context.wherePopupGroups], ["g-glow"]);

// With the first group hidden, the next visible group is hit; with both hidden, only the area.
context.wherePopup = null;
context.wherePopupGroups = new Set();
context.whereGroupChoice = { "g-glow": false };
popups.length = 0;
vm.runInContext("openWhereAt({ containerPoint: [0, 0] })", context);
assert.equal(nodeText(popups[0].content.children[1]), "Mist pack");
assert.deepEqual([...context.wherePopupGroups], ["g-mist"]);
context.wherePopup = null;
context.wherePopupGroups = new Set();
context.whereGroupChoice = { "g-glow": false, "g-mist": false };
popups.length = 0;
vm.runInContext("openWhereAt({ containerPoint: [0, 0] })", context);
assert.deepEqual(popups[0].content.children.map((child) => child.className), ["where-popup-row", "where-popup-habitat"]);
assert.deepEqual([...context.wherePopupGroups], []);

// Drawing: a dot is white as today when it has no group or its group has fill false, and filled
// with the entry colour when its group has fill true, whatever its position; an entry with all
// points hidden and no areas keeps no layer and gets it back when a group is shown.
context.map.added.length = 0;
context.state = {
  mapId: "m1",
  where: [
    { key: "mixed", name: "Mixed herd", colour: "#abc", map: "m1", points: [], areas: [[9, 9]],
      groups: [
        { id: "g-keep", name: "Keep group", on: true, note: null, fill: false, points: [[1, 1]] },
        { id: "g-solid", name: "Solid group", on: true, note: null, fill: true, points: [[2, 2]] },
      ] },
    { key: "only-filled", name: "Only filled", colour: "#def", map: "m1", points: [], areas: [],
      groups: [{ id: "g-solo", name: "Solo group", on: true, note: null, fill: true, points: [[3, 3]] }] },
    { key: "plain", name: "Plain entry", colour: "#987", map: "m1", points: [[5, 5]], areas: [] },
    { key: "all-hidden", name: "All hidden", colour: "#123", map: "m1", points: [], areas: [],
      groups: [{ id: "g-off", name: "Off group", on: true, note: null, fill: true, points: [[4, 4]] }] },
  ],
};
const dotFills = (layer) => layer.marks.filter((m) => m.opts.radius === 4).map((m) => m.opts.fillColor);
const mixedEntry = context.state.where[0];
context.drawWhereLayer(mixedEntry, new Set());
assert.deepEqual(plain(dotFills(mixedEntry.layer)), ["#fff", "#abc"]);
assert.equal(mixedEntry.layer.marks.filter((m) => m.opts.radius === 11).length, 1);
// The only group has fill true: filled with the colour even though it is the first group.
const onlyFilled = context.state.where[1];
context.drawWhereLayer(onlyFilled, new Set());
assert.deepEqual(plain(dotFills(onlyFilled.layer)), ["#def"]);
// An entry without groups keeps white dots.
const plainEntry = context.state.where[2];
context.drawWhereLayer(plainEntry, new Set());
assert.deepEqual(plain(dotFills(plainEntry.layer)), ["#fff"]);
// Everything hidden and no areas: no layer is drawn; showing a group draws it.
const allHidden = context.state.where[3];
const addedBefore = context.map.added.length;
context.drawWhereLayer(allHidden, new Set(["g-off"]));
assert.equal(allHidden.layer, undefined);
assert.equal(context.map.added.length, addedBefore);
context.drawWhereLayer(allHidden, new Set());
assert.ok(allHidden.layer);
assert.deepEqual(plain(dotFills(allHidden.layer)), ["#123"]);
assert.equal(context.map.added.length, addedBefore + 1);

console.log("where checks passed");
