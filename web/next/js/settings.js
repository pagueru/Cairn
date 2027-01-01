// Settings: the gear in the header and its dialog.
import { askSignIn, send } from "./api.js";
import { el, safeUrl } from "./dom.js";
import { t, THEMES, THEME_KEY, savedTheme, tMessage } from "./legacy.js";
import { dialog, tickedList } from "./save.js";

const languageName = (code) => {
  try {
    return new Intl.DisplayNames([code], { type: "language" }).of(code) || code;
  } catch (_) { return code; }
};

const GEAR = "M19.4 13a7.5 7.5 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-1.7-1L15 3.5h-4l-.4 2.5a7.5 7.5 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.6a7.5 7.5 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 1.7-1l2.4 1 2-3.4zM13 15a3 3 0 1 1 0-6 3 3 0 0 1 0 6z";

function gear() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "1 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", GEAR);
  path.setAttribute("fill-rule", "evenodd");
  svg.append(path);
  return svg;
}

const section = (title, ...children) => el("section", {}, el("h3", {}, title), ...children);
const field = (label, control) => el("label", { class: "field" }, label, control);
const note = () => el("p", { role: "status" });

function say(node, text, error = false) {
  node.textContent = text;
  node.className = error ? "error" : "";
}

// The browser's own offer to install, kept for the button. Listened for from the start: it can
// come before the dialog is built.
let offered = null;
let onOffer = () => {};
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); offered = e; onOffer(); });

export function mount(root, ctx) {
  const { box, body, open } = dialog("settings-dialog", t("Settings"));
  const when = (at) => {
    const { language } = ctx.store.get();
    return new Date(at).toLocaleString(language === "en" ? undefined : language);
  };
  root.replaceChildren(el("button", {
    type: "button", class: "gear", "aria-label": t("Settings"), title: t("Settings"),
    onclick: (e) => { render(); loadOnce(); open(e.currentTarget); },
  }, gear()));

  // ---------- story and look ----------

  const chapterLabel = el("span");
  const chapter = el("select", { onchange: async () => {
    const { view, reveal } = ctx.store.get();
    const index = (id) => view.levels.findIndex((level) => level.id === id);
    const target = chapter.value;
    if (index(target) > index(reveal)
        && !confirm(t("Reveal everything up to {level}? This may show story spoilers.", { level: view.levels[index(target)].name }))) {
      chapter.value = reveal;
      return;
    }
    if (!await ctx.setReveal(target)) chapter.value = ctx.store.get().reveal;
  } });
  const chapterField = field(chapterLabel, chapter);
  const closedSwitch = el("span", { class: "switch", "aria-hidden": "true" });
  const closed = el("button", { type: "button", role: "switch", class: "field",
    onclick: () => ctx.store.set({ hideLater: !ctx.store.get().hideLater }) },
    el("span", {}, t("Hide regions not open yet")), closedSwitch);
  const theme = el("select", { onchange: () => {
    try {
      if (theme.value) localStorage.setItem(THEME_KEY, theme.value); else localStorage.removeItem(THEME_KEY);
    } catch (_) { /* storage unavailable: nothing to apply */ }
    ctx.applyLook();
  } }, el("option", { value: "" }, t("The game's colours")),
  Object.entries(THEMES).map(([id, { name }]) => el("option", { value: id }, t(name))));
  const language = el("select", { onchange: () => {
    try { localStorage.setItem("cairn:lang", language.value); } catch (_) { /* storage unavailable */ }
    location.reload();
  } });
  const languageField = field(t("Language"), language);
  languageField.hidden = true;

  // ---------- Steam ----------

  let steamId = null;
  const steamNote = note();
  const steamLast = note();
  const steamTicked = el("div");
  let shownTicked = [];
  const steamInput = el("input", { type: "text", inputmode: "numeric", placeholder: "SteamID64 (7656119…)", "aria-label": "SteamID64" });
  const link = el("button", { type: "button", class: "btn", onclick: async () => {
    try {
      steamId = (await ctx.api("PUT", "/api/profile", { steam_id: steamInput.value.trim() || null })).steam_id;
      say(steamNote, "");
      render();
    } catch (err) {
      say(steamNote, tMessage(err.message), true);
    }
  } });
  const sync = el("button", { type: "button", class: "btn main", onclick: async () => {
    sync.disabled = true;
    say(steamNote, t("Syncing…"));
    try {
      const r = await ctx.api("POST", `${ctx.modeUrl()}/sync/steam`);
      await ctx.reload();
      say(steamNote, r.added.length ? "" : t("Nothing new."));
    } catch (err) {
      say(steamNote, t("Sync failed: {error}", { error: tMessage(err.message) }), true);
    }
    render();
  } }, t("Sync now"));
  const steamRow = el("div", { class: "actions" }, steamInput, link);
  const steamOwn = el("p", { class: "muted" }, t("Syncing achievements for your account."));
  const steamUnset = el("p", { class: "muted" }, t("Steam sync is not set up on the server. Set STEAM_API_KEY in its environment."));
  const steamControls = el("div", {}, steamRow, steamOwn, el("div", { class: "actions" }, sync), steamLast, steamTicked, steamNote);
  const steam = section("Steam", steamUnset, steamControls);

  // ---------- backup ----------

  const backupNote = note();
  const csv = el("a", { class: "link" }, t("Export this mode as a spreadsheet (CSV)"));
  const backupFile = el("input", { type: "file", accept: ".json,application/json", hidden: true, "aria-label": t("Backup file"),
    onchange: async () => {
      const file = backupFile.files[0];
      backupFile.value = "";
      if (!file) return;
      say(backupNote, t("Restoring…"));
      try {
        const res = await send("/api/backup", { method: "POST", headers: { "Content-Type": "application/json" }, body: file });
        if (res.status === 401) askSignIn();
        if (res.status === 401) throw new Error(t("Please sign in."));
        const r = await res.json();
        if (!res.ok) throw new Error(typeof r.detail === "string" ? r.detail : res.statusText);
        await ctx.reload();
        const n = r.added.done;
        const already = r.in_file - n;
        say(backupNote, n ? (n === 1
          ? t("Restored {n} done entry across your games ({already} were already done).", { n, already })
          : t("Restored {n} done entries across your games ({already} were already done).", { n, already }))
          : !r.added.delivered ? t("Nothing new: all {n} done entries in the backup are already done here.", { n: r.in_file })
          : r.added.delivered === 1 ? t("Updated {n} delivered count.", { n: 1 })
          : t("Updated {n} delivered counts.", { n: r.added.delivered }));
      } catch (err) {
        say(backupNote, t("Restore failed: {error}", { error: tMessage(err.message) }), true);
      }
    } });
  const backup = section(t("Backup"),
    el("div", { class: "actions" },
      el("a", { class: "btn", href: "/api/backup", download: true, title: t("All your progress, every game, as a file you can restore") }, t("Download backup")),
      el("button", { type: "button", class: "btn", title: t("Add a backup's progress to yours; nothing is removed"), onclick: () => backupFile.click() }, t("Restore…"))),
    el("p", {}, csv), backupFile, backupNote);

  // ---------- app, account, sources, reset ----------

  const install = el("button", { type: "button", class: "btn", onclick: async () => {
    if (!offered) return;
    offered.prompt();
    await offered.userChoice;
    offered = null;
    app.hidden = true;
  } }, t("Install Cairn as an app"));
  const app = el("section", {}, install);
  app.hidden = !offered;
  onOffer = () => { app.hidden = false; };
  window.addEventListener("appinstalled", () => { app.hidden = true; offered = null; });

  const email = el("span");
  const account = section(t("Account"), el("div", { class: "field" }, email,
    el("a", { class: "btn", href: "/cdn-cgi/access/logout", title: t("Signs you out of every service behind the same Cloudflare Access") }, t("Sign out"))));

  const sourceList = el("ul");
  const sources = section(t("Sources"), sourceList);

  const resetNote = note();
  const reset = el("button", { type: "button", class: "btn danger", onclick: async () => {
    const { view } = ctx.store.get();
    const mode = [view.game.name, view.name].filter(Boolean).join(" · ");
    if (!confirm(t("Reset all progress for {mode}?", { mode }))) return;
    try {
      await ctx.api("DELETE", `${ctx.modeUrl()}/progress`);
      await ctx.reload();
      say(resetNote, "");
    } catch (err) {
      say(resetNote, t("Could not save: {error}", { error: tMessage(err.message) }), true);
    }
  } }, t("Reset progress"));

  body.append(
    section(t("Story and appearance"), chapterField, closed, el("div", { id: "settings-edit" }), field(t("Theme"), theme), languageField),
    steam, backup, app, account, sources,
    el("section", { class: "reset" }, reset, resetNote),
  );

  function render() {
    const state = ctx.store.get();
    const { view, config } = state;
    chapterField.hidden = !view.levels.length;
    chapterLabel.textContent = view.spoilerLabel
      ? t("Revealed up to ({label})", { label: view.spoilerLabel }) : t("Revealed up to");
    chapter.replaceChildren(...view.levels.map((level) => el("option", { value: level.id }, level.name)));
    chapter.value = state.reveal;
    closed.hidden = !view.levels.length;
    closed.setAttribute("aria-checked", String(state.hideLater));
    theme.value = savedTheme() || "";

    steam.hidden = !state.steam?.available;
    steamUnset.hidden = Boolean(config.steam);
    steamControls.hidden = !config.steam;
    const signedIn = config.auth === "steam";
    steamRow.hidden = signedIn;
    steamOwn.hidden = !signedIn;
    link.textContent = steamId ? t("Update") : t("Link");
    sync.disabled = !steamId && !signedIn;
    const last = state.steam?.last_sync;
    steamLast.textContent = last
      ? t("Last sync {when}: {unlocked} unlocked, {added} newly ticked.", { when: when(last.at), unlocked: last.unlocked, added: last.added })
      : t("Not synced yet.");
    // Rebuilt only for another sync or view, so an open list stays open.
    if (shownTicked[0] !== last || shownTicked[1] !== view) {
      shownTicked = [last, view];
      const list = tickedList(ctx, last?.ticked, box, root.firstElementChild);
      steamTicked.replaceChildren(...(list ? [list] : []));
    }

    const lang = state.language && state.language !== "en" ? `?lang=${encodeURIComponent(state.language)}` : "";
    csv.href = `${ctx.modeUrl()}/export.csv${lang}`;
    account.hidden = !config.email;
    email.textContent = config.email || "";

    sources.hidden = !view.sources?.length;
    sourceList.replaceChildren(...(view.sources || []).map((s) => {
      const url = safeUrl(s.url);
      const name = `${s.name}${s.licence ? ` (${s.licence})` : ""}`;
      return el("li", {}, url ? el("a", { class: "link", href: url, target: "_blank", rel: "noopener noreferrer" }, name) : name);
    }));
  }

  // What the store doesn't hold, fetched the first time the dialog opens.
  let loaded = false;
  async function loadOnce() {
    if (loaded) return;
    loaded = true;
    try {
      const offered = [...new Set(["en", ...ctx.store.get().view.languages.filter(Boolean)])];
      language.replaceChildren(...offered.map((code) => el("option", { value: code }, languageName(code))));
      language.value = ctx.store.get().language;
      languageField.hidden = offered.length < 2;
      steamId = (await ctx.api("GET", "/api/profile")).steam_id;
      if (steamId) steamInput.value = steamId;
      render();
    } catch (err) {
      loaded = false;
      console.warn("Could not load the settings", err);
    }
  }

  ctx.store.subscribe(["view", "reveal", "hideLater", "steam"], () => { if (box.open) render(); });
}
