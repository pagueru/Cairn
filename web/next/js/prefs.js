// What this browser remembers about the view. No storage is not an error.

const KEY = "cairn:next:view";

export function readPref(key) {
  try { return localStorage.getItem(key); } catch (_) { return null; }
}

export function writePref(key, value) {
  try { localStorage.setItem(key, value); } catch (_) { /* storage unavailable */ }
}

export function loadPrefs() {
  try { return JSON.parse(readPref(KEY) || "null"); } catch (_) { return null; }
}

export function savePrefs({ layers, known, onlyMissing, filtersOpen, hideLater }) {
  writePref(KEY, JSON.stringify({ layers, known, onlyMissing, filtersOpen, hideLater }));
}

// The categories to draw. One added to the pack since the view was saved gets its default.
export function mergeLayers(saved, categories) {
  const known = new Set(saved?.known || saved?.layers || []);
  return categories
    .filter((c) => (known.has(c.id) ? saved.layers?.includes(c.id) : c.shown !== false))
    .map((c) => c.id);
}
