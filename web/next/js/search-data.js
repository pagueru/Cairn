// What the header search finds and in what order. No DOM.

const LIMIT = 12;
const KINDS = { entry: 0, item: 1, marker: 2 };
const indexes = new WeakMap(); // entity array -> folded texts, built once

function indexOf(entities, fold, extra) {
  let index = indexes.get(entities);
  if (!index) {
    index = entities.filter((e) => !e.secret && e.name).map((entity) => ({
      entity,
      names: [...new Set([fold(entity.name), fold(entity.english || entity.name)])],
      note: fold(entity.note || ""),
      around: fold(extra(entity).filter(Boolean).join(" ")), // groups and section, for loose words
    }));
    indexes.set(entities, index);
  }
  return index;
}

// 0 starts with the text, 1 starts one of its words with it, 2 holds it.
function rank(name, query) {
  let at = name.indexOf(query);
  if (at < 0) return null;
  if (at === 0) return 0;
  for (; at >= 0; at = name.indexOf(query, at + 1)) if (!/[\p{L}\p{N}]/u.test(name[at - 1])) return 1;
  return 2;
}

// The same rule for a plain filter: every word is in one of the names, accents and case aside.
export function matchesNames(names, text, fold) {
  const hay = fold(names.filter(Boolean).join(" "));
  return fold(text).trim().split(/\s+/).every((word) => hay.includes(word));
}

// The first LIMIT hits; `total` on the array says how many there were.
export function searchEntities(entities, text, fold, extra = () => []) {
  const query = fold(text).trim();
  if (!query) return [];
  const words = query.split(/\s+/);
  const hits = [];
  for (const { entity, names, note, around } of indexOf(entities, fold, extra)) {
    let best = note.includes(query) ? 2 : null;
    for (const name of names) {
      const found = rank(name, query);
      if (found !== null && (best === null || found < best)) best = found;
    }
    // The phrase is nowhere: every word somewhere still finds it, further down.
    if (best === null) {
      const named = names.join(" ");
      const hay = `${named} ${around} ${note}`;
      if (words.every((word) => hay.includes(word))) best = words.every((word) => named.includes(word)) ? 3 : 4;
    }
    if (best !== null) hits.push({ entity, best });
  }
  // A single word that only a group or section holds says nothing when something is named after it.
  const noise = words.length === 1 && hits.some((hit) => hit.best < 4);
  if (noise) hits.splice(0, hits.length, ...hits.filter((hit) => hit.best < 4));
  const hunted = ({ entity }) => Number(entity.kind === "entry" && Boolean(entity.located));
  hits.sort((a, b) => a.best - b.best || hunted(b) - hunted(a) || KINDS[a.entity.kind] - KINDS[b.entity.kind]
    || a.entity.name.localeCompare(b.entity.name));
  const found = [...new Set(hits.map((hit) => hit.entity.entry ?? hit.entity))]; // a pin goes to its entry
  return Object.assign(found.slice(0, LIMIT), { total: found.length });
}
