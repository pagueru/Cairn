// Pure logic for the item guide: delivered ingredient counts and a group's still-needed sum.
// Loaded as a plain browser script and by tests/guide_check.mjs through node:vm.

// A plain-text label for an ingredient: "Pele de cervo (perfeita)" when it has a quality.
function guideLabel(ingredient) {
  const quality = ingredient && ingredient.quality ? ` (${ingredient.quality})` : "";
  return `${ingredient && ingredient.name ? ingredient.name : ""}${quality}`;
}

// How many of one ingredient are delivered: a whole number from 0 to the ingredient's qty.
// Missing, negative or non-whole counts count as zero; above qty is clamped down.
function guideDeliveredCount(delivered, itemKey, ingredientId, qty) {
  const marks = delivered && delivered[itemKey];
  const raw = marks && marks[ingredientId];
  const cap = Number.isInteger(qty) && qty > 0 ? qty : 0;
  return Number.isInteger(raw) && raw > 0 ? Math.min(raw, cap) : 0;
}

// A copy of the delivered map with one ingredient's count set, clamped and with zeroes
// dropped (an item with no marks left leaves the map). The input is not changed.
function guideSetDelivered(delivered, itemKey, ingredientId, count, qty) {
  const out = {};
  for (const [key, marks] of Object.entries(delivered || {})) {
    if (!marks || typeof marks !== "object") continue;
    const clean = {};
    for (const [id, value] of Object.entries(marks)) {
      if (Number.isInteger(value) && value > 0) clean[id] = value;
    }
    if (Object.keys(clean).length) out[key] = clean;
  }
  const marks = { ...(out[itemKey] || {}) };
  const cap = Number.isInteger(qty) && qty > 0 ? qty : 0;
  const value = Number.isInteger(count) ? Math.max(0, Math.min(cap, count)) : 0;
  if (value > 0) marks[ingredientId] = value;
  else delete marks[ingredientId];
  if (Object.keys(marks).length) out[itemKey] = marks;
  else delete out[itemKey];
  return out;
}

// What a guide group still needs: ingredients summed by name and quality across the group's
// unfinished items (minus what is delivered), each item's own missing list, and "next", the
// unfinished item with the fewest missing ingredients (a tie keeps the file's order).
// `group` is the served group ({ id, title, note, items: [{ id, key, name, entry }] }),
// `delivered` maps item keys to delivered ingredient counts and `done` holds done item keys.
function guideGroupNeeds(group, delivered, done) {
  const doneSet = done && typeof done.has === "function" ? done : new Set(Array.isArray(done) ? done : []);
  const items = [];
  const materials = [];
  const materialIndex = new Map();
  let next = null;
  let nextMissing = Infinity;
  for (const member of (group && group.items) || []) {
    const key = member.key || "";
    const entry = member.entry || null;
    const isDone = doneSet.has(key);
    const ingredients = entry && Array.isArray(entry.ingredients) ? entry.ingredients : [];
    const left = [];
    let missingCount = 0;
    if (!isDone) {
      for (const ingredient of ingredients) {
        const qty = Number.isInteger(ingredient.qty) && ingredient.qty > 0 ? ingredient.qty : 0;
        const have = guideDeliveredCount(delivered, key, ingredient.id, qty);
        const missing = Math.max(0, qty - have);
        if (missing <= 0) continue;
        missingCount += 1;
        const quality = ingredient.quality || "";
        left.push({
          id: ingredient.id, name: ingredient.name, quality, qty, delivered: have, missing,
        });
        const materialKey = `${ingredient.name}\u0000${quality}`;
        let row = materialIndex.get(materialKey);
        if (!row) {
          row = { name: ingredient.name, quality, missing: 0 };
          materialIndex.set(materialKey, row);
          materials.push(row);
        }
        row.missing += missing;
      }
    }
    const row = {
      id: member.id, key, name: member.name || member.id, done: isDone, entry: Boolean(entry),
      missing: entry ? missingCount : null, left,
    };
    items.push(row);
    if (!isDone && entry && (next === null || missingCount < nextMissing)) {
      next = { id: row.id, key: row.key, name: row.name };
      nextMissing = missingCount;
    }
  }
  return { materials, items, next };
}

// The delivered map with the save's deposited units added, for a group that says where a
// delivery counts (`deposit`). The units held there, less what finished items used (a deposit
// seems to keep a pelt after it is spent, and saying "missing" is the safer mistake), go to
// unfinished items in the file's order. Each ingredient gets the larger of the manual mark and
// the save. `holdings` maps item hashes to {place: count}.
function guideWithSave(group, delivered, done, holdings) {
  const out = {};
  for (const [key, marks] of Object.entries(delivered || {})) out[key] = { ...marks };
  if (!group || !group.deposit) return out;
  const doneSet = done && typeof done.has === "function" ? done : new Set(Array.isArray(done) ? done : []);
  const members = (group.items || []).map((m) => ({
    key: m.key, ingredients: ((m.entry && m.entry.ingredients) || []).filter((i) => i.save),
  }));
  const pool = {};
  for (const { ingredients } of members) {
    for (const i of ingredients) pool[i.save] = ((holdings || {})[i.save] || {})[group.deposit] || 0;
  }
  for (const { key, ingredients } of members) {
    if (!doneSet.has(key)) continue;
    for (const i of ingredients) pool[i.save] = Math.max(0, pool[i.save] - i.qty);
  }
  for (const { key, ingredients } of members) {
    if (doneSet.has(key)) continue;
    for (const i of ingredients) {
      const given = Math.min(i.qty, pool[i.save]);
      if (given <= 0) continue;
      pool[i.save] -= given;
      const manual = guideDeliveredCount(delivered, key, i.id, i.qty);
      out[key] = { ...(out[key] || {}), [i.id]: Math.max(manual, given) };
    }
  }
  return out;
}

// What deposit groups (the satchels) still lack, by the entry that gives it:
// { "<checklist>/<item>": [{ key, name }] of the unfinished items wanting it }.
function guidePeltNeeds(groups, delivered, done, holdings) {
  const out = {};
  for (const group of groups || []) {
    if (!group.deposit) continue;
    const needs = guideGroupNeeds(group, guideWithSave(group, delivered, done, holdings), done);
    for (const member of needs.items) {
      const source = (group.items || []).find((m) => m.key === member.key);
      for (const left of member.left) {
        const ingredient = source.entry.ingredients.find((i) => i.id === left.id);
        const where = ingredient && ingredient.where;
        if (!where) continue;
        const key = `${where.checklist}/${where.item}`;
        const list = out[key] || (out[key] = []);
        if (!list.some((x) => x.key === member.key)) list.push({ key: member.key, name: member.name });
      }
    }
  }
  return out;
}

// Where the save holds an item: [{ place, qty }] in the order of `places`, unlisted ones last.
function guideHeld(holdings, places, hash) {
  const held = (holdings || {})[hash] || {};
  const order = Object.keys(places || {});
  const rank = (place) => (order.indexOf(place) + 1) || order.length + 1;
  return Object.entries(held).map(([place, qty]) => ({ place, qty })).sort((a, b) => rank(a.place) - rank(b.place));
}

// Inventory groups narrowed to rows whose name contains the query, ignoring case and accents.
// `text` turns a row's name (a string or {language: string}) into what is shown.
function inventoryFilter(groups, query, text) {
  const fold = (s) => String(s).normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const wanted = fold(query || "").trim();
  if (!wanted) return groups || [];
  return (groups || [])
    .map((g) => ({ ...g, rows: g.rows.filter((r) => fold(text(r.name)).includes(wanted)) }))
    .filter((g) => g.rows.length);
}
