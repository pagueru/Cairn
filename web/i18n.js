// Pack translations: applies one language's catalogue to the pack shown in the page.
// Loaded as a plain browser script, and by tests/i18n_check.mjs through node:vm.
// The page never sends translated text back: forms read english(), and localiseMarker()
// re-applies the catalogue to what the server returns after a create, edit or move.

// The saved language if available, else English if the browser prefers it, else the browser's first exact match.
function pickLanguage(saved, browserLanguages, available) {
  const offered = Array.isArray(available) ? available : [];
  if (saved && offered.includes(saved)) return saved;
  for (const language of browserLanguages || []) {
    if (/^en(-|$)/i.test(language)) return "en";
    if (offered.includes(language)) return language;
  }
  return "en";
}

// The original English text of a field, after localise() stored it in obj.en.
function english(obj, field) {
  return obj.en?.[field] ?? obj[field];
}

// Lowercase text without accents, so "poro" finds "poró".
function fold(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// How well a search entry matches the query words: 0 when a name starts with the whole
// query, 1 when one name contains every word, 2 when every word is somewhere in the
// names, place or note, and null when nothing matches. Names and places carry the shown
// language and English; rank 1 never mixes words from two different names.
function searchRank(entry, words) {
  const query = (words || []).map(fold).filter(Boolean);
  if (!query.length) return null;
  const names = (entry.names || []).map(fold);
  const where = (entry.where || []).map(fold);
  const note = fold(entry.note || "");
  const hay = [...names, ...where, note].join(" ");
  if (!query.every((w) => hay.includes(w))) return null;
  const whole = query.join(" ");
  if (names.some((name) => name.startsWith(whole))) return 0;
  if (names.some((name) => query.every((w) => name.includes(w)))) return 1;
  return 2;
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
  // A credit's descriptive name; its licence and link stay as the pack wrote them.
  for (const source of pack.sources || []) {
    applyTranslation(source, translation(catalogue, `source:${source.url}`), ["name"]);
  }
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


// ---------- the page's own interface text ----------

// The interface text for the language the pack is shown in: a flat
// {English phrase: translated} object, or null in English. Set by setInterface().
let interfaceText = null;
let messageMatchers = [];

function setInterface(table) {
  interfaceText = table && typeof table === "object" && !Array.isArray(table) ? table : null;
  messageMatchers = buildMessageMatchers(interfaceText);
}

// The interface phrase in the page's language. The key is the English phrase itself;
// a missing or empty translation stays English. {name} placeholders are filled from
// values as plain text, and a missing value stays visible.
function t(english, values) {
  let text = english;
  if (interfaceText && Object.prototype.hasOwnProperty.call(interfaceText, english)) {
    const translated = interfaceText[english];
    if (typeof translated === "string" && translated.trim()) text = translated;
  }
  if (!values) return text;
  return text.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name) =>
    (Object.prototype.hasOwnProperty.call(values, name) && values[name] !== undefined && values[name] !== null
      ? String(values[name]) : whole));
}


// Matchers for the interface templates that have {placeholders}: literal parts escaped,
// anchored to the whole message, with one capture group per placeholder.
function buildMessageMatchers(table) {
  const matchers = [];
  if (!table) return matchers;
  for (const key of Object.keys(table)) {
    const translated = table[key];
    if (typeof translated !== "string" || !translated.trim()) continue;
    const parts = key.split(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g);
    const names = [];
    let pattern = "^";
    let literal = 0;
    for (let i = 0; i < parts.length; i += 2) {
      literal += parts[i].length;
      pattern += parts[i].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (i + 1 < parts.length) {
        names.push(parts[i + 1]);
        pattern += "([\\s\\S]+?)";
      }
    }
    if (!names.length) continue;
    matchers.push({ key, names, literal, pattern: new RegExp(pattern + "$") });
  }
  // The most literal text wins; equal literal text keeps the file's order.
  matchers.sort((a, b) => b.literal - a.literal);
  return matchers;
}

// A finished message from the server in the page's language: an exact key first, else the
// templates in the interface text that have {placeholders}, matched against the whole
// message. Values taken from the message are inserted as they are. Unknown messages stay
// as they are.
function tMessage(text) {
  if (typeof text !== "string" || !interfaceText) return text;
  if (Object.prototype.hasOwnProperty.call(interfaceText, text)) {
    const translated = interfaceText[text];
    if (typeof translated === "string" && translated.trim()) return translated;
  }
  for (const matcher of messageMatchers) {
    const found = matcher.pattern.exec(text);
    if (!found) continue;
    const values = {};
    matcher.names.forEach((name, i) => { values[name] = found[i + 1]; });
    return t(matcher.key, values);
  }
  return text;
}
