// What the header search finds and in what order. No DOM.

const LIMIT = 12;
const KINDS = { entry: 0, item: 1, marker: 2 };
const indexes = new WeakMap(); // entity array -> folded texts, built once

function indexOf(entities, fold) {
  let index = indexes.get(entities);
  if (!index) {
    index = entities.filter((e) => !e.secret && e.name).map((entity) => ({
      entity,
      names: [...new Set([fold(entity.name), fold(entity.english || entity.name)])],
      note: fold(entity.note || ""),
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

export function searchEntities(entities, text, fold) {
  const query = fold(text).trim();
  if (!query) return [];
  const hits = [];
  for (const { entity, names, note } of indexOf(entities, fold)) {
    let best = note.includes(query) ? 2 : null;
    for (const name of names) {
      const found = rank(name, query);
      if (found !== null && (best === null || found < best)) best = found;
    }
    if (best !== null) hits.push({ entity, best });
  }
  hits.sort((a, b) => a.best - b.best || KINDS[a.entity.kind] - KINDS[b.entity.kind]
    || a.entity.name.localeCompare(b.entity.name));
  return hits.slice(0, LIMIT).map((hit) => hit.entity);
}
