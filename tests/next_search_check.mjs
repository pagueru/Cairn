// Checks web/next/js/search-data.js without a browser: node tests/next_search_check.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { searchEntities } from "../web/next/js/search-data.js";

// web/i18n.js is a classic script, not a module.
const fold = new Function(`${readFileSync(new URL("../web/i18n.js", import.meta.url), "utf8")}; return fold;`)();
const thing = (name, extra = {}) => ({
  key: `${extra.kind ?? "entry"}:${name}`, name, english: name, kind: "entry", secret: false, done: false, note: null, ...extra,
});
const all = [
  thing("Escamas", { kind: "marker" }),
  thing("Cama de pele"),
  thing("Faca", { kind: "item" }),
  thing("Castor", { english: "Beaver", note: "perto do rio Dakota" }),
  thing("Alça"), thing("Caça", { kind: "marker" }), thing("Caça", { kind: "item" }), thing("Caça"),
  thing(null, { secret: true, english: null, key: "check:secret/hidden" }),
];
const names = (text) => searchEntities(all, text, fold).map((e) => e.name);

assert.deepEqual(names("alca"), ["Alça"]); // without the accent
assert.deepEqual(names("beav"), ["Castor"]); // English name
assert.deepEqual(names("dakota"), ["Castor"]); // the player's note
// Starts the text, then starts a word, then holds it.
assert.deepEqual(searchEntities(all, "caca", fold).map((e) => e.kind), ["entry", "item", "marker"]);
assert.deepEqual(searchEntities([thing("Escama"), thing("Pele de cama"), thing("Camada")], "cama", fold).map((e) => e.name),
  ["Camada", "Pele de cama", "Escama"]);
assert.deepEqual(names("secret"), []);
assert.deepEqual(names("hidden"), []);
assert.deepEqual(names("  "), []);
const many = Array.from({ length: 30 }, (_, i) => thing(`Thing ${i}`));
assert.equal(searchEntities(many, "thing", fold).length, 12);

// Loose words also match across the name, the groups, the section and the note.
const animals = [thing("Castor", { english: "North American Beaver" }), thing("Pele de alce", { kind: "item" })];
const extra = (e) => (e.name === "Castor" ? ["Animais lendários", "Legendary animals", "Pele perfeita"] : []);
const loose = (text) => searchEntities(animals, text, fold, extra).map((e) => e.name);
assert.deepEqual(loose("pele castor"), ["Castor"]);
assert.deepEqual(loose("legendary animals"), ["Castor"]);
assert.deepEqual(loose("lenda castor"), ["Castor"]);

// One word that only a section holds is noise once something is named after it.
const noisy = [thing("Castor"), thing("A Arte da Conversa")];
const section = () => ["Gruta dos Castores"];
assert.deepEqual(searchEntities(noisy, "castor", fold, section).map((e) => e.name), ["Castor"]);
assert.equal(searchEntities(noisy, "gruta", fold, section).length, 2);
assert.deepEqual(loose("pele lobo"), []);
// A hunted entry comes before an item that holds the same word as deep.
const beaver = [
  thing("American Beaver Pelt", { kind: "item" }), thing("American Beaver Song"),
  thing("Castor", { english: "North American Beaver", located: true }),
];
assert.equal(searchEntities(beaver, "beaver", fold)[0].name, "Castor");
assert.equal(searchEntities(many, "thing", fold).total, 30);
