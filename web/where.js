// Pure logic for the Where to find layers: the limit of three, each entry's colour, its spots
// and the nearest drawn spot. Loaded as a plain browser script and by tests/where_check.mjs through node:vm.

// At most this many entries are on the map at once; turning on one more turns off the oldest.
const WHERE_LIMIT = 3;

// Readable rings on the map, apart from the pins' own colours.
const WHERE_COLOURS = ["#ff8c1a", "#2ecc71", "#4aa3ff", "#e056c8", "#22d3ee", "#ffd23f", "#b47cff", "#ff5555"];

// The first palette colour no active entry uses.
function freeWhereColour(active, palette = WHERE_COLOURS) {
  const used = new Set((active || []).map((entry) => entry.colour));
  return palette.find((colour) => !used.has(colour)) || palette[0];
}

// Adds an entry to the active list, oldest first. An entry already on is left as it is;
// past the limit the oldest is dropped. Existing entries keep their colour.
function addWhere(active, entry, palette = WHERE_COLOURS, limit = WHERE_LIMIT) {
  const list = active || [];
  if (list.some((e) => e.key === entry.key)) return { active: list.slice(), dropped: [] };
  const remaining = list.slice();
  const dropped = [];
  while (remaining.length > limit - 1) dropped.push(remaining.shift());
  const used = new Set();
  const kept = remaining.map((e) => {
    const colour = e.colour && palette.includes(e.colour) && !used.has(e.colour)
      ? e.colour : (palette.find((c) => !used.has(c)) || palette[0]);
    used.add(colour);
    return colour === e.colour ? e : { ...e, colour };
  });
  const wanted = entry.colour && palette.includes(entry.colour) && !used.has(entry.colour) ? entry.colour : null;
  const colour = wanted || palette.find((c) => !used.has(c)) || palette[0];
  return { active: [...kept, { ...entry, colour }], dropped };
}

function removeWhere(active, key) {
  return (active || []).filter((e) => e.key !== key);
}

// The active entries' groups, one per id: [{ id, name, on, note }], in first-appearance order
// across entries, keeping each entry's own order. Entries without groups add nothing.
function whereGroups(active) {
  const seen = new Set();
  const out = [];
  for (const rec of active || []) {
    for (const group of (rec && rec.groups) || []) {
      if (seen.has(group.id)) continue;
      seen.add(group.id);
      out.push({ id: group.id, name: group.name, on: group.on, note: group.note });
    }
  }
  return out;
}

// Whether a group is shown: the reader's saved choice ({ id: true|false }) wins over the group's
// own `on` switch; without a choice, `on` applies (shown unless it is false).
function whereGroupShown(id, on, choices) {
  return choices && typeof choices[id] === "boolean" ? choices[id] : on !== false;
}

// Ids of the groups hidden now, resolved once per id from its first appearance in `active`.
function whereHidden(active, choices) {
  const hidden = new Set();
  for (const group of whereGroups(active)) {
    if (!whereGroupShown(group.id, group.on, choices)) hidden.add(group.id);
  }
  return hidden;
}

// The points an entry draws now as [{ point, group }]. An entry with groups draws the points
// of its groups (its own points would repeat them), skipping any group id in `hidden`; an entry
// without groups keeps its own points, with group null.
function whereDots(rec, hidden) {
  const groups = rec && rec.groups;
  const out = [];
  if (!groups || !groups.length) {
    for (const point of (rec && rec.points) || []) out.push({ point, group: null });
    return out;
  }
  for (const group of groups) {
    if (hidden && hidden.has(group.id)) continue;
    for (const point of group.points || []) out.push({ point, group });
  }
  return out;
}

// How many points an entry draws now, without building the list.
function whereDotCount(rec, hidden) {
  const groups = rec && rec.groups;
  if (!groups || !groups.length) return ((rec && rec.points) || []).length;
  let count = 0;
  for (const group of groups) {
    if (!(hidden && hidden.has(group.id))) count += (group.points || []).length;
  }
  return count;
}

// Every visible spot of an entry: its drawn points then its habitat areas. Missing lists count
// as empty; the areas do not depend on hidden groups.
function whereSpots(rec, hidden) {
  const out = [];
  for (const dot of whereDots(rec, hidden)) out.push(dot.point);
  for (const area of (rec && rec.areas) || []) out.push(area);
  return out;
}

// The nearest drawn spot to `at`: { layer, point, distance, kind, group } or null, where kind
// is "point" or "area" and group is the point's group (null for plain points and areas).
// Group ids in `hidden` are skipped. `maxDistance` is one reach for both kinds, or { point, area }.
// Points win a tie; within a kind the first layer in order wins.
// `distance(point, at)` gives the spacing, in whichever units the caller measures.
function nearestWherePoint(layers, at, distance, maxDistance, hidden) {
  const reach = typeof maxDistance === "number"
    ? { point: maxDistance, area: maxDistance }
    : (maxDistance || {});
  let best = null;
  const consider = (layer, point, kind, group) => {
    const d = distance(point, at);
    if (!(d <= reach[kind])) return;
    const closer = !best || d < best.distance;
    const pointWinsTie = best && d === best.distance && kind === "point" && best.kind === "area";
    if (closer || pointWinsTie) best = { layer, point, distance: d, kind, group };
  };
  for (const layer of layers || []) {
    const groups = layer && layer.groups;
    if (groups && groups.length) {
      for (const group of groups) {
        if (hidden && hidden.has(group.id)) continue;
        for (const point of group.points || []) consider(layer, point, "point", group);
      }
    } else {
      for (const point of (layer && layer.points) || []) consider(layer, point, "point", null);
    }
    for (const point of (layer && layer.areas) || []) consider(layer, point, "area", null);
  }
  return best;
}

// What the popup adds for a hit: null on a point; on an area, its label and source when known.
function wherePopupHabitat(hit) {
  if (!hit || hit.kind !== "area") return null;
  const layer = hit.layer || {};
  return {
    label: layer.areasLabel || null,
    source: layer.areasSource || null,
  };
}
