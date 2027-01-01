// The save file: its state in the header, the panel behind it, and a save dropped on the page.
import { askSignIn, send } from "./api.js";
import { el } from "./dom.js";
import { t, tMessage } from "./legacy.js";

// A dialog that gives the focus back to who opened it.
export function dialog(id, title) {
  let opener = null;
  const close = el("button", { type: "button", class: "close", "aria-label": t("Close"), onclick: () => box.close() }, "×");
  const body = el("div", { class: "dialog-body" });
  const box = el("dialog", { id, class: "sheet", "aria-labelledby": `${id}-title`, onclose: () => opener?.focus() },
    el("div", { class: "dialog-head" }, el("h2", { id: `${id}-title` }, title), close), body);
  box.addEventListener("click", (e) => { if (e.target === box) box.close(); }); // the backdrop
  document.getElementById("dialogs").append(box);
  const open = (trigger) => {
    if (box.open) return;
    opener = trigger || null;
    box.showModal();
  };
  return { box, body, open };
}

// What a save import or Steam sync ticked, by checklist or map category; null when nothing shows.
export function tickedList(ctx, keys, box, trigger) {
  const { view } = ctx.store.get();
  const wanted = new Set(keys || []);
  if (!wanted.size) return null;
  const groups = new Map();
  const add = (label, name, go) => {
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(el("li", {}, el("button", { type: "button", class: "link", onclick: () => { box.close(); go(); } }, name)));
  };
  for (const list of view.checklists) {
    for (const item of list.sections.flatMap((s) => (s.hidden ? [] : s.items))) {
      if (wanted.has(item.key) && item.name !== undefined) {
        add(list.name, item.name, () => ctx.openPanel({ type: "entry", key: item.key }, trigger));
      }
    }
  }
  for (const marker of view.markers) {
    if (!wanted.has(marker.key)) continue;
    const category = view.categories.find((c) => c.id === marker.category);
    add(category?.name ?? marker.category, marker.name, () => ctx.focusMarker(marker.key));
  }
  if (!groups.size) return null;
  return el("details", { class: "ticked" },
    el("summary", {}, t("Show what was ticked ({n})", { n: keys.length })),
    [...groups].map(([label, entries]) => el("div", {}, el("h3", {}, `${label} (${entries.length})`), el("ul", {}, entries))));
}

// The database name the first interface used, so a save picked there is still offered.
const HANDLES = "handles";

function handleStore(mode, use) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("cairn", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(HANDLES);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(HANDLES, mode);
      const req = use(tx.objectStore(HANDLES));
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

export function mount(root, ctx) {
  const { box, body, open } = dialog("save-dialog", t("Save file"));
  let reading = false;
  let error = null; // () => the text of what went wrong here
  let nothingNew = false;
  let handle = null;
  let me = null;

  // The header rewrites the text of #save-status, so the button goes around it.
  const warning = el("span", { class: "save-warning", hidden: true }, t("needs attention"));
  const button = el("button", { type: "button", id: "save-button", hidden: true, onclick: () => show(button) });
  root.replaceWith(button);
  button.append(warning, root, el("span", { class: "save-label" }, t("Save file")));

  // One per person and mode, so two people sharing a browser never import each other's save.
  const handleKey = () => `${ctx.store.get().config.email || me?.steam_id || ""}:${ctx.store.get().ref}`;

  const file = el("input", { type: "file", hidden: true, "aria-label": t("Save file"), onchange: (e) => {
    const chosen = e.target.files[0];
    e.target.value = "";
    if (chosen) upload(chosen);
  } });
  const again = el("button", { type: "button", class: "btn main", hidden: true, onclick: updateFromSaved });
  const browse = el("button", { type: "button", class: "btn", onclick: pick });
  const status = el("p", { role: "status" });
  const ticked = el("div");
  const drop = el("p", { class: "muted" }, t("Or drop a save anywhere on the page."));
  const dates = el("div", { class: "muted" });
  body.append(file, el("div", { class: "actions" }, again, browse), dates, status, ticked, drop);

  function render() {
    const { save, language } = ctx.store.get();
    button.hidden = !save?.available;
    if (!save?.available) return;
    const problem = save.problem;
    warning.hidden = !(problem || error);
    const last = save.last_import;
    const when = (at) => new Date(at).toLocaleString(language || undefined, { dateStyle: "medium", timeStyle: "short" });
    const saved = ctx.store.get().inventory?.saved_at;
    dates.replaceChildren(...[
      saved && t("Saved by the game: {date}", { date: when(saved) }),
      last?.at && t("Read by Cairn: {date}", { date: when(last.at) }),
    ].filter(Boolean).map((line) => el("div", {}, line)));
    const record = problem
      ? t("Save import isn't set up yet: {problem}", { problem: tMessage(problem) })
      : last ? t("Last import {when}: {found} done in the save, {added} newly ticked.", {
        when: new Date(last.at).toLocaleString(language === "en" ? undefined : language), found: last.found, added: last.added,
      })
      : t("Pick your save file to tick off what it shows as done. Nothing is ever unticked.");
    status.textContent = reading ? t("Reading the save…")
      : error ? error() : nothingNew ? `${record} ${t("Nothing new.")}` : record;
    status.className = !reading && (problem || error) ? "error" : "";
    again.hidden = !handle || Boolean(problem);
    if (handle) again.textContent = t("Update from {name}", { name: handle.name });
    browse.hidden = drop.hidden = Boolean(problem);
    browse.textContent = again.hidden ? t("Upload save file…") : t("Choose another file…");
    browse.classList.toggle("main", again.hidden);
  }

  function renderTicked() {
    const keys = ctx.store.get().save?.last_import?.ticked;
    const list = tickedList(ctx, keys, box, button);
    ticked.replaceChildren(...(list ? [list] : []));
  }

  function fail(text) {
    reading = false;
    error = text;
    render();
  }

  // Imports a save; true when it worked.
  async function upload(chosen) {
    open(button); // a save can be dropped with the panel closed
    reading = true;
    error = null;
    render();
    try {
      const tz = new Date().getTimezoneOffset();
      const res = await send(`${ctx.modeUrl()}/sync/save?name=${encodeURIComponent(chosen.name)}&tz=${tz}`, {
        method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Save-Name": chosen.name }, body: chosen,
      });
      if (res.status === 401) askSignIn();
      if (res.status === 401) throw new Error(t("Please sign in."));
      const r = await res.json();
      if (!res.ok) throw new Error(typeof r.detail === "string" ? r.detail : res.statusText);
      // From here the save is in: failing to redraw is not a failed import.
      try {
        await ctx.reload();
      } catch (err) {
        fail(() => t("The save was imported, but the page could not be refreshed: {error}", { error: tMessage(err.message) }));
        return true;
      }
      reading = false;
      nothingNew = !r.added.length;
      render();
      return true;
    } catch (err) {
      fail(() => t("Import failed: {error}", { error: tMessage(err.message) }));
      return false;
    }
  }

  async function pick() {
    if (!window.showOpenFilePicker) { file.click(); return; }
    let picked;
    try {
      [picked] = await window.showOpenFilePicker({ id: "cairn-save" });
    } catch (err) {
      if (err.name !== "AbortError") file.click(); // AbortError: the player cancelled
      return;
    }
    // Remembered only once it imported, so a wrong file never takes the save's place.
    const key = handleKey();
    if (!await upload(await picked.getFile())) return;
    try {
      await handleStore("readwrite", (s) => s.put(picked, key));
    } catch (_) { return; /* storage unavailable: it's picked again next time */ }
    handle = picked;
    render();
  }

  async function updateFromSaved() {
    let chosen;
    try {
      if (await handle.requestPermission({ mode: "read" }) !== "granted") {
        fail(() => t("The browser wasn't allowed to read the save. Press the button again and allow it."));
        return;
      }
      chosen = await handle.getFile();
    } catch (_) {
      fail(() => t("Couldn't read {name}. It may have been moved: choose the file again.", { name: handle.name }));
      return;
    }
    await upload(chosen);
  }

  async function loadHandle() {
    if (!window.showOpenFilePicker) return;
    try {
      if (ctx.store.get().config.auth === "steam") me = await ctx.api("GET", "/auth/me");
      handle = await handleStore("readonly", (s) => s.get(handleKey())) || null;
    } catch (_) { return; /* storage unavailable: picking still works */ }
    render();
  }

  function show(trigger) {
    renderTicked();
    render();
    open(trigger);
  }

  // Dropping a file anywhere on the page imports it as a save, when this mode reads saves.
  const takes = (e) => {
    const { save } = ctx.store.get();
    return save?.available && !save.problem && e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  };
  let depth = 0;
  document.addEventListener("dragenter", (e) => {
    if (!takes(e)) return;
    depth++;
    document.body.classList.add("dropping");
  });
  document.addEventListener("dragleave", () => {
    if (depth && !--depth) document.body.classList.remove("dropping");
  });
  document.addEventListener("dragover", (e) => {
    if (!takes(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  document.addEventListener("drop", (e) => {
    depth = 0;
    document.body.classList.remove("dropping");
    if (!takes(e)) return;
    e.preventDefault();
    const chosen = e.dataTransfer.files[0];
    if (chosen) { renderTicked(); upload(chosen); }
  });

  // A new record (import, reset, restore) outdates what was said about the one before.
  ctx.store.subscribe(["save"], () => { error = null; nothingNew = false; });
  ctx.store.subscribe(["save", "view", "inventory"], () => { render(); renderTicked(); });
  ctx.provide("openSave", () => show(document.activeElement));
  render();
  loadHandle();
}
