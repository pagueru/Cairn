// Checks web/guide.js without a browser: node tests/guide_check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const file = path.join(here, "..", "web", "guide.js");
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: "web/guide.js" });
const { guideDeliveredCount, guideSetDelivered, guideGroupNeeds, guideLabel } =
  vm.runInContext("({ guideDeliveredCount, guideSetDelivered, guideGroupNeeds, guideLabel })", context);

const plain = (value) => JSON.parse(JSON.stringify(value));

// Delivered counts are whole numbers clamped to the ingredient's quantity.
const delivered = { "check:equipment/satchel-a": { pelt: 2 } };
assert.equal(guideDeliveredCount(delivered, "check:equipment/satchel-a", "pelt", 3), 2);
assert.equal(guideDeliveredCount(delivered, "check:equipment/satchel-a", "pelt", 1), 1); // clamped down
assert.equal(guideDeliveredCount(delivered, "check:equipment/satchel-a", "fur", 1), 0);
assert.equal(guideDeliveredCount(delivered, "check:equipment/satchel-b", "pelt", 3), 0);
assert.equal(guideDeliveredCount(null, "check:equipment/satchel-a", "pelt", 3), 0);
assert.equal(guideDeliveredCount({ "check:equipment/satchel-a": { pelt: -1 } }, "check:equipment/satchel-a", "pelt", 3), 0);
assert.equal(guideDeliveredCount({ "check:equipment/satchel-a": { pelt: "2" } }, "check:equipment/satchel-a", "pelt", 3), 0);

// Setting a count clamps it, drops zeroes and leaves the input alone.
const source = { "check:equipment/satchel-a": { pelt: 1 }, "check:equipment/satchel-b": { fur: 1 } };
const set = guideSetDelivered(source, "check:equipment/satchel-a", "pelt", 5, 3);
assert.deepEqual(plain(set), {
  "check:equipment/satchel-a": { pelt: 3 },
  "check:equipment/satchel-b": { fur: 1 },
});
assert.deepEqual(plain(source), { "check:equipment/satchel-a": { pelt: 1 }, "check:equipment/satchel-b": { fur: 1 } });
assert.deepEqual(plain(guideSetDelivered(set, "check:equipment/satchel-a", "pelt", 0, 3)),
  { "check:equipment/satchel-b": { fur: 1 } });
assert.deepEqual(plain(guideSetDelivered(set, "check:equipment/satchel-a", "pelt", -2, 3)),
  { "check:equipment/satchel-b": { fur: 1 } });
assert.deepEqual(plain(guideSetDelivered({}, "check:equipment/satchel-a", "hide", 1, 1)),
  { "check:equipment/satchel-a": { hide: 1 } });

// A label includes the quality when there is one.
assert.equal(guideLabel({ name: "Pele de cervo", quality: "perfeita" }), "Pele de cervo (perfeita)");
assert.equal(guideLabel({ name: "Pele de coelho", quality: "" }), "Pele de coelho");
assert.equal(guideLabel({ name: "Pele de coelho" }), "Pele de coelho");

// A group of three guides: shared ingredient names and qualities sum, delivered counts
// subtract and done items drop out of both the group sum and the Next choice.
const group = {
  id: "satchels",
  title: "Bolsas",
  note: "As sete bolsas",
  items: [
    { id: "a", key: "check:equipment/a", name: "Bolsa A", entry: { ingredients: [
      { id: "deer", name: "Pele de cervo", qty: 2, quality: "perfeita" },
      { id: "rabbit", name: "Pele de coelho", qty: 1, quality: "boa" },
    ] } },
    { id: "b", key: "check:equipment/b", name: "Bolsa B", entry: { ingredients: [
      { id: "deer", name: "Pele de cervo", qty: 1, quality: "perfeita" },
      { id: "feather", name: "Pena", qty: 3 },
    ] } },
    { id: "c", key: "check:equipment/c", name: "Bolsa C", entry: { ingredients: [
      { id: "rabbit", name: "Pele de coelho", qty: 2, quality: "boa" },
      { id: "rabbit-poor", name: "Pele de coelho", qty: 1, quality: "ruim" },
    ] } },
  ],
};

let needs = guideGroupNeeds(group, {}, new Set());
// Same name and quality sum: deer 2+1, rabbit 1+2; a different quality stays apart.
assert.deepEqual(plain(needs.materials), [
  { name: "Pele de cervo", quality: "perfeita", missing: 3 },
  { name: "Pele de coelho", quality: "boa", missing: 3 },
  { name: "Pena", quality: "", missing: 3 },
  { name: "Pele de coelho", quality: "ruim", missing: 1 },
]);
assert.deepEqual(plain(needs.items.map((i) => [i.id, i.done, i.missing])), [["a", false, 2], ["b", false, 2], ["c", false, 2]]);
// Every item is missing two ingredients: the tie keeps the file's order.
assert.deepEqual(plain(needs.next), { id: "a", key: "check:equipment/a", name: "Bolsa A" });
assert.deepEqual(plain(needs.items[0].left), [
  { id: "deer", name: "Pele de cervo", quality: "perfeita", qty: 2, delivered: 0, missing: 2 },
  { id: "rabbit", name: "Pele de coelho", quality: "boa", qty: 1, delivered: 0, missing: 1 },
]);

// Delivering all of one ingredient and part of another leaves only the missing ingredient.
needs = guideGroupNeeds(group, { "check:equipment/a": { deer: 2, rabbit: 1 } }, new Set());
assert.deepEqual(plain(needs.items.map((i) => [i.id, i.missing])), [["a", 0], ["b", 2], ["c", 2]]);
assert.deepEqual(plain(needs.materials), [
  { name: "Pele de cervo", quality: "perfeita", missing: 1 },
  { name: "Pena", quality: "", missing: 3 },
  { name: "Pele de coelho", quality: "boa", missing: 2 },
  { name: "Pele de coelho", quality: "ruim", missing: 1 },
]);
assert.deepEqual(plain(needs.items[0].left), []);
// The item with nothing left is next.
assert.equal(needs.next.id, "a");

// Delivered counts above the quantity are clamped, never negative.
needs = guideGroupNeeds(group, { "check:equipment/b": { deer: 99, feather: 1 } }, new Set());
assert.deepEqual(plain(needs.items[1].left), [
  { id: "feather", name: "Pena", quality: "", qty: 3, delivered: 1, missing: 2 },
]);
assert.equal(needs.items[1].missing, 1);

// A done item contributes nothing to the sum and is never Next.
needs = guideGroupNeeds(group, {}, new Set(["check:equipment/a"]));
assert.deepEqual(plain(needs.materials), [
  { name: "Pele de cervo", quality: "perfeita", missing: 1 },
  { name: "Pena", quality: "", missing: 3 },
  { name: "Pele de coelho", quality: "boa", missing: 2 },
  { name: "Pele de coelho", quality: "ruim", missing: 1 },
]);
assert.deepEqual(plain(needs.items.map((i) => [i.id, i.done, i.missing])), [["a", true, 0], ["b", false, 2], ["c", false, 2]]);
assert.equal(needs.next.id, "b");

// With fewer missing ingredients an item wins; a tie goes to the earlier item in the file.
needs = guideGroupNeeds(group, { "check:equipment/c": { rabbit: 1, "rabbit-poor": 1 } }, new Set());
assert.deepEqual(plain(needs.items.map((i) => [i.id, i.missing])), [["a", 2], ["b", 2], ["c", 1]]);
assert.equal(needs.next.id, "c");
needs = guideGroupNeeds(group, { "check:equipment/c": { rabbit: 2, "rabbit-poor": 1 } }, new Set());
assert.deepEqual(plain(needs.items.map((i) => [i.id, i.missing])), [["a", 2], ["b", 2], ["c", 0]]);
assert.equal(needs.next.id, "c");

// Nothing is next when every item is done; a member without a guide entry is listed but not chosen.
needs = guideGroupNeeds(group, {}, new Set(group.items.map((i) => i.key)));
assert.equal(needs.next, null);
assert.deepEqual(plain(needs.materials), []);
const withMissingEntry = {
  id: "x",
  items: [
    { id: "a", key: "check:equipment/a", name: "A", entry: null },
    { id: "b", key: "check:equipment/b", name: "B", entry: { ingredients: [{ id: "f", name: "F", qty: 1 }] } },
  ],
};
needs = guideGroupNeeds(withMissingEntry, {}, new Set());
assert.deepEqual(plain(needs.items.map((i) => [i.id, i.missing])), [["a", null], ["b", 1]]);
assert.equal(needs.next.id, "b");
assert.equal(guideGroupNeeds({ id: "empty", items: [] }, {}, new Set()).next, null);
assert.equal(guideGroupNeeds(null, {}, new Set()).next, null);

console.log("guide checks passed");
