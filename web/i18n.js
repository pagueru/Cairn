// Pack translations: applies one language's catalogue to the pack shown in the page.
// Loaded as a plain browser script, and by tests/i18n_check.mjs through node:vm.
// The page never sends translated text back: forms read english(), and localiseMarker()
// re-applies the catalogue to what the server returns after a create, edit or move.

// The saved language if available, else the browser's first exact match, else English.
function pickLanguage(saved, browserLanguages, available) {
  const offered = Array.isArray(available) ? available : [];
  if (saved && offered.includes(saved)) return saved;
  for (const language of browserLanguages || []) {
    if (offered.includes(language)) return language;
  }
  return "en";
}

// The original English text of a field, after localise() stored it in obj.en.
function english(obj, field) {
  return obj.en?.[field] ?? obj[field];
}

function translation(catalogue, key) {
  return catalogue && typeof catalogue === "object" ? catalogue[key] : null;
}

// Copies the original fields to obj.en and swaps in the translated ones.
function applyTranslation(obj, entry, fields) {
  if (!obj || !entry || typeof entry !== "object") return;
  for (const field of fields) {
    const text = entry[field];
    if (typeof text !== "string" || !text.trim() || typeof obj[field] !== "string") continue;
    if (!obj.en) obj.en = {};
    if (!(field in obj.en)) obj.en[field] = obj[field];
    obj[field] = text;
  }
}

// A group's translated name lives under "group:<English label>".
function localiseGroup(obj, catalogue) {
  const entry = translation(catalogue, `group:${obj.group}`);
  const name = entry && entry.name;
  if (typeof name !== "string" || !name.trim()) return;
  if (!obj.en) obj.en = {};
  if (!("group" in obj.en)) obj.en.group = obj.group;
  obj.group = name;
}

// Applies the catalogue to a whole mode pack, in place.
function localise(pack, catalogue) {
  if (!pack || !catalogue) return;
  applyTranslation(pack, translation(catalogue, "mode"), ["name"]);
  if (pack.variant) applyTranslation(pack.variant, translation(catalogue, "variant"), ["label"]);
  if (pack.spoilers) {
    applyTranslation(pack.spoilers, translation(catalogue, "spoilers"), ["label"]);
    for (const level of pack.spoilers.levels || []) {
      applyTranslation(level, translation(catalogue, `spoiler:${level.id}`), ["name"]);
    }
  }
  for (const category of pack.categories || []) {
    applyTranslation(category, translation(catalogue, `category:${category.id}`), ["name", "description"]);
    localiseGroup(category, catalogue);
  }
  for (const checklist of pack.checklists || []) {
    applyTranslation(checklist, translation(catalogue, `checklist:${checklist.id}`), ["name"]);
    localiseGroup(checklist, catalogue);
    for (const section of checklist.sections || []) {
      applyTranslation(section, translation(catalogue, `section:${checklist.id}/${section.id}`), ["name"]);
      for (const item of section.items || []) {
        applyTranslation(item, translation(catalogue, item.key), ["name", "notes"]);
      }
    }
  }
  for (const marker of pack.markers || []) {
    applyTranslation(marker, translation(catalogue, marker.key), ["name", "notes"]);
  }
}

// A pin after create, edit or move: drop the old English copy first, so the English
// the server just returned is the source, then translate it again.
function localiseMarker(marker, catalogue) {
  if (!marker) return;
  delete marker.en;
  applyTranslation(marker, translation(catalogue, marker.key), ["name", "notes"]);
}
