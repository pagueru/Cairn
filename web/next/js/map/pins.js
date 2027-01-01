// How pins look and when they merge into a count. No DOM: the markup is returned as a string.

let icons = {};
let dot = "";

// web/icons.js is a classic script, so whoever loads the app hands its globals over.
export function setIcons(art, fallback) {
  icons = art;
  dot = fallback;
}

export function completable(category) {
  return Boolean(category.tracked) || category.list != null;
}

export function pinShape(category) {
  if (!completable(category)) return "square";
  if (category.list == null && (category.icon === "paw" || category.icon === "fish")) return "circle";
  return "diamond";
}

// Dark or white, whichever reads on the colour (WCAG relative luminance).
export function inkOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.22 ? "#14181b" : "#ffffff";
}

const OUTLINES = {
  square: '<rect x="4" y="4" width="24" height="24" rx="4"',
  circle: '<circle cx="16" cy="16" r="13"',
  diamond: '<path d="M16 1.5 30.5 16 16 30.5 1.5 16z"',
};

export function pinSvg(category, done, icons_ = {}) {
  // The pack's own picture of the category, when it has one, takes the place of the drawing.
  const image = icons_[`category/${category.id}`]?.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);
  // The string becomes HTML, so only a plain #rrggbb gets in.
  const colour = /^#[0-9a-f]{6}$/i.test(category.colour) ? category.colour : "#808080";
  const shape = pinShape(category);
  const outline = OUTLINES[shape];
  const scale = shape === "diamond" ? 0.56 : 0.68;
  const offset = 16 - 12 * scale;
  const art = Object.hasOwn(icons, category.icon) ? icons[category.icon] : dot;
  const face = done
    ? `${outline} fill="#f4efe6" stroke="#4a5157" stroke-width="2"/>`
      + '<path d="M10.5 16.5l4 4 7.5-8.5" fill="none" stroke="#2c6b46" stroke-width="3.2"/>'
    : `${outline} fill="${colour}" stroke="#14181b" stroke-width="1.8"/>`
      + (image ? `<image href="${image}" x="7" y="7" width="18" height="18"/>` : `<g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="${inkOn(colour)}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${art}</g>`);
  return `<svg viewBox="-1 -1 34 34" aria-hidden="true">${outline} fill="none" stroke="#fff" stroke-width="4.5"/>${face}</svg>`;
}

// Points are map coordinates at the current zoom, so the grid moves with the map and panning
// never regroups. A cell with fewer than `min` points keeps them as single pins.
export function clusterPins(points, { cell = 54, min = 3 } = {}) {
  const cells = new Map();
  for (const point of points) {
    const id = `${Math.round(point.x / cell)}|${Math.round(point.y / cell)}`;
    if (!cells.has(id)) cells.set(id, []);
    cells.get(id).push(point);
  }
  const mean = (members, axis) => members.reduce((sum, p) => sum + p[axis], 0) / members.length;
  return [...cells].flatMap(([id, members]) => (members.length >= min
    ? [{ key: `cell:${id}`, x: mean(members, "x"), y: mean(members, "y"), members }]
    : members.map((p) => ({ key: p.key, x: p.x, y: p.y, members: [p] }))));
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

// The point an arrow key goes to from `from`: the closest within 45 degrees of the arrow, else the
// one that way that strays least. Screen coordinates; null when nothing lies that way.
export function pointToward(points, from, arrow) {
  if (!Object.hasOwn(ARROWS, arrow)) return null;
  const [ux, uy] = ARROWS[arrow];
  let best = null;
  let bestScore = Infinity;
  for (const point of points) {
    const along = (point.x - from.x) * ux + (point.y - from.y) * uy;
    if (along <= 0) continue;
    const across = Math.abs((point.x - from.x) * uy - (point.y - from.y) * ux);
    const score = across <= along ? Math.hypot(along, across) : 1e9 + along + 2 * across;
    if (score < bestScore) [best, bestScore] = [point, score];
  }
  return best;
}
