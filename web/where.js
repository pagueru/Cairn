// Pure logic for the Where to find layers: the limit, each entry's colour, its spots
// and the nearest drawn spot. Loaded as a plain browser script and by tests/where_check.mjs through node:vm.

// At most this many entries are on the map at once; turning on one more turns off the oldest.
const WHERE_LIMIT = 20;

// Readable rings on the map, apart from the pins' own colours.
const WHERE_COLOURS = ["#ff8c1a", "#2ecc71", "#4aa3ff", "#e056c8", "#22d3ee", "#ffd23f", "#b47cff", "#ff5555",
  "#a3e635", "#f9a8d4", "#1f5fd6", "#a0522d", "#0f8f6f", "#ffffff", "#7a1fa2", "#9fb3c8", "#b8860b", "#8b1e3f", "#8fffd2", "#2b2b2b"];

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

// Whether a [lat, lng] point is inside a polygon of [lat, lng] vertices, or on its edge
// (ray casting; matches cairn/packs.py's _in_polygon).
function whereInPolygon(point, polygon) {
  if (!Array.isArray(point) || !Array.isArray(polygon) || polygon.length < 3) return false;
  const lat = point[0], lng = point[1];
  let inside = false;
  for (let i = 0; i < polygon.length; i++) {
    const [y1, x1] = polygon[i];
    const [y2, x2] = polygon[(i + 1) % polygon.length];
    const onEdge = Math.abs((x2 - x1) * (lat - y1) - (y2 - y1) * (lng - x1)) < 1e-9
      && Math.min(x1, x2) - 1e-9 <= lng && lng <= Math.max(x1, x2) + 1e-9
      && Math.min(y1, y2) - 1e-9 <= lat && lat <= Math.max(y1, y2) + 1e-9;
    if (onEdge) return true;
    if ((y1 > lat) !== (y2 > lat) && lng < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) inside = !inside;
  }
  return inside;
}

// Whether a point is inside the area an entry is limited to: { circle: {lat, lng, radius} },
// { polygons } of a region, or none.
function whereInArea(point, area) {
  if (!area) return true;
  const circle = area.circle;
  if (circle) return Math.hypot(point[0] - circle.lat, point[1] - circle.lng) <= circle.radius;
  return (area.polygons || []).some((polygon) => whereInPolygon(point, polygon));
}

// The first region holding a point, or null.
function whereRegionAt(point, regions) {
  return (regions || []).find((region) => whereInArea(point, { polygons: region.polygons })) || null;
}

// Whether a spot falls in one of the regions hidden now (polygons, or spoiler-area objects).
function whereInHiddenRegion(point, regions) {
  for (const region of regions || []) {
    const polygon = Array.isArray(region) ? region : region && region.polygon;
    if (polygon && whereInPolygon(point, polygon)) return true;
  }
  return false;
}

// The game's own time window of a local point: { start, end } in game hours 0..24, where 0 and
// 0 means any time (a 4-item point). Public points, habitat areas and bad windows have none.
function wherePointTime(point) {
  if (!Array.isArray(point) || point.length < 4) return null;
  const start = point[2], end = point[3];
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  if (start < 0 || start > 24 || end < 0 || end > 24) return null;
  if (start !== 0 && start === end) return null;
  return { start, end };
}

// The [lat, lng] pair Leaflet draws: a local point may carry its time window in slots 2 and 3.
function whereLatLng(point) {
  return [point[0], point[1]];
}

// The points an entry draws now as [{ point, group }]. An entry with groups draws the points
// of its groups (its own points would repeat them), skipping any group id in `hidden`; an entry
// without groups keeps its own points, with group null. Spots inside `regions` are left out.
function whereDots(rec, hidden, regions) {
  const groups = rec && rec.groups;
  const out = [];
  if (!groups || !groups.length) {
    for (const point of (rec && rec.points) || []) {
      if (!whereInHiddenRegion(point, regions) && whereInArea(point, rec.within)) out.push({ point, group: null });
    }
    return out;
  }
  for (const group of groups) {
    if (hidden && hidden.has(group.id)) continue;
    for (const point of group.points || []) {
      if (!whereInHiddenRegion(point, regions) && whereInArea(point, rec.within)) out.push({ point, group });
    }
  }
  return out;
}

// How many points an entry draws now, without building the list.
function whereDotCount(rec, hidden, regions) {
  if (rec && rec.within) return whereDots(rec, hidden, regions).length;
  const groups = rec && rec.groups;
  const hiddenRegion = (point) => whereInHiddenRegion(point, regions);
  if (!groups || !groups.length) {
    const points = (rec && rec.points) || [];
    return regions && regions.length ? points.filter((point) => !hiddenRegion(point)).length : points.length;
  }
  let count = 0;
  for (const group of groups) {
    if (hidden && hidden.has(group.id)) continue;
    const points = group.points || [];
    count += regions && regions.length ? points.filter((point) => !hiddenRegion(point)).length : points.length;
  }
  return count;
}

// The habitat areas of an entry, leaving out those inside the regions hidden now.
function whereAreas(rec, regions) {
  let areas = (rec && rec.areas) || [];
  if (rec && rec.within) areas = areas.filter((area) => whereInArea(area, rec.within));
  return regions && regions.length ? areas.filter((area) => !whereInHiddenRegion(area, regions)) : areas;
}

// Every visible spot of an entry: its drawn points then its habitat areas. Missing lists count
// as empty; the areas do not depend on hidden groups.
function whereSpots(rec, hidden, regions) {
  const out = [];
  for (const dot of whereDots(rec, hidden, regions)) out.push(dot.point);
  for (const area of whereAreas(rec, regions)) out.push(area);
  return out;
}

// The nearest drawn spot to `at`: { layer, point, distance, kind, group } or null, where kind
// is "point" or "area" and group is the point's group (null for plain points and areas).
// Group ids in `hidden` are skipped. `maxDistance` is one reach for both kinds, or { point, area }.
// Points win a tie; within a kind the first layer in order wins.
// `distance(point, at)` gives the spacing, in whichever units the caller measures.
// Spots inside `regions` are skipped too.
function nearestWherePoint(layers, at, distance, maxDistance, hidden, regions) {
  const reach = typeof maxDistance === "number"
    ? { point: maxDistance, area: maxDistance }
    : (maxDistance || {});
  let best = null;
  const consider = (layer, point, kind, group) => {
    if (whereInHiddenRegion(point, regions) || !whereInArea(point, layer.within)) return;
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

// Every point the heat map sums now: the visible dots of the active entries on one map,
// after hidden groups and hidden regions.
function whereHeatPoints(active, mapId, hidden, regions) {
  const out = [];
  for (const rec of active || []) {
    if (!rec || !rec.points || rec.map !== mapId) continue;
    for (const dot of whereDots(rec, hidden, regions)) out.push(dot.point);
  }
  return out;
}

// Colour ramp for the heat map: the map background is beige in every theme, so one ramp
// works in both. Low density is blue, the densest areas reach red.
const WHERE_HEAT_STOPS = [
  [0, "#1d4ed8"], [0.35, "#15803d"], [0.6, "#ca8a04"], [0.8, "#c2410c"], [1, "#b91c1c"],
];
const WHERE_HEAT_MAX_ALPHA = 0.6;

function whereHexRgb(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!match) return [0, 0, 0];
  return [0, 2, 4].map((i) => parseInt(match[1].slice(i, i + 2), 16));
}

// 256 RGBA entries for intensities 0..255; tamely rises from transparent (no halo) to
// WHERE_HEAT_MAX_ALPHA so the terrain stays readable under the hottest colour.
function whereHeatLookup(stops = WHERE_HEAT_STOPS, maxAlpha = WHERE_HEAT_MAX_ALPHA) {
  const out = new Uint8ClampedArray(256 * 4);
  const colours = stops.map(([at, hex]) => ({ at, rgb: whereHexRgb(hex) }));
  for (let i = 1; i < 256; i++) {
    const t = i / 255;
    let hi = 0;
    while (hi < colours.length - 1 && colours[hi + 1].at < t) hi++;
    const a = colours[hi];
    const b = colours[Math.min(hi + 1, colours.length - 1)];
    const k = Math.min(1, Math.max(0, (t - a.at) / ((b.at - a.at) || 1)));
    out[i * 4] = Math.round(a.rgb[0] + (b.rgb[0] - a.rgb[0]) * k);
    out[i * 4 + 1] = Math.round(a.rgb[1] + (b.rgb[1] - a.rgb[1]) * k);
    out[i * 4 + 2] = Math.round(a.rgb[2] + (b.rgb[2] - a.rgb[2]) * k);
    out[i * 4 + 3] = Math.round(255 * maxAlpha * Math.pow(t, 0.55));
  }
  return out;
}

// The intensity that maps to full colour: a high percentile of the nonzero readings,
// not the maximum, so a dense cluster sets the top and isolated peaks do not wash out
// the rest. 0 when nothing was drawn or every reading is zero.
function whereHeatReference(values, percentile = 0.97) {
  let max = 0, kept = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v > 0) { kept++; if (v > max) max = v; }
  }
  if (!kept || !(max > 0)) return 0;
  const histogram = new Uint32Array(256);
  const scale = 255 / max;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v > 0) histogram[Math.min(255, Math.round(v * scale))]++;
  }
  const wanted = Math.max(1, Math.ceil(kept * percentile));
  let seen = 0;
  for (let bin = 0; bin < 256; bin++) {
    seen += histogram[bin];
    if (seen >= wanted) return Math.max(1e-9, (bin / 255) * max);
  }
  return max;
}

// The local image an entry's spots show, once zoomed in close enough; null otherwise.
function whereIcon(icons, rec, close) {
  return (close && icons && icons[`${rec.listId}/${rec.itemId}`]) || null;
}
