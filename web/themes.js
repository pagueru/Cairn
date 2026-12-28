"use strict";
// Colour themes the player can pick in Settings. Without a choice, a game keeps its own
// colours (game.yaml theme:). The choice is this browser's, for every game.

const THEME_VARS = ["bg", "panel", "panel_2", "border", "text", "muted", "accent", "on_accent", "danger"];
const THEME_KEY = "cairn:theme";

function makeTheme(name, scheme, ...colours) {
  return { name, scheme, colours: Object.fromEntries(THEME_VARS.map((key, i) => [key, colours[i]])) };
}

const THEMES = {
  //                                               bg         panel      panel_2    border     text       muted      accent     on_accent  danger
  "night-owl": makeTheme("Night Owl", "dark",     "#010f1b", "#011627", "#0b253a", "#192c3b", "#eeeeef", "#8f989f", "#5e9ef5", "#011627", "#f2615e"),
  "claude-code": makeTheme("Claude Code", "dark", "#09090b", "#0b0c0e", "#171717", "#252525", "#ffffff", "#9e9e9e", "#d4a27f", "#09090b", "#f0907a"),
  dark: makeTheme("Dark", "dark",                 "#111418", "#181c21", "#1f242a", "#2a3038", "#eceff3", "#8f97a3", "#7aa2ff", "#111418", "#f08c70"),
  graphite: makeTheme("Graphite", "dark",         "#22272e", "#2d333b", "#2a3038", "#444c56", "#cdd9e5", "#939eab", "#6cb6ff", "#22272e", "#f0907a"),
  slate: makeTheme("Slate", "dark",               "#4b5560", "#3c4550", "#434c57", "#5d6773", "#f4f6f8", "#cfd6dd", "#b0c8ff", "#3c4550", "#f7b5a0"),
  moss: makeTheme("Moss", "dark",                 "#10150f", "#182018", "#243024", "#364636", "#e6ebdf", "#9caa95", "#a9c46c", "#141a0a", "#ee8a78"),
  plum: makeTheme("Plum", "dark",                 "#17111a", "#201825", "#2f2436", "#46374f", "#eee5f0", "#ab9db2", "#e58fb0", "#210f18", "#f08a7a"),
  teal: makeTheme("Teal", "dark",                 "#0b1719", "#112124", "#1a3135", "#2a484d", "#e2eeec", "#8fabab", "#f0a36b", "#201005", "#f08a7a"),
  monochrome: makeTheme("Monochrome", "dark",     "#0a0a0a", "#121212", "#1f1f1f", "#363636", "#f2f2f2", "#a0a0a0", "#f2f2f2", "#0a0a0a", "#ee7d72"),
  light: makeTheme("Light", "light",              "#e9ecef", "#f8f9fa", "#e6eaee", "#c5ccd4", "#1d252d", "#56616d", "#0b6b62", "#ffffff", "#a8322f"),
};

// The colours to draw with: the chosen theme's, else the game's own.
function themeColours(choice, gameTheme) {
  return Object.hasOwn(THEMES, choice || "") ? THEMES[choice].colours : gameTheme;
}

function savedTheme() {
  try {
    const id = localStorage.getItem(THEME_KEY);
    return Object.hasOwn(THEMES, id || "") ? id : null;
  } catch (_) { return null; }
}

// Draws the page in the chosen theme, or in the game's colours (Cairn's own where it sets none).
function applyTheme(gameTheme = {}) {
  const choice = savedTheme();
  const colours = themeColours(choice, gameTheme);
  const root = document.documentElement;
  for (const key of THEME_VARS) {
    const name = `--${key.replace("_", "-")}`;
    if (colours[key]) root.style.setProperty(name, colours[key]); else root.style.removeProperty(name);
  }
  root.style.colorScheme = choice ? THEMES[choice].scheme : "";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = colours.bg || "#16181c";
}

// A chosen theme shows from the first paint, before any game has loaded.
if (typeof document !== "undefined") applyTheme();
