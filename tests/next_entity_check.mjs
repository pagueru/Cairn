// Checks web/next/js/entity.js without a browser: node tests/next_entity_check.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createEntities } from "../web/next/js/entity.js";
import { visiblePack } from "../web/next/js/visible.js";

const item = (list, id, extra = {}) => ({ id, key: `check:${list}/${id}`, name: id, spoiler: null, notes: "", links: [], secret: false, ...extra });
const list = (id, items, extra = {}) => ({ id, name: `${id} list`, markers: null, located: [], sections: [{ id: "s", name: "S", spoiler: null, items }], ...extra });
const marker = (category, id, extra = {}) => ({ id, category, key: `marker:${category}/${id}`, map: "main", name: id, spoiler: null, item: null, notes: "", ...extra });
const PACK = {
  spoilers: { levels: [{ id: "c1", name: "1" }, { id: "c2", name: "2" }] },
  maps: [{ id: "main" }],
  categories: [{ id: "bones", name: "Bones" }, { id: "camps", name: "Camps" }],
  markers: [
    ...Array.from({ length: 30 }, (_, i) => marker("bones", `p${i}`, { item: "skull" })),
    marker("camps", "fire", { links: ["https://a.example"] }),
    marker("bones", "lost", { item: "ghost" }),
  ],
  checklists: [
    list("bones", [item("bones", "skull", { notes: "pack text", en: { name: "Skull EN" } }), item("bones", "ghost", { spoiler: "c2" })], { markers: "bones", located: ["skull"] }),
    list("jobs", [item("jobs", "a", { name: "Gambler", save: "m:a" }), item("jobs", "b", { name: "Gambler", save: "m:b" })]),
    list("gear", [
      item("gear", "saddle", { name: "Saddle" }), item("gear", "hat", { name: "Hat", save: "inv:hat" }), item("gear", "twin", { name: "Twin", save: "inv:twin" }),
      item("gear", "bag", { name: "Bag" }), item("gear", "coat", { name: "Coat" }), item("gear", "vest", { name: "Vest" }),
      item("gear", "done", { name: "Done thing" }), item("gear", "late", { name: "Late", spoiler: "c2" }),
      item("gear", "hush", { name: "Hush", secret: true }), item("gear", "strap", { name: "Strap", save: "inv:strap" }),
      item("gear", "moonshine", { name: "Moonshine" }),
    ]),
    list("animals", [item("animals", "deer", { name: "Deer" })]),
  ],
};
// An entry that implies one pin is the creature pinned there; both keep their own mark.
{
  const pin = (implies, extra = {}) => createEntities({
    view: visiblePack({ ...PACK, markers: [marker("camps", "bear", extra)], checklists: [list("animals", implies.map((i, n) => item("animals", `a${n}`, { implies: i })))] },
      { reveal: "c1", found: new Set(), hideLater: true }),
  });
  const one = pin([["marker:camps/bear"]]);
  assert.equal(one.get("check:animals/a0").point, "marker:camps/bear");
  assert.equal(one.get("marker:camps/bear").entry, one.get("check:animals/a0"));
  assert.equal(pin([["marker:camps/bear"], ["marker:camps/bear"]]).get("marker:camps/bear").entry, undefined);
  assert.equal(pin([["marker:camps/bear", "check:animals/x"]]).get("marker:camps/bear").entry, undefined);
  assert.equal(pin([["marker:camps/bear"]], { spoiler: "c2" }).get("check:animals/a0").point, undefined);
}

const ing = (id, qty, extra = {}) => ({ id, name: id, qty, ...extra });
const deer = { checklist: "animals", item: "deer" };
const GUIDES = {
  items: {
    "gear/saddle": { owned: "0000000a", ingredients: [ing("x", 1)] },
    "gear/hat": { ingredients: [ing("x", 1)] },
    "gear/bag": { ingredients: [ing("pelt", 3, { save: "000000aa", where: deer }), ing("fur", 1, { where: deer })] },
    "gear/coat": { ingredients: [ing("pelt", 2, { save: "000000aa" })] },
    "gear/done": { ingredients: [ing("pelt", 1, { save: "000000aa", where: deer })] },
    "gear/late": { ingredients: [ing("pelt", 1, { save: "000000aa", where: deer })] },
    "gear/hush": { owned: "0000000c", ingredients: [ing("pelt", 1, { save: "000000aa", where: deer })] },
  },
  groups: [{ id: "satchels", checklist: "gear", title: "Satchels", deposit: "trapper", items: ["gear/bag"] }],
};
const row = (id, name, extra = {}) => ({ id, name, qty: 1, ...extra });
const INVENTORY = {
  groups: [
    { id: "g", name: { en: "Things" }, rows: [
      row("0000000a", "Old saddle"), row("0000000b", { en: "Hat" }, { icon: "hat.png" }), row("0000000c", "Twin"), row("0000000d", "Twin"),
      row("000000aa", "Pelt", { qty: 2, uses: [
        { name: "Bag again", qty: 3, entry: "gear/bag", set: { en: "Winter" } }, { name: "Late use", qty: 1, entry: "gear/late" },
        { name: "Loose use", qty: 4, by: { en: "Cook" } },
      ] }),
      row("0000000e", "Gambler"), row("00000010", "Moonshine"), row("0000000f", "Strap", { uses: [{ name: "x", qty: 1, entry: "gear/coat" }] }),
    ] },
    { id: "h", name: "Horse", rows: [row("000000aa", "Pelt", { qty: 5 })] },
  ],
  holdings: { "0000000a": { bag: 1 }, "000000aa": { bag: 2, trapper: 5 } },
  places: {},
};
const build = (extra = {}, reveal = "c1") => createEntities({
  view: { ...visiblePack(PACK, { reveal, found: new Set(["check:gear/done"]), hideLater: false }), icons: { "gear/saddle": "s.png" } },
  guides: GUIDES, inventory: INVENTORY, notes: { "check:bones/skull": "mine", "check:gear/hush": "secret note" },
  sources: { "check:bones/skull": "save" }, needs: { "check:jobs/a": { have: 3, want: 5, ticked: false } }, ...extra,
});
const e = build();

// one thing, one sheet
assert.equal(e.get("check:jobs/a").name, "Gambler");
assert.notEqual(e.get("check:jobs/a"), e.get("check:jobs/b"));
const skull = e.get("check:bones/skull");
assert.equal(skull.markers.length, 30);
assert.equal(e.get("marker:bones/p7"), skull);
assert.deepEqual([skull.kind, skull.group, skull.english, skull.notes, skull.note, skull.source, skull.located],
  ["entry", "bones list", "Skull EN", "pack text", "mine", "save", true]);
assert.deepEqual(e.get("check:jobs/a").need, { have: 3, want: 5, met: false });
const camp = e.get("marker:camps/fire");
assert.deepEqual([camp.kind, camp.group, camp.markers, camp.links], ["marker", "Camps", ["marker:camps/fire"], ["https://a.example"]]);

// bag rows join by owned, or by a name unique on both sides
const saddle = e.get("check:gear/saddle");
assert.equal(e.get("item:0000000a"), saddle);
assert.deepEqual([saddle.owned, saddle.icon, saddle.item.name], [true, "s.png", "Old saddle"]);
const hat = e.get("check:gear/hat");
assert.deepEqual([hat.owned, hat.icon, hat.item.id], [true, "hat.png", "0000000b"]);
assert.equal(e.get("check:gear/twin").item, null);
assert.equal(e.get("item:0000000c").kind, "item");
assert.equal(e.get("item:0000000e").kind, "item"); // two entries share the name
assert.equal(e.get("check:gear/strap").item, null); // used by its own list: a material, not the entry
assert.equal(e.get("item:000000aa").item.qty, 7);
assert.equal(e.get("item:000000aa").group, "Things");

// held and missing
assert.equal(e.held("000000aa", "check:gear/bag"), 5);
assert.equal(e.held("000000aa", "gear/coat"), 2);
assert.deepEqual(e.missing("check:gear/bag").map((m) => [m.id, m.have, m.missing]), [["fur", 0, 1]]);
assert.deepEqual(e.missing("check:gear/coat"), []);
assert.deepEqual(build({ inventory: { ...INVENTORY, holdings: { "000000aa": { bag: 1 } } } }).missing("gear/coat").map((m) => m.missing), [1]);
assert.deepEqual(e.missing("check:gear/done"), []);
assert.deepEqual(e.missing("check:gear/late"), []);

// uses: by where and by save, each recipe once, done ones last, never a hidden or secret entry
assert.deepEqual(e.get("check:animals/deer").uses.map((u) => [u.key, u.qty, u.done, u.maker]),
  [["check:gear/bag", 4, false, "Satchels"], ["check:gear/done", 1, true, "gear list"]]);
assert.deepEqual(e.get("item:000000aa").uses.map((u) => [u.key, u.name, u.done]),
  [["check:gear/bag", "Bag", false], ["check:gear/coat", "Coat", false], [null, "Loose use", false], ["check:gear/done", "Done thing", true]]);

// hidden and secret
for (const key of ["check:gear/late", "check:bones/ghost", "marker:bones/lost", "item:ffffffff", "nope"]) assert.equal(e.get(key), null);
assert.equal(e.all().some((x) => x.key === "check:gear/late" || x.key === "marker:bones/lost"), false);
assert.equal(build({}, "c2").get("check:gear/late").name, "Late");
const hush = e.get("check:gear/hush");
assert.deepEqual([hush.secret, hush.name, hush.english, hush.note, hush.guide, hush.uses, hush.item, hush.owned], [true, null, null, null, null, [], null, false]);

// one per thing
const keys = e.all().map((x) => x.key);
assert.equal(new Set(keys).size, keys.length);
assert.equal(new Set(e.all()).size, keys.length);
assert.equal(keys.includes("item:0000000a"), false);

// nothing loaded yet
const bare = build({ guides: null, inventory: null });
assert.equal(bare.get("check:gear/saddle").owned, false);
assert.equal(bare.get("item:0000000a"), null);
assert.deepEqual(bare.missing("gear/bag"), []);

// the name alone joins only an entry the pack ties to the save
assert.deepEqual([e.get("check:gear/moonshine").item, e.get("check:gear/moonshine").owned], [null, false]);
assert.equal(e.get("item:00000010").kind, "item");

// the row kept on the entity does not carry the raw uses, which can name hidden entries
assert.equal("uses" in e.get("item:000000aa").item, false);
assert.equal("uses" in e.get("check:gear/hat").item, false);

// a deposit keeps a pelt already spent, and one pelt covers one recipe, as guide.js does
const web = vm.createContext({});
vm.runInContext(readFileSync(new URL("../web/guide.js", import.meta.url), "utf8"), web);
const satchels = (done) => {
  const recipe = { ingredients: [ing("pelt", 1, { save: "000000aa" })] };
  const guides = {
    items: { "gear/bag": recipe, "gear/coat": recipe },
    groups: [{ id: "satchels", checklist: "gear", title: "Satchels", deposit: "trapper", items: ["gear/bag", "gear/coat"] }],
  };
  const holdings = { "000000aa": { trapper: 1 } };
  const entities = createEntities({
    view: visiblePack(PACK, { reveal: "c1", found: new Set(done), hideLater: false }), guides, inventory: { ...INVENTORY, holdings }, found: new Set(done),
  });
  const group = { deposit: "trapper", items: guides.groups[0].items.map((ref) => ({ key: `check:${ref}`, entry: guides.items[ref] })) };
  const saved = web.guideWithSave(group, {}, new Set(done), holdings);
  for (const { key } of group.items.filter((m) => !done.includes(m.key))) {
    assert.equal(entities.missing(key).length === 0, saved[key]?.pelt === 1, key);
  }
  return entities;
};
const spent = satchels(["check:gear/bag"]);
assert.equal(spent.held("000000aa", "check:gear/coat"), 0);
assert.deepEqual(spent.missing("check:gear/coat").map((m) => [m.id, m.have, m.missing]), [["pelt", 0, 1]]);
const both = satchels([]);
assert.deepEqual(both.missing("check:gear/bag"), []);
assert.deepEqual(both.missing("check:gear/coat").map((m) => m.missing), [1]);

// deliveries marked by hand count, the larger of the mark and the save, as in guide.js
const marked = (manual, deposited) => {
  const recipe = { ingredients: [ing("pelt", 3, { save: "000000aa" })] };
  const guides = {
    items: { "gear/bag": recipe, "gear/coat": recipe },
    groups: [{ id: "satchels", checklist: "gear", title: "Satchels", deposit: "trapper", items: ["gear/bag", "gear/coat"] }],
  };
  const holdings = { "000000aa": { trapper: deposited } };
  const delivered = { "check:gear/coat": { pelt: manual } };
  const entities = createEntities({
    view: visiblePack(PACK, { reveal: "c1", found: new Set(), hideLater: false }), guides,
    inventory: { ...INVENTORY, holdings }, found: new Set(), delivered,
  });
  const group = { deposit: "trapper", items: guides.groups[0].items.map((ref) => ({ key: `check:${ref}`, entry: guides.items[ref] })) };
  const saved = web.guideWithSave(group, delivered, new Set(), holdings);
  for (const { key } of group.items) {
    assert.equal(entities.missing(key)[0]?.missing ?? 0, 3 - (saved[key]?.pelt ?? 0), `${key} ${manual}/${deposited}`);
  }
};
marked(3, 4); // the mark covers more than the save
marked(1, 5); // the save covers more than the mark
const loose = createEntities({
  view: visiblePack(PACK, { reveal: "c1", found: new Set(), hideLater: false }), guides: GUIDES, inventory: null,
  delivered: { "check:gear/bag": { pelt: 3, fur: 1 } },
});
assert.deepEqual(loose.missing("gear/bag"), []);

// a finished member in a closed section has still spent its pelt
const closed = createEntities({
  view: visiblePack(PACK, { reveal: "c1", found: new Set(), hideLater: false }),
  guides: {
    items: { "gear/late": { ingredients: [ing("pelt", 1, { save: "000000aa" })] }, "gear/coat": { ingredients: [ing("pelt", 1, { save: "000000aa" })] } },
    groups: [{ id: "satchels", checklist: "gear", title: "Satchels", deposit: "trapper", items: ["gear/late", "gear/coat"] }],
  },
  inventory: { ...INVENTORY, holdings: { "000000aa": { trapper: 1 } } }, found: new Set(["check:gear/late"]),
});
assert.equal(closed.held("000000aa", "gear/coat"), 0);

// the set a use belongs to comes along, also on a use the recipes already give
assert.equal(e.get("item:000000aa").uses.find((u) => u.key === "check:gear/bag").set, "Winter");

// a pin without an entry is shown; only one whose entry exists and is closed is not
const added = visiblePack({ ...PACK, markers: [...PACK.markers, marker("bones", "fresh")] }, { reveal: "c1", found: new Set(), hideLater: false });
const pins = createEntities({ view: { ...added, closedEntries: ["check:bones/ghost"] }, guides: null, inventory: null });
assert.equal(pins.get("marker:bones/fresh")?.kind, "marker");
assert.equal(pins.get("marker:bones/lost"), null);
