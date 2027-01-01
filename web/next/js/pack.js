// A mode's pack, translated, with the interface text of its language.
import { api } from "./api.js";
import { localise, pickLanguage } from "./legacy.js";

// Only the newest load may be used.
let loadSeq = 0;

export function packUrl(ref) {
  const [gameId, modeId] = ref.split("/");
  return `/api/games/${encodeURIComponent(gameId)}/modes/${encodeURIComponent(modeId)}`;
}

async function loadInterface(language) {
  try {
    const res = await fetch(`/i18n/${encodeURIComponent(language)}.json`);
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    const table = await res.json();
    if (!table || typeof table !== "object" || Array.isArray(table)) throw new Error("not a JSON object");
    return table;
  } catch (err) {
    console.warn(`Could not load the ${language} interface text; showing English.`, err);
    return null;
  }
}

function savedLanguage() {
  try { return localStorage.getItem("cairn:lang"); } catch (_) { return null; }
}

async function loadTranslation(pack, base) {
  const offered = ["en", ...(pack.languages || []).filter((lang, i, all) => lang && lang !== "en" && all.indexOf(lang) === i)];
  const language = pickLanguage(savedLanguage(), navigator.languages || [navigator.language], offered);
  if (language === "en") return { language, catalogue: null, text: null };
  const [catalogue, text] = await Promise.all([
    api("GET", `${base}/i18n/${encodeURIComponent(language)}`).catch((err) => {
      console.warn(`Could not load the ${language} translation; showing English.`, err);
      return null;
    }),
    loadInterface(language),
  ]);
  if (!catalogue) return { language: "en", catalogue: null, text: null };
  return { language, catalogue, text };
}

// Resolves to null when a later call has started meanwhile.
export async function loadPack(ref) {
  const load = ++loadSeq;
  const base = packUrl(ref);
  const pack = await api("GET", base);
  const { language, catalogue, text } = await loadTranslation(pack, base);
  if (load !== loadSeq) return null;
  if (catalogue) localise(pack, catalogue);
  return { pack, language, text };
}
