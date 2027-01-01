// One canvas summing the active species' points, anchored to the map pane below the pins.
// The same drawing as the current interface's heat map; the ramp and reference are where.js's.
import { whereHeatLookup, whereHeatReference, whereLatLng } from "../legacy.js";

const PAD = 0.35; // extra canvas around the view so a drag shows no blank strip

// A soft round kernel in low-resolution pixels: offsets and weights for each covered pixel.
function kernel(radius, weight) {
  const R = Math.max(1, Math.round(radius));
  const out = [];
  for (let y = -R; y <= R; y++) {
    for (let x = -R; x <= R; x++) {
      const d = Math.hypot(x, y) / R;
      if (d < 1) out.push([x, y, weight * (d < 0.45 ? 1 : (1 - (d - 0.45) / 0.55) * 0.45)]);
    }
  }
  return { radius: R, cells: out };
}

export function createHeat() {
  let canvas = null;
  let reference = 0; // intensity mapped to full colour, kept while panning
  let referenceKey = "";
  const low = document.createElement("canvas");
  const lookup = whereHeatLookup();

  function clear() {
    if (canvas) canvas.remove();
    canvas = null;
    reference = 0;
    referenceKey = "";
  }

  // The animated zoom scales the whole map pane: hidden until the next draw.
  function hide() {
    if (canvas) canvas.style.visibility = "hidden";
  }

  // `key` says what the points are, so the colour scale only changes with them or the zoom.
  function draw(map, points, key) {
    const size = map.getSize();
    if (!points.length || size.x < 1 || size.y < 1) { clear(); return; }
    if (!canvas || !canvas.isConnected) {
      const pane = map.getPane("heat") || map.createPane("heat");
      pane.style.zIndex = "380";
      pane.style.pointerEvents = "none";
      canvas = document.createElement("canvas");
      canvas.className = "where-heat";
      canvas.setAttribute("aria-hidden", "true");
      pane.append(canvas);
    }
    canvas.style.visibility = "visible";
    const padX = Math.round(size.x * PAD);
    const padY = Math.round(size.y * PAD);
    const cssW = size.x + 2 * padX;
    const cssH = size.y + 2 * padY;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([-padX, -padY]));

    const zoom = map.getZoom();
    const z = Math.max(0, zoom - map.getMinZoom());
    const lowScale = Math.min(0.8, 0.5 * Math.sqrt(dpr));
    const lw = Math.max(1, Math.ceil(cssW * lowScale));
    const lh = Math.max(1, Math.ceil(cssH * lowScale));
    low.width = lw;
    low.height = lh;
    const acc = new Float32Array(lw * lh);
    const { radius: R, cells } = kernel(Math.min(24, 8 + z * 2.6) * lowScale, Math.min(0.4, 0.14 + z * 0.04));
    for (const point of points) {
      const p = map.latLngToContainerPoint(whereLatLng(point));
      const x = Math.round((p.x + padX) * lowScale);
      const y = Math.round((p.y + padY) * lowScale);
      if (x < -R || y < -R || x > lw + R || y > lh + R) continue;
      for (const [dx, dy, w] of cells) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < lw && yy < lh) acc[yy * lw + xx] += w;
      }
    }
    const wanted = `${zoom}|${key}`;
    if (wanted !== referenceKey || !reference) {
      reference = whereHeatReference(acc, 0.95);
      if (!reference) { clear(); return; }
      referenceKey = wanted;
    }
    const lowCtx = low.getContext("2d");
    const image = lowCtx.createImageData(lw, lh);
    const inv = 255 / reference;
    for (let i = 0, j = 0; i < acc.length; i++, j += 4) {
      if (!(acc[i] > 0)) continue;
      const k = Math.min(255, Math.max(1, Math.round(acc[i] * inv))) * 4;
      image.data.set(lookup.subarray(k, k + 4), j);
    }
    lowCtx.putImageData(image, 0, 0);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(low, 0, 0, canvas.width, canvas.height);
  }

  return { draw, clear, hide };
}
