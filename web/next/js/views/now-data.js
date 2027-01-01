// What the now screen lists, worked out from plain values.

export function changedLately(history) {
  const entries = history?.entries ?? []; // newest first
  if (!entries.length) return { at: null, entries: [] };
  const day = (entry) => new Date(entry.at).toDateString(); // in the browser's time zone
  return { at: entries[0].at, entries: entries.filter((entry) => day(entry) === day(entries[0])) };
}

export function readyToMake(entities) {
  const ready = [];
  const oneShort = [];
  for (const entity of entities.all()) {
    const size = entity.guide?.ingredients?.length;
    if (!size || entity.done || entity.owned) continue;
    const missing = entities.missing(entity.key);
    if (!missing.length) ready.push({ entity, missing });
    else if (missing.length === 1 && size > 1) oneShort.push({ entity, missing });
  }
  return { ready, oneShort };
}

const shownItems = (list) => list.sections.flatMap((section) => (section.hidden ? [] : section.items.filter((i) => !i.hidden)));

// A list mostly made of entries counted from other entries: the road to 100%, not a collection.
function isRoadmap(list) {
  const items = shownItems(list);
  return items.filter((item) => item.needs).length * 2 > items.length;
}

export function almostDone(view, summary) {
  const lists = view.checklists
    .filter((list) => list.counted !== false && !isRoadmap(list))
    .map((list) => ({ kind: "list", id: list.id, name: list.name, ...summary.checklists?.[list.id] }));
  const categories = view.categories
    .filter((category) => category.tracked !== false && !category.list)
    .map((category) => ({ kind: "category", id: category.id, name: category.name, ...summary.categories?.[category.id] }));
  return [...lists, ...categories]
    .filter((c) => c.done < c.total)
    .sort((a, b) => b.done / b.total - a.done / a.total)
    .slice(0, 7);
}

export function towardsCompletion(view, needs) {
  let done = 0;
  let total = 0;
  const items = [];
  for (const list of view.checklists) {
    const roadmap = isRoadmap(list);
    const counts = shownItems(list).filter((item) => roadmap || item.needs);
    done += counts.filter((item) => item.done).length;
    total += counts.length;
    if (roadmap) {
      // What is still closed counts, but is never listed.
      for (const section of list.sections) total += section.hidden ? section.count : section.items.filter((i) => i.hidden).length;
    }
    for (const item of counts) {
      if (item.done || item.name === undefined) continue;
      const { have, want } = needs?.[item.key] ?? {};
      items.push({ key: item.key, name: item.name, have, want });
    }
  }
  if (!view.checklists.some((list) => shownItems(list).some((item) => item.needs))) return null;
  const share = (item) => (item.want ? item.have / item.want : -1);
  return { done, total, items: items.sort((a, b) => share(b) - share(a)) };
}
