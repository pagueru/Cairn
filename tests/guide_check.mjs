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

// ---- what the save holds ----
const { guideWithSave, guideHeld, inventoryFilter } =
  vm.runInContext("({ guideWithSave, guideHeld, inventoryFilter })", context);
const hide = { id: "hide", name: "Hide", qty: 1, save: "aa" };
const member = (id, ingredients) => ({ id, key: `check:e/${id}`, name: id, entry: { ingredients } });
const bags = { deposit: "store", items: [
  member("first", [hide]), member("second", [{ ...hide, qty: 2 }]), member("third", [hide]),
] };
const holdings = { aa: { store: 3, bag: 5, other: 9 } };
// Deposited units go to unfinished items in file order, never past the quantity; other places don't count.
assert.deepEqual(plain(guideWithSave(bags, {}, new Set(), holdings)),
  { "check:e/first": { hide: 1 }, "check:e/second": { hide: 2 } });
// What finished items used is taken off first, so the error is to say something is missing.
assert.deepEqual(plain(guideWithSave(bags, {}, new Set(["check:e/first"]), holdings)), { "check:e/second": { hide: 2 } });
// The larger of the manual mark and the save, capped; manual marks elsewhere stay.
const manual = { "check:e/third": { hide: 1 }, "check:e/second": { hide: 1 }, "check:x/y": { z: 1 } };
assert.deepEqual(plain(guideWithSave(bags, manual, new Set(), { aa: { store: 2 } })), {
  "check:e/first": { hide: 1 }, "check:e/second": { hide: 1 }, "check:e/third": { hide: 1 }, "check:x/y": { z: 1 },
});
assert.deepEqual(plain(manual), { "check:e/third": { hide: 1 }, "check:e/second": { hide: 1 }, "check:x/y": { z: 1 } });
// Without a deposit place nothing counts by itself.
assert.deepEqual(plain(guideWithSave({ ...bags, deposit: null }, {}, new Set(), holdings)), {});
assert.deepEqual(plain(guideWithSave(null, {}, new Set(), holdings)), {});

// Where an item is, in the places' order.
assert.deepEqual(plain(guideHeld({ aa: { bag: 1, store: 2 } }, { store: "Stored", bag: "Bag" }, "aa")),
  [{ place: "store", qty: 2 }, { place: "bag", qty: 1 }]);
assert.deepEqual(plain(guideHeld({}, {}, "aa")), []);

// Search ignores case and accents; groups with no match drop out.
const bag = [{ id: "a", rows: [{ name: "Orégano", qty: 1 }, { name: "Pão", qty: 2 }] }, { id: "b", rows: [{ name: "Ferro", qty: 1 }] }];
assert.deepEqual(plain(inventoryFilter(bag, "oREga", (v) => v).map((g) => [g.id, g.rows.map((r) => r.name)])), [["a", ["Orégano"]]]);
assert.equal(inventoryFilter(bag, "  ", (v) => v).length, 2);

console.log("guide checks passed");

// Pelts still missing: ingredients not delivered, of items not done, in groups with a deposit.
{
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(new URL("../web/guide.js", import.meta.url), "utf8"), ctx);
  const where = (item) => ({ checklist: "beasts", item });
  const groups = [
    { deposit: "post", items: [
      { key: "k/bag", name: "Bag", entry: { ingredients: [{ id: "a", name: "Deer hide", qty: 1, save: "0a", where: where("deer") }, { id: "b", name: "Fox pelt", qty: 1, where: where("fox") }] } },
      { key: "k/done", name: "Done", entry: { ingredients: [{ id: "c", name: "Boar", qty: 1, where: where("boar") }] } },
      { key: "k/belt", name: "Belt", entry: { ingredients: [{ id: "d", name: "Elk", qty: 2, where: where("fox") }] } },
    ] },
    { items: [{ key: "k/hat", name: "Hat", entry: { ingredients: [{ id: "e", name: "Crow", qty: 1, where: where("crow") }] } }] },
  ];
  const pelts = vm.runInContext("guidePeltNeeds", ctx)(groups, {}, new Set(["k/done"]), { "0a": { post: 1 } });
  assert.deepEqual(JSON.parse(JSON.stringify(pelts)), { "beasts/fox": [{ key: "k/bag", name: "Bag" }, { key: "k/belt", name: "Belt" }] });
}
