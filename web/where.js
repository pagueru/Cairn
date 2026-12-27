// Pure logic for the Where to find layers: the limit of three, each entry's colour and the
// nearest drawn point. Loaded as a plain browser script and by tests/where_check.mjs through node:vm.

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

// The nearest drawn point to `at`, within maxDistance: { layer, point, distance } or null.
// `distance(point, at)` gives the spacing, in whichever units the caller measures.
function nearestWherePoint(layers, at, distance, maxDistance) {
  let best = null;
  for (const layer of layers || []) {
    for (const point of layer.points || []) {
      const d = distance(point, at);
      if (d <= maxDistance && (!best || d < best.distance)) best = { layer, point, distance: d };
    }
  }
  return best;
}
