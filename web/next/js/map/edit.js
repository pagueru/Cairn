// Editing the pack's points: the switch in Settings, the banner on the map and the point's form.
import { el, notify } from "../dom.js";
import { t, english, localiseMarker, tMessage } from "../legacy.js";

export async function mount(root, ctx) {
  const { store } = ctx;
  const { config, ref } = store.get();
  if (!config.editing) return;
  if (config.auth === "steam") {
    try {
      if (!(await ctx.api("GET", "/auth/me")).admin) return;
    } catch (err) {
      console.warn("Could not check who may edit", err);
      return;
    }
  }

  let on = false;
  let moving = null; // { marker, map }: the next click on that map gives its new position
  let shown = null; // identity of the form on screen

  // ---------- switch and banner ----------

  const toggle = el("button", { type: "button", role: "switch", class: "field", "aria-checked": "false",
    onclick: () => setMode(!on) },
    el("span", {}, t("Edit points")), el("span", { class: "switch", "aria-hidden": "true" }));
  document.getElementById("settings-edit").append(toggle);

  const message = el("span", { role: "status" });
  const banner = el("div", { class: "edit-banner", hidden: true }, message,
    el("button", { type: "button", class: "btn", onclick: () => setMode(false) }, t("Done")));
  root.append(banner);

  function drawBanner() {
    banner.hidden = !on;
    message.textContent = moving
      ? t('Click the new position for "{name}" (Esc to cancel)', { name: moving.marker.name })
      : t("Editing: click the map to add a point");
  }

  function cancelMove() {
    moving = null;
    drawBanner();
  }

  // A move holds only while the map it started on is in view, with no sheet open over it.
  function checkMove() {
    if (!moving) return;
    const { panel, screen } = store.get();
    if (panel || screen !== "map" || !find(moving.marker.key) || ctx.mapView()?.map !== moving.map) cancelMove();
  }

  function setMode(next) {
    on = next;
    moving = null;
    toggle.setAttribute("aria-checked", String(on));
    root.querySelector("#map").classList.toggle("editing", on);
    drawBanner();
    if (!on && store.get().panel?.type === "edit") ctx.closePanel();
    drawActions();
  }

  // ---------- the pack ----------

  let catalogue = null;
  async function translated(marker) {
    const { language } = store.get();
    if (language !== "en") {
      try {
        catalogue ||= await ctx.api("GET", `${ctx.modeUrl()}/i18n/${encodeURIComponent(language)}`);
        localiseMarker(marker, catalogue);
      } catch (err) {
        console.warn("Could not load the translation; showing English.", err);
      }
    }
    return marker;
  }

  const url = (marker) => `${ctx.modeUrl()}/markers/${encodeURIComponent(marker.category)}/${encodeURIComponent(marker.id)}`;
  const replace = (marker) => ctx.updatePack((pack) => {
    pack.markers = pack.markers.map((m) => (m.key === marker.key ? marker : m));
  });
  const find = (key) => store.get().view.markers.find((m) => m.key === key);

  async function refresh() {
    try {
      await ctx.reload();
    } catch (err) {
      console.warn("Could not reload the progress", err);
    }
  }

  // ---------- move and delete ----------

  function startMove(marker) {
    if (ctx.closePanel() === false) return; // the typed note stays
    ctx.go("map");
    moving = { marker, map: ctx.mapView()?.map };
    drawBanner();
  }

  async function finishMove(at) {
    const { marker, map } = moving;
    cancelMove();
    if (at.map !== map) return;
    try {
      replace(await translated(await ctx.api("PATCH", url(marker), at)));
    } catch (err) {
      notify(t("Could not move: {error}", { error: tMessage(err.message) }));
      return;
    }
    await refresh();
  }

  async function remove(marker) {
    if (!confirm(t('Delete "{name}" from the pack?', { name: marker.name }))) return;
    try {
      await ctx.api("DELETE", url(marker));
    } catch (err) {
      notify(t("Could not delete: {error}", { error: tMessage(err.message) }));
      return;
    }
    ctx.closePanel();
    ctx.updatePack((pack) => { pack.markers = pack.markers.filter((m) => m.key !== marker.key); });
    await refresh();
  }

  ctx.map.onClick((at) => {
    if (!on) return;
    const { panel } = store.get();
    if (moving) finishMove(at);
    else if (!(panel?.type === "edit" && panel.key)) ctx.openPanel({ type: "edit", at });
  });

  // ---------- the sheet's buttons ----------

  const panelRoot = document.querySelector("#panel");
  const actions = el("div", { class: "panel-edit-actions", hidden: true });
  const section = el("section", { class: "panel-edit", hidden: true });
  panelRoot.append(section);

  function drawActions() {
    const { panel } = store.get();
    const marker = on && panel?.type === "point" ? find(panel.key) : null;
    actions.hidden = !marker;
    // The sheet was drawn first: it subscribed to the panel before this front.
    panelRoot.querySelector(".sheet-tools")?.append(actions);
    if (!marker) return;
    const button = (label, onclick, cls = "btn") => el("button", { type: "button", class: cls, onclick }, label);
    actions.replaceChildren(
      button(t("Edit"), () => ctx.openPanel({ type: "edit", key: marker.key })),
      button(t("Move"), () => startMove(marker)),
      button(t("Delete"), () => remove(marker), "btn danger"));
  }

  // ---------- the form ----------

  const lastCategory = `cairn:${ref}:lastcat`;
  const readLast = () => { try { return localStorage.getItem(lastCategory); } catch (_) { return null; } };

  function build(marker, at) {
    const isNew = !marker;
    const variant = ctx.packVariant;
    const back = () => (isNew ? ctx.closePanel() : ctx.openPanel({ type: "point", key: marker.key }));
    const option = (value, label, selected) => el("option", { value, selected }, label);
    const field = (label, control) => el("label", {}, label, control);
    const name = el("input", { name: "name", required: true, maxlength: "200", value: isNew ? "" : english(marker, "name") });
    const notes = el("textarea", { name: "notes", rows: "3", maxlength: "4000" }, isNew ? "" : english(marker, "notes") || "");
    const links = el("textarea", { name: "links", rows: "2" }, (marker?.links || []).join("\n"));
    // Numbers only an editor who checks them needs: folded, under a name that says what they are.
    const position = el("span", { class: "edit-position" });
    const coordinates = el("details", { class: "muted" }, el("summary", {}, t("Map coordinates")), position);
    const error = el("p", { class: "error", role: "alert" });
    const submit = el("button", { type: "submit", class: "btn main" }, isNew ? t("Add a point") : t("Save"));
    const last = readLast();
    const form = el("form", {},
      isNew ? field(t("Category"), el("select", { name: "category" }, store.get().view.categories.map(
        (c) => option(c.id, [c.group, c.name].filter(Boolean).join(" – "), c.id === last)))) : null,
      field(t("Name"), name), field(t("Notes"), notes), field(t("Links (one per line)"), links),
      variant ? field(variant.label, el("select", { name: "variant" }, option("", t("None")),
        variant.values.map((v) => option(v, v, v === marker?.variant)))) : null,
      isNew ? el("p", { class: "muted" }, t("Click elsewhere on the map to change the spot.")) : null,
      coordinates, error,
      el("div", { class: "actions" }, submit, el("button", { type: "button", class: "btn", onclick: back }, t("Cancel"))));
    place(position, isNew ? at : marker);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = new FormData(form);
      const body = {
        name: data.get("name").trim(),
        notes: data.get("notes").trim(),
        links: data.get("links").split("\n").map((s) => s.trim()).filter(Boolean),
        variant: data.get("variant") || null,
      };
      submit.disabled = true;
      error.textContent = "";
      let saved;
      try {
        if (isNew) {
          body.category = data.get("category");
          // The panel holds the last spot clicked.
          Object.assign(body, store.get().panel?.at ?? at);
          try { localStorage.setItem(lastCategory, body.category); } catch (_) { /* storage unavailable */ }
          saved = await translated(await ctx.api("POST", `${ctx.modeUrl()}/markers`, body));
          ctx.updatePack((pack) => { pack.markers = [...pack.markers, saved]; });
          store.set({ layers: new Set([...store.get().layers, saved.category]) });
        } else {
          saved = await translated(await ctx.api("PATCH", url(marker), body));
          replace(saved);
        }
      } catch (err) {
        error.textContent = tMessage(err.message);
        submit.disabled = false;
        return;
      }
      if (form.isConnected && !section.hidden) back(); // unless the user has gone elsewhere
      await refresh();
    });

    section.replaceChildren(
      el("header", {}, el("h2", {}, isNew ? t("Add a point") : t("Edit point")),
        el("button", { type: "button", class: "close", "aria-label": t("Close"), onclick: () => ctx.closePanel() }, "×")),
      form);
    name.focus();
  }

  function place(node, at) {
    node.textContent = `${at.lat.toFixed(4)}, ${at.lng.toFixed(4)}`;
  }

  function drawForm() {
    const { panel } = store.get();
    const marker = panel?.type === "edit" && panel.key ? find(panel.key) : null;
    const wanted = on && panel?.type === "edit" && (marker || panel.at);
    section.hidden = !wanted;
    if (!wanted) {
      shown = null;
      section.replaceChildren();
      return;
    }
    const identity = panel.key ?? "new";
    if (identity !== shown) {
      shown = identity;
      build(marker, panel.at);
    } else if (panel.at) {
      place(section.querySelector(".edit-position"), panel.at); // another spot: what was typed stays
    }
  }

  const typed = () => [...section.querySelectorAll("input, textarea")].some((f) => f.value !== f.defaultValue);

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
    if (moving) {
      e.preventDefault();
      cancelMove();
    } else if (!section.hidden) {
      e.preventDefault();
      if (!typed() || confirm(t("Discard what you typed?"))) ctx.closePanel();
    }
  });
  store.subscribe(["panel", "screen", "view", "species"], checkMove);
  store.subscribe(["panel"], drawForm);
  store.subscribe(["panel", "view"], drawActions);
}
