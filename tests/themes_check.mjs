// Checks web/themes.js without a browser: node tests/themes_check.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(here, "..", "web", "themes.js"), "utf8"), context, { filename: "web/themes.js" });
const { THEMES, THEME_VARS, themeColours } = vm.runInContext("({ THEMES, THEME_VARS, themeColours })", context);

const GAME = { bg: "#131011", accent: "#e05a4e" };

// No choice, or one that no longer exists, keeps the game's own colours.
assert.equal(themeColours(null, GAME), GAME);
assert.equal(themeColours("gone", GAME), GAME);
assert.equal(themeColours("toString", GAME), GAME);
assert.equal(themeColours("night-owl", GAME).bg, "#010f1b");

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
// Every pair the page draws text with stays readable (WCAG AA).
const PAIRS = [["text", "bg"], ["text", "panel"], ["text", "panel_2"], ["muted", "bg"], ["muted", "panel"], ["muted", "panel_2"],
  ["accent", "panel"], ["accent", "bg"], ["on_accent", "accent"], ["danger", "bg"], ["danger", "panel_2"]];
for (const [id, theme] of Object.entries(THEMES)) {
  assert.ok(theme.name && ["dark", "light"].includes(theme.scheme), id);
  for (const key of THEME_VARS) assert.match(theme.colours[key] || "", /^#[0-9a-f]{6}$/, `${id}.${key}`);
  for (const [fg, bg] of PAIRS) {
    const ratio = contrast(theme.colours[fg], theme.colours[bg]);
    assert.ok(ratio >= 4.5, `${id}: ${fg} on ${bg} is ${ratio.toFixed(2)}`);
  }
}

// Every theme name has a Portuguese text.
const pt = JSON.parse(fs.readFileSync(path.join(here, "..", "web", "i18n", "pt-BR.json"), "utf8"));
for (const theme of Object.values(THEMES)) assert.ok(pt[theme.name], theme.name);

console.log("themes.js checks passed");
