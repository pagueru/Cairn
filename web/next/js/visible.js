// The pack as the player may see it at their reveal level. Everything the interface shows
// comes from here, so what is still closed never reaches the page.

export function visiblePack(pack, { reveal, found, hideLater }) {
  const levels = pack.spoilers ? pack.spoilers.levels : [];
  const indexOf = (id) => levels.findIndex((level) => level.id === id);
  const levelName = (id) => levels[indexOf(id)]?.name ?? id;
  const isClosed = (spoiler) => spoiler != null && indexOf(spoiler) > indexOf(reveal);
  // With two lists owning a category, the first wins.
  const owners = new Map(pack.checklists.filter((list) => list.markers).reverse().map((list) => [list.markers, list.id]));

  const markers = [];
  for (const marker of pack.markers) {
    const owner = owners.get(marker.category);
    const doneKey = owner ? `check:${owner}/${marker.item || marker.id}` : marker.key;
    const done = found.has(doneKey);
    if (hideLater && !done && isClosed(marker.spoiler)) continue;
    markers.push({ ...marker, doneKey, done });
  }

  const itemView = (item) => {
    const done = found.has(item.key);
    if (!done && isClosed(item.spoiler)) return { hidden: true, levelName: levelName(item.spoiler) };
    if (!done && item.secret) return { key: item.key, secret: true, done };
    return { ...item, done };
  };
  const sectionView = (section) => (isClosed(section.spoiler)
    ? { id: section.id, hidden: true, level: section.spoiler, levelName: levelName(section.spoiler), count: section.items.length }
    : { ...section, hidden: false, items: section.items.map(itemView) });

  // An id is usually the name, so a list only names the entries that come out with one.
  const listView = (list) => {
    const sections = list.sections.map(sectionView);
    const named = new Set(sections.flatMap((section, i) => (section.hidden
      ? []
      : list.sections[i].items.filter((item, j) => section.items[j].name !== undefined).map((item) => item.id))));
    const view = { ...list, sections };
    for (const key of ["located", "guided"]) if (list[key]) view[key] = list[key].filter((id) => named.has(id));
    return view;
  };

  // Keys only, for telling "still closed" from "has no entry": never shown.
  const closedEntries = pack.checklists.flatMap((list) => list.sections.flatMap((section) => section.items
    .filter((item) => isClosed(section.spoiler) || (isClosed(item.spoiler) && !found.has(item.key)))
    .map((item) => item.key)));

  const { id, name, platforms, theme } = pack.game || {};
  return {
    game: { id, name, platforms, theme },
    name: pack.name,
    spoilerLabel: pack.spoilers?.label,
    languages: pack.languages || [],
    inventory: Boolean(pack.inventory),
    icons: pack.icons || {},
    sources: pack.sources,
    levels,
    // For details kept outside the pack that name the level they wait for; an unknown one waits.
    reached: (level) => level === undefined || (indexOf(level) >= 0 && !isClosed(level)),
    categories: pack.categories.map((category) => ({ ...category, list: owners.get(category.id) ?? null })),
    maps: pack.maps,
    markers,
    checklists: pack.checklists.map(listView),
    // Map areas still closed, as {map, polygon}: what lies inside stays off the map.
    closedAreas: hideLater ? (pack.spoiler_areas || []).filter((area) => isClosed(area.spoiler)) : [],
    closedEntries: new Set(closedEntries),
    regions: (regions) => regions.filter((region) => !(hideLater && isClosed(region.spoiler))),
  };
}
