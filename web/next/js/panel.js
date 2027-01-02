// The sheet: one panel for a map point, a list entry or a bag row, whatever opened it.
import { bearing } from "./area.js";
import {
  t, guideDeliveredCount, guideGroupNeeds, guideHeld, guideLabel, guideWithSave, wherePointTime,
  wherePopupHabitat, whereDots, whereRegionAt,
  whereInPolygon,
} from "./legacy.js";
import { dollars, el, safeUrl } from "./dom.js";
import { backToList, cameFromList } from "./list.js";
import { backToArea, cameFromArea } from "./area.js";

const SHEETS = new Set(["point", "entry", "item"]);
const NEAREST = 5;

export function mount(root, ctx) {
  const { store } = ctx;
  const text = (value) => ctx.localText(value);
  const sheet = el("section", { class: "panel-sheet", hidden: true });
  root.append(sheet);

  let shown = null; // identity of the sheet on screen
  let spots = null; // locations answer of that sheet: { data } or { failed }
  let editing = false;
  let draft = null; // the note's textarea while it is being edited
  const opened = new Map(); // folded blocks the player opened or closed on this sheet

  const identity = (panel) => (panel && SHEETS.has(panel.type)
    ? JSON.stringify([panel.type, panel.key, panel.point?.point ?? null]) : null);

  const entityOf = (key) => ctx.entities.get(key) ?? ctx.entities.get(`check:${key}`);
  const refOf = (entity) => entity.key.replace(/^check:/, "");

  const section = (id, title, ...children) => {
    const body = children.flat().filter(Boolean);
    return body.length
      ? el("section", { class: `sheet-${id}`, "data-section": id }, title ? el("h3", {}, title) : null, body)
      : null;
  };
  const button = (focus, label, onclick, attrs = {}) =>
    el("button", { type: "button", class: "btn", "data-focus": focus, ...attrs, onclick }, label);
  const para = (value, cls) => (value ? el("p", { class: cls }, text(value)) : null);
  const list = (values) => (values?.length ? el("ul", { class: "sheet-list" }, values.map((v) => el("li", {}, text(v)))) : null);
  const listed = (names) => new Intl.ListFormat(store.get().language || "en", { type: "conjunction" }).format(names);
  const line = (focus, name, detail, side, onclick) => el("li", {},
    el(onclick ? "button" : "div", {
      class: "sheet-line", ...(onclick ? { type: "button", "data-focus": focus, onclick } : {}),
    },
    el("span", {}, el("span", {}, name), detail ? el("span", { class: "muted" }, detail) : null),
    side ? el("span", {}, side) : null));

  // A block that folds, and stays as the player left it across redraws.
  const fold = (id, label, byDefault, cls, ...children) => el("details",
    { class: cls, open: opened.get(id) ?? byDefault },
    el("summary", { "data-focus": `fold:${id}`, onclick: (e) => opened.set(id, !e.currentTarget.parentNode.open) }, label),
    ...children);

  // Where the save holds an item, by the places' own names.
  function placesOf(hash) {
    const { inventory } = store.get();
    return guideHeld(inventory?.holdings, inventory?.places, hash)
      .map(({ place, qty }) => `${text(inventory.places?.[place]) || t("Elsewhere")}: ${qty}`).join(" · ");
  }

  // The same, beside a total: a single place holding all of it does not say the number again.
  function placesBeside(hash, total) {
    const { inventory } = store.get();
    const held = guideHeld(inventory?.holdings, inventory?.places, hash);
    return held.length === 1 && held[0].qty === total
      ? text(inventory.places?.[held[0].place]) || t("Elsewhere") : placesOf(hash);
  }

  // How to put a thing on the map, or null when it has no place there.
  function onMap(entity, markerKey) {
    if (!entity || entity.secret) return null;
    if (markerKey) return () => ctx.focusMarker(markerKey);
    if (entity.located) return () => ctx.showSpecies(refOf(entity));
    if (entity.point) return () => ctx.focusMarker(entity.point);
    const { found, view } = store.get();
    const open = entity.markers.find((key) => !found.has(view.markers.find((m) => m.key === key)?.doneKey));
    const key = open ?? entity.markers[0];
    return key ? () => ctx.focusMarker(key) : null;
  }
  const mapButton = (focus, go, cls = "btn") => (go ? button(focus, t("Show on the map"), go, { class: cls }) : null);

  // Where a mission starts or a thing lies; nothing while the region around it is still closed.
  function placeOf({ mission, place }) {
    if (place?.after) return startsAfter(place.after);
    if (place?.lat == null) return null;
    const { view } = store.get();
    const at = [place.lat, place.lng];
    if (view.closedAreas.some((a) => a.map === view.maps[0]?.id && whereInPolygon(at, a.polygon))) return null;
    return section("place", mission ? t("Starts at") : t("Where to find"),
      place.approx ? para(t("Approximate place")) : null,
      place.camp ? para(t("At the camp")) : null,
      mapButton("place", () => ctx.showPlace({ lat: place.lat, lng: place.lng })));
  }

  // A mission with no place starts by itself. The one it follows is named only while it shows.
  function startsAfter(after) {
    if (after === "new-game") return section("place", null, para(t("Starts with the game")));
    const before = entityOf(`check:${after}`);
    if (!before || before.secret) return null;
    return section("place", null, el("p", {}, t("Starts right after"), " ",
      button("after", before.name, () => ctx.openPanel({ type: "entry", key: before.key }), { class: "link" })));
  }

  function unlockedBy({ mission }) {
    const { sold, given, limited, camp } = mission?.unlocks ?? {};
    return section("unlocks", t("Unlocks"),
      sold ? [el("h4", {}, t("For sale after this mission")), list(sold),
        limited ? para(t("Some only in certain shops or regions."), "muted") : null] : null,
      given ? [el("h4", {}, t("You receive")), list(given)] : null,
      camp ? [el("h4", {}, t("At the camp")), list([camp])] : null);
  }

  function unlockedFrom({ unlockedBy }) {
    const { sold = [], given = [] } = unlockedBy ?? {};
    const missions = (group, all) => el("ul", {}, all.map((m) => line(
      `${group}:${m.key}`, m.name, null, null, (e) => ctx.openPanel({ type: "entry", key: m.key }, e.currentTarget))));
    return section("unlocked-by", t("Unlocked by"),
      sold.length ? [el("h4", {}, t("For sale after")), missions("sold", sold),
        sold.some((m) => m.mission.unlocks.limited) ? para(t("Some only in certain shops or regions."), "muted") : null] : null,
      given.length ? [el("h4", {}, t("You receive in")), missions("given", given)] : null);
  }

  // Guide sentences that name a later part of the story wait for it, unless the thing is done.
  // Says which fields lost some, so each section can say so once.
  function revealed({ done }, guide, view) {
    const out = { ...guide, later: new Set() };
    for (const [field, units] of done ? [] : Object.entries(guide.gated ?? {})) {
      const open = units.filter(([, from]) => view.reached(from ?? undefined)).map(([sentence]) => sentence);
      if (open.length === units.length) continue;
      out[field] = Array.isArray(guide[field]) ? open : open.join(" ");
      out.later.add(field);
    }
    return out;
  }

  const laterLine = ({ later }, ...fields) => (fields.some((field) => later.has(field))
    ? para(t("Later in the story."), "muted") : null);

  // A requirement that only names a mission "Unlocked by" already names: whole lines, never a part.
  function saidAbove({ unlockedBy }, lines) {
    const missions = [...(unlockedBy?.sold ?? []), ...(unlockedBy?.given ?? [])];
    const said = missions.flatMap(({ name, mission }) => {
      const chapter = mission.chapter ? text(mission.chapter) : "";
      const n = /\d+/.exec(chapter)?.[0];
      return [
        t('Complete the mission "{name}".', { name }),
        n ? t('Complete the mission "{name}" (Chapter {n}).', { name, n }) : null,
        n ? t('Mission "{name}" (Chapter {n}).', { name, n }) : null,
        /epilog|epílog/i.test(chapter) ? t('Complete the mission "{name}" (epilogue).', { name }) : null,
      ];
    });
    const quoted = (line) => String(line ?? "").replaceAll("'", '"').trim();
    const known = new Set(said.filter(Boolean).map(quoted));
    return Boolean(lines?.length) && lines.every((line) => known.has(quoted(text(line))));
  }

  // The recipe's group in the shape web/guide.js reads.
  function groupOf(ref) {
    const { guides } = store.get();
    const group = guides?.groups?.find((g) => g.items.includes(ref));
    if (!group) return null;
    return {
      ...group,
      items: group.items.map((member) => ({
        id: member, key: `check:${member}`, name: entityOf(member)?.name, entry: guides.items[member],
      })),
    };
  }

  function markable(entity, marker) {
    const category = store.get().view.categories.find((c) => c.id === marker?.category);
    return entity.kind === "entry"
      || (entity.kind === "marker" && Boolean(category) && (category.tracked !== false || Boolean(category.list)));
  }

  function back() {
    const state = store.get();
    if (cameFromList(state)) return button("back", t("Back to list"), () => backToList(ctx), { class: "link sheet-back" });
    return cameFromArea(state)
      ? button("back", t("Back to what's here"), () => backToArea(ctx), { class: "link sheet-back" }) : null;
  }

  // Where a link leads, said by its domain.
  function siteOf(url) {
    const { hostname, pathname } = new URL(url, location.href);
    const host = hostname.replace(/^(www|m)\./, "");
    if (host === "youtube.com" || host === "youtu.be") {
      return host === "youtu.be" || /^\/(watch|shorts|embed|live)\b/.test(pathname) ? t("Video on YouTube") : "YouTube";
    }
    return host === "reddead.fandom.com" ? "Red Dead Wiki" : host;
  }

  // Filled by the editing front; kept across redraws so what it puts there stays.
  const tools = () => el("div", { class: "sheet-tools", "data-section": "tools", "data-keep": "tools" });

  function head(entity, marker) {
    const status = !markable(entity, marker) ? null : entity.done ? t("done") : t("missing");
    const source = entity.done && entity.source
      ? { save: t("marked by the save"), steam: t("marked by Steam") }[entity.source] ?? t("marked by hand") : null;
    const art = entity.icon ? el("img", { class: "sheet-art", src: entity.icon, alt: "" }) : null;
    return el("header", { "data-section": "head" },
      back(),
      art,
      el("div", {},
        el("h2", { tabindex: "-1" }, entity.secret ? t("Hidden entry") : entity.name),
        el("p", { class: "muted" }, [entity.group, status, source].filter(Boolean).join(" · "))),
      button("close", "×", () => ctx.closePanel(), { class: "close", "aria-label": t("Close"), title: t("Close") }));
  }

  function actions(entity, marker) {
    const key = entity.kind === "marker" ? marker.doneKey : entity.key;
    const locked = Boolean(entity.need?.met);
    return section("actions", null,
      mapButton("map", onMap(entity, marker?.key), "btn main"),
      markable(entity, marker) ? button("mark", locked ? t("Done") : entity.done ? t("Mark as not done") : t("Mark as done"),
        () => ctx.markDone(key, !entity.done), { disabled: locked }) : null);
  }

  // The hunting spot that was clicked, as the map hands it over (a hit of nearestWherePoint).
  function spotDetails(hit) {
    if (!hit) return null;
    const time = hit.point ? wherePointTime(hit.point) : null;
    const habitat = wherePopupHabitat(hit);
    const note = hit.layer?.note;
    return el("div", { class: "sheet-spot" },
      para(hit.group?.name),
      time ? el("p", {}, time.start === 0 && time.end === 0
        ? t("Any time") : t("Hours: {start}h–{end}h", { start: time.start, end: time.end })) : null,
      habitat ? el("p", {}, habitat.label
        ? t("Habitat area: {group} in general", { group: habitat.label }) : t("Habitat area")) : null,
      habitat?.source ? el("p", { class: "muted" }, t("Source: {source}", { source: habitat.source })) : null,
      para(note, "muted"));
  }

  function commonRegions() {
    const { areas, areasError } = store.get();
    if (spots?.failed) return para(t("Could not load the spots."), "muted");
    if (areasError) return para(t("Could not load the regions."), "muted");
    if (!spots?.data || !areas) return null;
    const { data } = spots;
    const dots = whereDots(data, new Set(), []).map((d) => d.point);
    const counts = new Map();
    for (const point of dots.length ? dots : data.areas ?? []) {
      const region = whereRegionAt(point, areas.regions);
      if (region) counts.set(region, (counts.get(region) ?? 0) + 1);
    }
    const names = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([region]) => text(region.name));
    return names.length ? para(t("Most common in {places}.", { places: listed(names) })) : null;
  }

  function nearest(from) {
    const { view, found, language } = store.get();
    const category = new Map(view.categories.map((c) => [c.id, c]));
    const scale = view.maps.find((m) => m.id === from.map)?.metres_per_unit;
    const distance = (m) => Math.hypot(m.lat - from.lat, m.lng - from.lng);
    const near = view.markers
      .filter((m) => m.map === from.map && m.key !== from.key && m.doneKey !== from.doneKey && !found.has(m.doneKey)
        && (category.get(m.category)?.tracked !== false || category.get(m.category)?.list))
      .sort((a, b) => distance(a) - distance(b))
      .slice(0, NEAREST);
    if (!near.length) return null;
    return el("div", {}, el("h4", {}, t("Closest to here")), el("ul", {}, near.map((m) => line(
      `near:${m.key}`, m.name, category.get(m.category)?.name,
      [scale ? `${(distance(m) * scale / 1000).toLocaleString(language || "en", { maximumFractionDigits: 1, minimumFractionDigits: 1 })} km` : null,
        distance(m) < 1e-6 ? t("here") : bearing(m.lat - from.lat, m.lng - from.lng)].filter(Boolean).join(" "),
      () => ctx.focusMarker(m.key)))));
  }

  function materials(entity) {
    const { guides, guidesError, delivered, found, inventory, view } = store.get();
    const ref = refOf(entity);
    const ingredients = entity.guide?.ingredients ?? [];
    if (!guides) {
      const [checklist, ...id] = ref.split("/");
      const guided = view.checklists.find((c) => c.id === checklist)?.guided?.includes(id.join("/"));
      return guidesError && guided ? section("materials", t("Materials"), para(t("Could not load the recipes."), "muted")) : null;
    }
    if (!ingredients.length) return null;
    const itemKey = entity.key;
    const group = groupOf(ref);
    const holdings = inventory?.holdings;
    const effective = guideWithSave(group, delivered, found, holdings);
    const fromSave = guideWithSave(group, {}, found, holdings);
    const rows = ingredients.map((ing) => {
      const qty = ing.qty ?? 1;
      const given = guideDeliveredCount(effective, itemKey, ing.id, qty);
      const saved = guideDeliveredCount(fromSave, itemKey, ing.id, qty);
      const have = ing.save && inventory?.imported ? ctx.entities.held(ing.save, itemKey) : null;
      const focus = `delivered:${itemKey}:${ing.id}`;
      const set = (count) => ctx.setDelivered(itemKey, ing.id, count, qty);
      const control = qty === 1
        ? el("input", {
          type: "checkbox", "data-focus": focus, checked: given === 1, disabled: saved === 1,
          "aria-label": `${t("Delivered")}: ${ing.name}`, onchange: (e) => set(e.target.checked ? 1 : 0),
        })
        : el("input", {
          type: "number", "data-focus": focus, min: saved, max: qty, step: 1, value: given,
          "aria-label": `${t("Delivered")}: ${ing.name}`, onchange: (e) => {
            const count = Math.min(qty, Math.max(saved, Math.trunc(Number(e.target.value)) || 0));
            e.target.value = count;
            set(count > saved ? count : 0); // what the save shows is not a mark by hand
          },
        });
      const where = ing.where ? entityOf(`${ing.where.checklist}/${ing.where.item}`) : null;
      const go = onMap(where);
      return el("li", { class: "sheet-ingredient", "data-ingredient": ing.id },
        el("div", {},
          el("span", {}, guideLabel(ing)),
          el("span", { class: "muted" }, [
            have === null ? null : t("You have {n}", { n: have }), t("need {n}", { n: qty }),
            saved ? t("From your save: {count}", { count: saved }) : null,
          ].filter(Boolean).join(" · ")),
          ing.save && inventory?.imported
            ? el("span", { class: "muted" }, placesBeside(ing.save, have) || t("Not in your inventory")) : null),
        // A box is ticked; a count says out of how many.
        el("label", {}, qty === 1
          ? [control, t("Delivered")] : [`${t("Delivered")}:`, control, t("of {total}", { total: qty })]),
        go ? button(`where:${ing.id}`, t("Where to find: {name}", { name: where.name }), go, { class: "link" }) : null);
    });
    return section("materials", t("Materials"), el("ul", {}, rows), groupSum(group, effective, itemKey));
  }

  function groupSum(group, effective, itemKey) {
    if (!group?.items.some((m) => m.entry?.ingredients?.length)) return null;
    const needs = guideGroupNeeds(group, effective, store.get().found);
    // A member in a closed section has no entity and is not named.
    const members = needs.items.map((member) => ({ ...member, entity: entityOf(member.key) })).filter((m) => m.entity);
    const left = (member) => {
      if (member.done) return t("done");
      if (member.missing === null) return null;
      return member.missing === 0 ? t("Ready") : member.left.map((x) => `${guideLabel(x)} ×${x.missing}`).join(" · ");
    };
    // Only a deposit (a satchel) is filled material by material; other groups would bury the piece.
    return fold("group", t("Still needed · {group} · materials: {n}", { group: group.title, n: needs.materials.length }),
      Boolean(group.deposit), "sheet-group",
      para(group.note, "muted"),
      needs.materials.length
        ? el("ul", {}, needs.materials.map((m) => line(null, guideLabel(m), null, `×${m.missing}`)))
        : para(t("Nothing left.")),
      needs.next?.key === itemKey ? para(t("This is the next one to do."), "muted") : null,
      fold("members", t("{group} · pieces: {n}", { group: group.title, n: members.length }), members.filter((m) => !m.done).length > 1, "sheet-members",
        el("ul", {}, members.map((m) => line(
          `member:${m.key}`, m.entity.secret ? t("Hidden entry") : m.entity.name, left(m),
          needs.next?.key === m.key ? t("Next") : null,
          m.key === itemKey ? null : (e) => ctx.openPanel({ type: "entry", key: m.key }, e.currentTarget))))));
  }

  function holding(entity) {
    const { inventory, inventoryError } = store.get();
    const ref = refOf(entity);
    if (inventoryError && (entity.guide || entity.located)) return para(t("Could not load your bag."), "muted");
    const rows = [];
    const add = (row, qty, label) => rows.push(line(null, label ?? text(row.name), null,
      row.money ? dollars(qty, store.get().language) : String(qty)));
    if (entity.item) {
      const held = guideHeld(inventory?.holdings, inventory?.places, entity.item.id);
      for (const { place, qty } of held) add(entity.item, qty, text(inventory.places?.[place]) || t("Elsewhere"));
      if (!held.length) add(entity.item, entity.item.qty);
    } else if (entity.kind === "entry") {
      // What was hunted here and is in the bag.
      const hunted = new Map(); // item code -> row, the same code can sit in two groups
      for (const row of (inventory?.groups ?? []).flatMap((g) => g.rows)) {
        if (!row.where || `${row.where.checklist}/${row.where.item}` !== ref) continue;
        hunted.set(row.id, { ...row, qty: (hunted.get(row.id)?.qty ?? 0) + row.qty });
      }
      for (const row of hunted.values()) {
        rows.push(line(null, text(row.name), placesBeside(row.id, row.qty) || null, String(row.qty)));
      }
    }
    return [
      entity.owned && entity.kind === "entry" ? para(t("You already have it."), "sheet-owned") : null,
      rows.length ? el("ul", {}, rows) : null,
    ];
  }

  function usedIn(entity) {
    const open = entity.uses.filter((u) => !u.done);
    const done = entity.uses.filter((u) => u.done);
    const detail = (use) => [use.maker, use.set].filter(Boolean).join(" · ") || null;
    return [
      open.length ? el("ul", {}, open.map((use) => line(
        `use:${use.key ?? use.name}`, use.name, detail(use), use.qty > 1 ? `${use.qty}×` : null,
        use.key ? (e) => ctx.openPanel({ type: "entry", key: use.key }, e.currentTarget) : null))) : null,
      done.length ? fold("done-uses", done.length === 1 ? t("1 already done.") : t("{n} already done.", { n: done.length }), false, "muted",
        el("p", {}, done.map((use) => use.name).join(" · "))) : null,
    ];
  }

  const focusOn = (focus) => sheet.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });

  function noteSection(entity, marker) {
    if (entity.secret || entity.kind === "item") return null;
    const key = entity.kind === "marker" ? marker.doneKey : entity.key;
    if (!editing) {
      return section("note", t("Your note"), para(entity.note, "sheet-text"),
        button(`note:${key}`, entity.note ? t("Edit note") : t("Add a note"), () => { editing = true; render(); focusOn("note-text"); },
          { class: "link" }),
        entity.note ? button(`note-remove:${key}`, t("Remove note"), async () => {
          const at = shown;
          const ok = await ctx.saveNote(key, "");
          if (ok && shown === at) focusOn(`note:${key}`);
        }, { class: "link" }) : null);
    }
    const stop = () => { editing = false; draft = null; render(); focusOn(`note:${key}`); };
    const area = el("textarea", { rows: 3, maxlength: 2000, "aria-label": t("Your note"), "data-focus": "note-text" });
    area.value = entity.note ?? "";
    // A redraw keeps the first box on screen, so only that one is the draft.
    if (!sheet.querySelector('[data-keep="editing"]')) draft = area;
    const status = el("p", { class: "muted", role: "status" });
    const save = async () => {
      const at = shown;
      status.textContent = t("Saving…");
      const ok = await ctx.saveNote(key, area.value);
      if (shown !== at) return;
      if (ok) stop(); else status.textContent = "";
    };
    area.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) save();
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); stop(); }
    });
    const node = section("note", t("Your note"), area,
      button("note-save", t("Save"), save), button("note-cancel", t("Cancel"), stop), status);
    node.setAttribute("data-keep", "editing");
    return node;
  }

  // Every section with something to say, in the order of the design.
  function build(panel) {
    const entity = entityOf(panel.key);
    if (!entity) {
      return [el("header", { "data-section": "head" }, el("div", {}, el("p", {}, t("This is not available yet."))),
        button("close", "×", () => ctx.closePanel(), { class: "close", "aria-label": t("Close") }))];
    }
    const { view } = store.get();
    const marker = view.markers.find((m) => m.key === (panel.type === "point" ? panel.key
      : entity.kind === "marker" ? entity.markers[0] : null));
    const top = [head(entity, marker), tools(), actions(entity, marker)];
    if (entity.secret) return top;
    const guide = revealed(entity, entity.guide ?? {}, view);
    const row = entity.item ?? {};
    const rowWhere = entity.kind === "item" && row.where ? entityOf(`${row.where.checklist}/${row.where.item}`) : null;
    const category = view.categories.find((c) => c.id === (marker?.category));
    // What is said only on the pin an entry implies belongs to the entry too.
    const pin = entity.point ? view.markers.find((m) => m.key === entity.point) : null;
    const links = [...new Set([...entity.links, ...(marker?.links ?? []), ...(pin?.links ?? [])])].map(safeUrl).filter(Boolean)
      .map((url, i, all) => {
        const site = siteOf(url);
        const same = all.filter((other) => siteOf(other) === site);
        return el("li", {}, el("a", { class: "link", href: url, target: "_blank", rel: "noopener noreferrer" },
          same.length > 1 ? `${site} (${same.indexOf(url) + 1})` : site));
      });
    for (const source of guide.sources ?? []) {
      const url = safeUrl(source.url);
      if (url) links.push(el("li", {}, el("a", { class: "link", href: url, target: "_blank", rel: "noopener noreferrer" },
        source.label || new URL(url).hostname)));
    }
    const pinNotes = panel.type === "point" ? []
      : entity.markers.map((key) => view.markers.find((m) => m.key === key)?.notes);
    const notes = [...new Set([marker?.notes, entity.notes, pin?.notes, ...pinNotes, row.about && text(row.about), category?.description])];

    const { mission } = entity;
    return [
      ...top,
      section("mission", t("Mission"), para(mission?.chapter), para(mission?.type && t("Type: {type}", { type: mission.type })),
        para(mission && entity.place?.giver && t("Given by: {name}", { name: entity.place.giver }))),
      placeOf(entity),
      unlockedBy(entity),
      unlockedFrom(entity),
      section("where", t("Where"), spotDetails(panel.point), entity.located ? commonRegions() : null,
        rowWhere ? mapButton("row-where", onMap(rowWhere)) : null, marker ? nearest(marker) : null),
      entity.kind === "entry" ? materials(entity) : null,
      section("have", t("What you have"), holding(entity), para(row.note, "sheet-warning")),
      section("uses", t("Used in"), usedIn(entity)),
      section("how", t("How to get it"),
        guide.confirmed === false ? para([t("Not confirmed"), guide.conflict].filter(Boolean).join(" — "), "sheet-warning") : null,
        para(guide.how), list(guide.places), laterLine(guide, "how", "places")),
      section("needs", t("Requirements"),
        entity.need ? para(t("{done} of {total}", { done: entity.need.have, total: entity.need.want })) : null,
        saidAbove(entity, guide.unlock) ? null : list(guide.unlock), laterLine(guide, "unlock")),
      section("when", t("When"),
        guide.available ? [el("h4", {}, t("Available")), para(guide.available)] : null,
        guide.missable ? [el("h4", {}, t("Can be missed")), para(guide.missable, "sheet-warning")] : null,
        laterLine(guide, "available", "missable")),
      section("effect", t("Effect"), para(guide.effect)),
      section("price", t("Price"), para(guide.price), para(row.value)),
      section("about", t("About"),
        marker && marker.name !== entity.name ? para(marker.name) : null,
        notes.filter(Boolean).map((n) => para(n, "sheet-text")),
        guide.confirmed !== false ? para(guide.conflict) : null),
      section("links", t("Links"), links.length ? el("ul", { class: "sheet-list" }, links) : null,
        guide.source ? para(t("Source: {source}", { source: guide.source }), "muted") : null),
      noteSection(entity, marker),
    ];
  }

  // Only the sections that changed are replaced, so an edit in progress and the focus stay.
  function patch(wanted) {
    const focused = sheet.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    const old = new Map([...sheet.children].map((node) => [node.dataset.section, node]));
    const next = wanted.filter(Boolean).map((node) => {
      const was = old.get(node.dataset.section);
      const same = was && (node.dataset.keep ? was.dataset.keep === node.dataset.keep : was.outerHTML === node.outerHTML);
      return same ? was : node;
    });
    for (const node of [...sheet.children]) if (!next.includes(node)) node.remove();
    next.forEach((node, i) => { if (sheet.children[i] !== node) sheet.insertBefore(node, sheet.children[i] ?? null); });
    if (focused && !sheet.contains(document.activeElement)) {
      sheet.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
  }

  async function loadSpots(panel, at) {
    const entity = entityOf(panel.key);
    if (!entity?.located || entity.secret) return;
    let answer;
    try {
      const path = refOf(entity).split("/").map(encodeURIComponent).join("/");
      answer = { data: await ctx.api("GET", `${ctx.modeUrl()}/locations/${path}`) };
    } catch (err) {
      console.warn("Could not load the spots", err);
      answer = { failed: true };
    }
    if (shown !== at) return;
    spots = answer;
    render();
  }

  function render() {
    const { panel } = store.get();
    root.hidden = !panel;
    const at = identity(panel);
    sheet.hidden = !at;
    const changed = at !== shown;
    const followed = changed && sheet.contains(document.activeElement);
    if (changed) {
      shown = at;
      spots = null;
      editing = false;
      draft = null;
      opened.clear();
      sheet.replaceChildren();
    }
    if (!at) return;
    patch(build(panel));
    if (changed) {
      root.scrollTop = 0;
      if (followed) focusOn("close");
      loadSpots(panel, at);
    }
  }

  // Every way to another sheet goes through ctx, so a typed note is asked about here.
  const typed = () => {
    if (!editing || !draft) return false;
    return draft.value !== (entityOf(store.get().panel?.key)?.note ?? "");
  };
  const mayLeave = (next) => identity(next) === shown || !typed()
    || confirm(t("Discard what you typed?"));
  const { openPanel, closePanel } = ctx;
  ctx.openPanel = (panel, trigger) => (mayLeave(panel) ? openPanel(panel, trigger) : false);
  ctx.closePanel = () => (mayLeave(null) ? closePanel() : false);

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || !shown || document.querySelector("dialog[open]")) return;
    ctx.closePanel();
  });
  store.subscribe(["panel", "view", "found", "delivered", "notes", "inventory", "inventoryError", "guides",
    "guidesError", "areas", "areasError", "sources", "summary", "places", "unlocks"], render);
  render();
}
