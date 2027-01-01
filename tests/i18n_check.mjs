// Checks web/i18n.js without a browser: node tests/i18n_check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const file = path.join(here, "..", "web", "i18n.js");
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: "web/i18n.js" });
const { pickLanguage, localise, localiseMarker, english, fold, searchRank, t, setInterface, tMessage } =
  vm.runInContext(
    "({ pickLanguage, localise, localiseMarker, english, fold, searchRank, t, setInterface, tMessage })",
  context,
);

// pickLanguage: the saved choice, else English if the browser prefers it, else the browser's first exact match.
assert.equal(pickLanguage("pt-BR", ["fr-FR"], ["en", "pt-BR"]), "pt-BR");
assert.equal(pickLanguage("fr", ["fr-CA", "pt-BR", "en"], ["en", "pt-BR"]), "pt-BR");
assert.equal(pickLanguage(null, ["pt", "fr-FR"], ["en", "pt-BR"]), "en");
assert.equal(pickLanguage("pt-BR", ["pt-BR"], ["en"]), "en");
// An English-first browser stays in English; the saved choice still wins.
assert.equal(pickLanguage(null, ["en-US", "pt-BR"], ["pt-BR"]), "en");
assert.equal(pickLanguage(null, ["en-GB", "pt-BR", "en"], ["pt-BR"]), "en");
assert.equal(pickLanguage(null, ["pt-BR", "en-US"], ["pt-BR"]), "pt-BR");
assert.equal(pickLanguage("pt-BR", ["en-US"], ["pt-BR"]), "pt-BR");

function makePack() {
  return {
    name: "Main",
    variant: { label: "Season", values: ["spring", "summer"] },
    spoilers: { label: "Year", levels: [{ id: "y1", name: "Year 1" }, { id: "y2", name: "Year 2" }] },
    categories: [
      { id: "landmarks", name: "Landmarks", description: "Places", group: "Other", tracked: false },
      { id: "forage", name: "Forage", description: "Plants", group: "Collectibles", tracked: true },
    ],
    checklists: [
      { id: "story", name: "Story", group: "Collectibles", sections: [
        { id: "intro", name: "Arrival", items: [
          { id: "move-in", key: "check:story/move-in", name: "Move in", notes: "" },
        ] },
      ] },
      { id: "quests", name: "Quests", group: "Story", sections: [] },
    ],
    markers: [
      { key: "marker:forage/leek", id: "leek", category: "forage", name: "Leek", notes: "On the farm" },
      { key: "marker:forage/daffodil", id: "daffodil", category: "forage", name: "Daffodil", notes: "" },
    ],
  };
}

const catalogue = {
  mode: { name: "Principal" },
  variant: { label: "Estação" },
  spoilers: { label: "Ano" },
  "spoiler:y1": { name: "Ano 1" },
  "group:Other": { name: "Outros" },
  "group:Collectibles": { name: "Colecionáveis" },
  "category:forage": { name: "Coleta", description: "Plantas" },
  "category:landmarks": { name: "Pontos" },
  "checklist:story": { name: "História" },
  "section:story/intro": { name: "Chegada" },
  "check:story/move-in": { name: "Mudar" },
  "marker:forage/leek": { name: "Alho", notes: "Na fazenda" },
};

const pack = makePack();
localise(pack, catalogue);
const [landmarks, forage] = pack.categories;
const [story, quests] = pack.checklists;
const [intro] = story.sections;
const [moveIn] = intro.items;
const [leek, daffodil] = pack.markers;

// The mode, its variant and spoilers.
assert.equal(pack.name, "Principal");
assert.equal(english(pack, "name"), "Main");
assert.equal(pack.variant.label, "Estação");
assert.equal(english(pack.variant, "label"), "Season");
assert.equal(pack.spoilers.label, "Ano");
assert.equal(pack.spoilers.levels[0].name, "Ano 1");
assert.equal(pack.spoilers.levels[1].name, "Year 2");
assert.equal(english(pack.spoilers.levels[1], "name"), "Year 2");

// Categories, checklists, sections and items; a field without a translation stays English.
assert.equal(forage.name, "Coleta");
assert.equal(forage.description, "Plantas");
assert.equal(english(forage, "name"), "Forage");
assert.equal(english(forage, "description"), "Plants");
assert.equal(landmarks.name, "Pontos");
assert.equal(landmarks.description, "Places");
assert.equal(english(landmarks, "description"), "Places");
assert.equal(story.name, "História");
assert.equal(english(story, "name"), "Story");
assert.equal(intro.name, "Chegada");
assert.equal(english(intro, "name"), "Arrival");
assert.equal(moveIn.name, "Mudar");
assert.equal(english(moveIn, "name"), "Move in");
assert.equal(moveIn.notes, "");
assert.equal(quests.name, "Quests");
assert.equal(english(quests, "name"), "Quests");
assert.equal(quests.en, undefined);

// Groups: category and checklist share the translated group, keeping the English key in en.group.
assert.equal(forage.group, "Colecionáveis");
assert.equal(story.group, "Colecionáveis");
assert.equal(english(forage, "group"), "Collectibles");
assert.equal(english(story, "group"), "Collectibles");
assert.equal(landmarks.group, "Outros");
assert.equal(english(landmarks, "group"), "Other");
assert.equal(quests.group, "Story");

// Pins: translated fields store their English original; untranslated pins are untouched.
assert.equal(leek.name, "Alho");
assert.equal(leek.notes, "Na fazenda");
assert.equal(leek.en.name, "Leek");
assert.equal(english(leek, "notes"), "On the farm");
assert.equal(daffodil.name, "Daffodil");
assert.equal(english(daffodil, "name"), "Daffodil");
assert.equal(daffodil.en, undefined);

// localiseMarker on a pin after an edit: no stale English copy survives.
const edited = { key: "marker:forage/leek", name: "Leek 2", notes: "On the farm", en: { name: "Leek", notes: "Old" } };
localiseMarker(edited, catalogue);
assert.equal(edited.en.name, "Leek 2");
assert.equal(english(edited, "name"), "Leek 2");
assert.equal(edited.name, "Alho");
const renamed = { key: "marker:forage/radish", name: "Radish", notes: "", en: { name: "Old", notes: "Old" } };
localiseMarker(renamed, catalogue);
assert.equal(renamed.name, "Radish");
assert.equal(renamed.en, undefined);
assert.equal(english(renamed, "name"), "Radish");

// Search: a pin's names match in the shown language and in English, ignoring accents and case.
const query = (text) => fold(text).split(/\s+/).filter(Boolean);
const leekEntry = { names: ["Alho-poró", "Leek"], where: ["Coleta", "Forage"], note: "" };
assert.equal(searchRank(leekEntry, query("alho")), 0);
assert.equal(searchRank(leekEntry, query("alho-poro")), 0);
assert.equal(searchRank(leekEntry, query("poro")), 1);
assert.equal(searchRank(leekEntry, query("leek")), 0);
assert.equal(searchRank(leekEntry, query("cebola")), null);
// Rank 1 needs every word in the same name; rank 2 may spread words across languages and fields.
assert.equal(searchRank(leekEntry, query("alho leek")), 2);
// Place and note match at rank 2, and the pin's own note is not part of the entry.
assert.equal(searchRank({ names: ["Daffodil"], where: ["Coleta"], note: "Na fazenda" }, query("fazenda")), 2);
assert.equal(searchRank({ names: ["Daffodil"], where: ["Coleta"], note: "" }, query("fazenda")), null);
assert.equal(searchRank({ names: ["Daffodil"], where: ["Coleta"], note: "" }, query("coleta")), 2);

// Interface text: the key is the English phrase; a missing or empty translation stays English.
assert.equal(t("Save"), "Save");
setInterface({
  "Save": "Salvar",
  "{n} more: keep typing to narrow it down": "{n} a mais: continue digitando para filtrar",
  "Empty": "  ",
  "{a} and {b}": "{a} e {b}",
});
assert.equal(t("Save"), "Salvar");
assert.equal(t("Missing"), "Missing");
assert.equal(t("Empty"), "Empty");
assert.equal(t("{n} more: keep typing to narrow it down", { n: 3 }), "3 a mais: continue digitando para filtrar");
assert.equal(t("{a} and {b}", { a: "x", b: 2 }), "x e 2");
// Values are inserted as text, and a missing value stays visible.
assert.equal(t("{a} and {b}", { a: "<b>" }), "<b> e {b}");
setInterface(null);
assert.equal(t("Save"), "Save");
setInterface("not an object");
assert.equal(t("Save"), "Save");

// Server messages: tMessage translates a finished message; an exact key wins, else the
// interface templates with placeholders match the whole message.
setInterface({
  "Save": "Salvar",
  "not a Cairn backup (or from a newer version of Cairn)": "não é um backup do Cairn (ou é de uma versão mais nova do Cairn)",
  "Save {n} done": "Salvar {n} feito",
  "{n} done": "{n} feito",
  "{variable} is not set on the server. Add it to .env and restart Cairn.":
    "{variable} não está definido no servidor. Adicione ao .env e reinicie o Cairn.",
  "Cairn can't read {fmt} saves.": "O Cairn não lê saves {fmt}.",
  "no file in {folder} matches {file}": "nenhum arquivo em {folder} combina com {file}",
  "done row {number}: done_at must look like 2026-01-31T12:00:00Z":
    "linha {number} de done: done_at deve ser como 2026-01-31T12:00:00Z",
  "no mode {game}/{mode}": "não existe o modo {game}/{mode}",
  "Empty {x}": "  ",
});
assert.equal(tMessage("Save"), "Salvar");
assert.equal(tMessage("not a Cairn backup (or from a newer version of Cairn)"),
  "não é um backup do Cairn (ou é de uma versão mais nova do Cairn)");
assert.equal(tMessage("CAIRN_RDR2_SAVE_KEY is not set on the server. Add it to .env and restart Cairn."),
  "CAIRN_RDR2_SAVE_KEY não está definido no servidor. Adicione ao .env e reinicie o Cairn.");
// The literal parts are escaped and both ends anchored.
assert.equal(tMessage("Cairn can't read 'rdr2' saves."), "O Cairn não lê saves 'rdr2'.");
assert.equal(tMessage("Cairn can't read 'rdr2' saves. Now."), "Cairn can't read 'rdr2' saves. Now.");
assert.equal(tMessage("Cairn can't readX 'rdr2' saves."), "Cairn can't readX 'rdr2' saves.");
assert.equal(tMessage("done row 2: done_at must look like 2026-01-31T12:00:00Z"),
  "linha 2 de done: done_at deve ser como 2026-01-31T12:00:00Z");
assert.equal(tMessage("done row 2: done_at must look like 2026-01-31T12:00:00ZZ"),
  "done row 2: done_at must look like 2026-01-31T12:00:00ZZ");
// The most literal text wins, and values are inserted as they are.
assert.equal(tMessage("Save 3 done"), "Salvar 3 feito");
assert.equal(tMessage("3 done"), "3 feito");
assert.equal(tMessage("no file in A$&<b> matches C/D"), "nenhum arquivo em A$&<b> combina com C/D");
assert.equal(tMessage("no mode valley/main"), "não existe o modo valley/main");
// An unknown message, a missing translation and an exact key without a translation stay as they are.
assert.equal(tMessage("Something unmatched"), "Something unmatched");
assert.equal(tMessage("Empty 1"), "Empty 1");
assert.equal(tMessage("Missing"), "Missing");
// Switching language rebuilds the matchers once.
setInterface({ "{n} remaining": "restam {n}", "Save": "Gravar" });
assert.equal(tMessage("3 remaining"), "restam 3");
assert.equal(tMessage("3 done"), "3 done");
assert.equal(tMessage("Save"), "Gravar");
setInterface(null);
assert.equal(tMessage("Save"), "Save");
setInterface("not an object");
assert.equal(tMessage("Save"), "Save");

// A credit is translated by its link; name and licence stay unless the catalogue has them.
const credits = { sources: [{ name: "Wiki (missions)", url: "https://example.org/w", licence: "CC BY-SA" }] };
localise(credits, { "source:https://example.org/w": { name: "Wiki (missões)" } });
assert.equal(credits.sources[0].name, "Wiki (missões)");
assert.equal(credits.sources[0].licence, "CC BY-SA");

console.log("i18n checks passed");
