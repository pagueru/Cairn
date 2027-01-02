// One thing, one sheet: joins a list entry, its map points, its recipe and its bag row.
// When a join is not certain, the things stay apart.

const plain = (value) => (typeof value === "string" ? value : value?.en ?? Object.values(value ?? {})[0] ?? "");
const refOf = (key) => String(key).replace(/^check:/, "");
const doneLast = (a, b) => a.done - b.done;

function countBy(values) {
  const out = new Map();
  for (const value of values) out.set(value, (out.get(value) ?? 0) + 1);
  return out;
}

export function createEntities({ view, guides, inventory, notes, sources, needs, found = new Set(), delivered = {}, places: placed, unlocks, text = plain }) {
  const byKey = new Map(); // every key that opens a sheet, aliases included
  const byRef = new Map(); // "<list>/<item>" -> entry entity
  const inSave = new Set(); // refs the pack ties to the save
  const implying = []; // entries that imply exactly one map point
  const saveCodes = new Map(); // entry entity -> the item code its save key names
  const things = [];
  const lists = new Map(view.checklists.map((list) => [list.id, list]));
  // A closed entry reaches the view without a key, so a missing one in such a list may be closed.
  const hasClosed = new Set(view.checklists
    .filter((list) => list.sections.some((s) => s.hidden || s.items.some((i) => i.hidden)))
    .map((list) => list.id));
  const categories = new Map(view.categories.map((category) => [category.id, category]));
  const recipes = guides?.items ?? {};
  const groupOf = new Map();
  for (const group of guides?.groups ?? []) for (const ref of group.items) groupOf.set(ref, group);
  const deposits = new Set((guides?.groups ?? []).map((g) => g.deposit).filter(Boolean));
  const holdings = inventory?.holdings ?? {};
  const qtyHeld = (hash) => Object.values(holdings[hash] ?? {}).reduce((sum, n) => sum + n, 0);

  const add = (key, ref, fields) => {
    const need = needs?.[ref];
    const entity = {
      key, name: null, english: null, kind: "entry", group: "", done: false, secret: false, owned: false,
      icon: null, notes: "", links: [], note: notes?.[ref] ?? null, source: sources?.[ref] ?? null,
      need: need ? { have: need.have, want: need.want, met: need.have >= need.want } : null,
      markers: [], located: false, item: null, guide: null, uses: [], ...fields,
    };
    things.push(entity);
    byKey.set(key, entity);
    return entity;
  };
  const fromData = (data) => ({
    name: data.name, english: data.en?.name ?? data.name, notes: data.notes ?? "", links: data.links ?? [],
  });

  // List entries.
  for (const list of view.checklists) {
    const located = new Set(list.located ?? []);
    // A list that ties entries to the save's missions is a list of missions.
    const missions = list.sections.some((s) => s.items?.some((item) => String(item.save).startsWith("mission:")));
    for (const section of list.sections) {
      if (section.hidden) continue;
      for (const item of section.items) {
        if (item.hidden) continue;
        const ref = item.key.slice("check:".length);
        if (item.save != null) inSave.add(ref);
        const id = ref.slice(list.id.length + 1);
        const fields = { group: list.name, done: Boolean(item.done) };
        // Only a section behind a spoiler level is a chapter of the story.
        if (missions) fields.mission = { type: list.group, chapter: section.spoiler ? section.name : null };
        if (item.secret && !item.done) {
          byRef.set(ref, add(item.key, item.key, { ...fields, secret: true, note: null }));
          continue;
        }
        // A side mission has no chapter section: its details name their own level.
        const shows = (detail) => (detail && (item.done || view.reached(detail.from)) ? detail : undefined);
        fields.place = shows(placed?.[ref]);
        if (fields.mission) fields.mission.unlocks = shows(unlocks?.missions[ref]);
        const guide = recipes[ref] ?? null;
        const entity = add(item.key, item.key, {
          ...fields, ...fromData(item), guide, located: located.has(id), icon: view.icons?.[ref] ?? null,
          owned: Boolean(guide?.owned) && qtyHeld(guide.owned) > 0,
        });
        byRef.set(ref, entity);
        const code = /^compendium:0x([0-9a-f]{8})$/i.exec(item.save ?? "")?.[1];
        if (code) saveCodes.set(entity, code.toLowerCase());
        const [implied, ...others] = item.implies ?? [];
        if (implied?.startsWith("marker:") && !others.length) implying.push([entity, implied]);
      }
    }
  }

  // The entries that exist and are closed. Without the list, any closed one in the list may be it.
  const closed = view.closedEntries ? new Set(view.closedEntries) : null;

  // Map points: a point with an owning entry is part of it.
  for (const marker of view.markers) {
    let entity = byKey.get(marker.doneKey);
    if (!entity) {
      const owner = categories.get(marker.category)?.list;
      if (owner && marker.doneKey !== marker.key && (closed ? closed.has(marker.doneKey) : hasClosed.has(owner))) continue;
      entity = add(marker.key, marker.doneKey, {
        ...fromData(marker), kind: "marker", group: categories.get(marker.category)?.name ?? marker.category,
        done: Boolean(marker.done),
      });
    }
    entity.markers.push(marker.key);
    byKey.set(marker.key, entity);
  }

  // An entry that alone implies a point is what is pinned there. Each keeps its own mark.
  const impliedBy = countBy(implying.map(([, key]) => key));
  for (const [entity, key] of implying) {
    const pin = byKey.get(key);
    if (impliedBy.get(key) !== 1 || pin?.kind !== "marker") continue;
    entity.point = key;
    pin.entry = entity;
  }

  // Bag rows, one per item code (the same code can sit in two of the save's groups).
  const rows = new Map();
  for (const group of inventory?.groups ?? []) {
    for (const row of group.rows) {
      const seen = rows.get(row.id);
      if (seen) seen.row = { ...seen.row, qty: seen.row.qty + row.qty, also: [...(seen.row.also ?? []), ...(row.also ?? [])] };
      else rows.set(row.id, { row, group: text(group.name) });
    }
  }
  const joined = new Map(); // item code -> entry entity
  const join = (entity, id) => {
    const { row } = rows.get(id);
    entity.item = row;
    entity.icon ??= row.icon ?? null;
    if (entity.guide) entity.owned = true;
    joined.set(id, entity);
    byKey.set(`item:${id}`, entity);
  };

  const owners = countBy(Object.values(recipes).map((guide) => guide.owned).filter(Boolean));
  for (const [ref, entity] of byRef) {
    const id = entity.guide?.owned;
    if (id && rows.has(id) && owners.get(id) === 1) join(entity, id);
  }

  // The lists a row is spent on: a row used by a list is its material, not one of its entries.
  const spentOn = new Map();
  const spend = (id, ref) => {
    if (!spentOn.has(id)) spentOn.set(id, new Set());
    spentOn.get(id).add(String(ref).split("/")[0]);
  };
  for (const [id, { row }] of rows) for (const use of row.uses ?? []) if (use.entry) spend(id, use.entry);
  for (const [ref, guide] of Object.entries(recipes)) {
    for (const ingredient of guide.ingredients ?? []) if (ingredient.save) spend(ingredient.save, ref);
  }

  const fold = (name) => String(name ?? "").trim().toLowerCase();
  const entryNames = countBy([...byRef.values()].map((entity) => fold(entity.name)));
  const rowNames = countBy([...rows.values()].map(({ row }) => fold(text(row.name))));
  const rowByName = new Map([...rows].map(([id, { row }]) => [fold(text(row.name)), id]));
  for (const [ref, entity] of byRef) {
    const name = fold(entity.name);
    // Only the save's own things share names safely: an outfit and a drink can both be "Moonshine".
    if (!inSave.has(ref) || !name || entity.item || entity.guide?.owned) continue;
    if (entryNames.get(name) !== 1 || rowNames.get(name) !== 1) continue;
    const id = rowByName.get(name);
    if (!joined.has(id) && !spentOn.get(id)?.has(ref.split("/")[0])) join(entity, id);
  }

  for (const [id, { row, group }] of rows) {
    if (joined.has(id)) continue;
    const name = text(row.name);
    add(`item:${id}`, `item:${id}`, {
      kind: "item", name, english: typeof row.name === "string" ? row.name : row.name?.en ?? name,
      group, owned: row.qty > 0, icon: row.icon ?? null, item: row,
    });
  }

  // "Unlocked by": the missions whose unlocks carry one of the thing's codes. Names prove nothing.
  // Only missions already given their unlocks count, so a closed or unrevealed one leaves no trace.
  const unlockers = new Map(); // item code or "<list>/<item>" -> [group, mission]
  for (const mission of byRef.values()) {
    const { codes: byCode, refs } = mission.mission?.unlocks ?? {};
    for (const [group, codes] of [...Object.entries(byCode ?? {}), ...Object.entries(refs ?? {})]) {
      for (const code of codes) {
        if (!unlockers.has(code)) unlockers.set(code, []);
        unlockers.get(code).push([group, mission]);
      }
    }
  }
  for (const entity of things) {
    const codes = [saveCodes.get(entity), entity.item?.id, ...(entity.item?.also ?? []),
      entity.guide?.owned?.replace(/^0x/i, "").toLowerCase(), entity.kind === "entry" ? refOf(entity.key) : null];
    const found = codes.flatMap((code) => unlockers.get(code) ?? []);
    if (!found.length) continue;
    const of = (group) => [...new Set(found.filter(([g]) => g === group).map(([, mission]) => mission))];
    entity.unlockedBy = { sold: of("sold"), given: of("given") };
  }

  // "Used in": recipes first (by hunting place and by item code), then what the bag row says.
  const byPlace = new Map(); // "<list>/<item>" -> recipe ref -> quantity
  const byCode = new Map(); // item code -> recipe ref -> quantity
  const tally = (index, id, ref, qty) => {
    if (!index.has(id)) index.set(id, new Map());
    index.get(id).set(ref, (index.get(id).get(ref) ?? 0) + qty);
  };
  for (const [ref, guide] of Object.entries(recipes)) {
    const maker = byRef.get(ref);
    if (!maker || maker.secret) continue;
    for (const { where, save, qty = 1 } of guide.ingredients ?? []) {
      if (where) tally(byPlace, `${where.checklist}/${where.item}`, ref, qty);
      if (save) tally(byCode, save, ref, qty);
    }
  }
  const recipeUse = (ref, qty) => {
    const maker = byRef.get(ref);
    return {
      key: maker.key, name: maker.name, maker: groupOf.get(ref)?.title ?? maker.group, qty, done: maker.done,
    };
  };
  const addUses = (entity, ref, row) => {
    if (entity.secret) return;
    const found = new Map(byPlace.get(ref));
    for (const [recipe, qty] of byCode.get(row?.id) ?? []) found.set(recipe, qty);
    const sets = new Map((row?.uses ?? []).filter((use) => use.set).map((use) => [use.entry, text(use.set)]));
    const uses = [...found].map(([recipe, qty]) => ({ ...recipeUse(recipe, qty), set: sets.get(recipe) ?? null }));
    for (const use of row?.uses ?? []) {
      const target = use.entry ? byRef.get(use.entry) : null;
      if (target?.secret || found.has(use.entry)) continue;
      if (use.entry && !target && (hasClosed.has(use.entry.split("/")[0]) || !lists.has(use.entry.split("/")[0]))) continue;
      if (target) found.set(use.entry, use.qty);
      uses.push({
        key: target?.key ?? null, name: text(use.name), maker: use.by ? text(use.by) : null,
        qty: use.qty, done: Boolean(target?.done), set: use.set ? text(use.set) : null,
      });
    }
    entity.uses = uses.sort(doneLast);
  };
  for (const entity of things) {
    addUses(entity, entity.kind === "entry" ? refOf(entity.key) : null, entity.item);
  }

  // The row's own uses can name closed entries; `entity.uses` is the filtered list.
  for (const entity of things) {
    if (!entity.item) continue;
    const { uses, ...row } = entity.item;
    entity.item = row;
  }

  // A deposit keeps what finished recipes used, so that much is already spent (as web/guide.js).
  const spent = new Map(); // group -> item code -> quantity used by its finished members
  for (const group of guides?.groups ?? []) {
    if (!group.deposit) continue;
    const used = new Map();
    for (const ref of group.items) {
      if (!found.has(`check:${ref}`)) continue; // a closed section has no entity
      for (const { save, qty = 1 } of recipes[ref]?.ingredients ?? []) {
        if (save) used.set(save, (used.get(save) ?? 0) + qty);
      }
    }
    spent.set(group, used);
  }

  // What the save holds that can go into this recipe.
  const held = (hash, itemKey) => {
    const places = holdings[hash] ?? {};
    const group = groupOf.get(refOf(itemKey));
    if (group?.deposit) return Math.max(0, (places[group.deposit] ?? 0) - (spent.get(group).get(hash) ?? 0));
    return Object.entries(places).reduce((sum, [place, n]) => (deposits.has(place) ? sum : sum + n), 0);
  };

  // Ingredients still lacking. In a deposit, what was marked by hand is the same pelts the save
  // shows there, so the larger counts (as in web/guide.js), and the group's open recipes share them
  // in order. Elsewhere, what was handed over has left the bag, so both count.
  const missing = (itemKey) => {
    const ref = refOf(itemKey);
    const entity = byRef.get(ref);
    if (!entity?.guide || entity.done) return [];
    const group = groupOf.get(ref);
    const taken = new Map();
    let out = [];
    for (const member of group?.deposit ? group.items : [ref]) {
      if (found.has(`check:${member}`)) continue;
      out = (recipes[member]?.ingredients ?? []).flatMap((ingredient) => {
        const { id, save, qty = 1 } = ingredient;
        const used = taken.get(save) ?? 0;
        const saved = save ? Math.min(qty, Math.max(0, held(save, itemKey) - used)) : 0;
        if (save) taken.set(save, used + saved);
        const given = Math.min(qty, delivered[`check:${member}`]?.[id] ?? 0);
        const have = group?.deposit ? Math.max(saved, given) : Math.min(qty, saved + given);
        return have < qty ? [{ ...ingredient, have, missing: qty - have }] : [];
      });
      if (member === ref) break;
    }
    return out;
  };

  return { get: (key) => byKey.get(key) ?? null, all: () => [...things], held, missing };
}
