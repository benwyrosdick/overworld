// Map rendering modes: registry and alternative tile renderers.
// Regular mode lives in app.js; additional modes (starting with colored pencil)
// are dispatched from drawTerrainRange through this module.

import { DEFAULT_RENDER_MODE, RENDER_MODES, normalizeRenderMode } from "../convex/features.ts";
export {
  SMW_PALETTE, smwTerrainColors, drawMarioWorldTerrainRange,
  drawMarioWorldRoads, drawMarioWorldCities,
} from "./smw-renderer.js";

export { DEFAULT_RENDER_MODE, RENDER_MODES, normalizeRenderMode };

export const RENDER_MODE_OPTIONS = [
  { id: "regular", label: "Regular" },
  { id: "colored_pencil", label: "Colored pencil" },
  { id: "mario_world", label: "Super Mario World" },
];

const SQ3 = Math.sqrt(3);
const HALF_SQ3 = SQ3 / 2;
const PAPER = "#f4edd9";

// Three slab normals of a pointy-top hex (each opposite edge pair lies at ±√3/2·s).
const SLAB_NX = [1, 0.5, -0.5];
const SLAB_NY = [0, HALF_SQ3, HALF_SQ3];

// Exact intersection [vMin, vMax] of a line u·(nx, ny) + v·(dx, dy) with a
// pointy-top hex of radius s centred at the origin. Returns null if it misses.
export function hexChord(u, dx, dy, nx, ny, s) {
  const h = HALF_SQ3 * s;
  let vMin = -Infinity;
  let vMax = Infinity;
  for (let m = 0; m < 3; m++) {
    const a = dx * SLAB_NX[m] + dy * SLAB_NY[m];
    const b = u * (nx * SLAB_NX[m] + ny * SLAB_NY[m]);
    if (Math.abs(a) < 1e-9) {
      if (Math.abs(b) > h) return null;
      continue;
    }
    const t1 = (-h - b) / a;
    const t2 = (h - b) / a;
    const lo = t1 < t2 ? t1 : t2;
    const hi = t1 < t2 ? t2 : t1;
    if (lo > vMin) vMin = lo;
    if (hi < vMax) vMax = hi;
    if (vMin >= vMax) return null;
  }
  return [vMin, vMax];
}

function parseRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r, g, b) {
  const clamp = v => Math.max(0, Math.min(255, v | 0));
  return "#" + ((1 << 24) | (clamp(r) << 16) | (clamp(g) << 8) | clamp(b))
    .toString(16).slice(1);
}

function mixHex(h1, h2, t = 0.5) {
  const [r1, g1, b1] = parseRgb(h1);
  const [r2, g2, b2] = parseRgb(h2);
  return rgbToHex(r1 * t + r2 * (1 - t), g1 * t + g2 * (1 - t), b1 * t + b2 * (1 - t));
}

function shadeHex(hex, amt) {
  let [r, g, b] = parseRgb(hex);
  if (amt >= 0) {
    r += (255 - r) * amt;
    g += (255 - g) * amt;
    b += (255 - b) * amt;
  } else {
    r *= 1 + amt;
    g *= 1 + amt;
    b *= 1 + amt;
  }
  return rgbToHex(r, g, b);
}

// Derived waxy colored-pencil swatches cached on each terrain definition.
function pencilPalette(def, shadeAmts) {
  if (!def) {
    return {
      baseShades: shadeAmts.map(() => "#e6d8c5"),
      body: "#c97b84", deep: "#8f4a53", light: "#f2dce0",
      outline: "#6e3840", glyphFill: "#b56973", glyphLight: "#eed2d6",
    };
  }
  if (!def._pencil) {
    // Base wash pulls the digital colour toward warm cream sketchbook paper.
    const base = mixHex(PAPER, def.color, 0.34);
    def._pencil = {
      baseShades: shadeAmts.map(a => shadeHex(base, a * 0.85)),
      body: shadeHex(def.color, -0.04),
      deep: shadeHex(def.color, -0.28),
      light: mixHex(PAPER, def.color, 0.62),
      outline: shadeHex(def.color, -0.44),
      glyphFill: mixHex(PAPER, shadeHex(def.color, -0.16), 0.22),
      glyphLight: mixHex(PAPER, def.color, 0.58),
    };
  }
  return def._pencil;
}

const pencilEdgeCache = new Map();
function pencilEdgeColor(h1, h2) {
  const key = h1 < h2 ? h1 + "|" + h2 : h2 + "|" + h1;
  let col = pencilEdgeCache.get(key);
  if (col === undefined) {
    col = shadeHex(mixHex(h1, h2, 0.5), -0.48);
    pencilEdgeCache.set(key, col);
  }
  return col;
}

// Deterministic 128×128 cold-press paper tooth texture, created once.
let paperTileCanvas = null;
function getPaperTile() {
  if (paperTileCanvas) return paperTileCanvas;
  if (typeof document === "undefined") return null;
  const size = 128;
  const tile = document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  const g = tile.getContext("2d");
  if (!g) return null;
  const img = g.createImageData(size, size);
  const d = img.data;
  let a = 0x51a7c3d9 | 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Fine warm grain + subtle 2px paper fibres so waxy pencil strokes feel toothy.
  const grid = new Float32Array(size * size);
  for (let i = 0; i < grid.length; i++) grid[i] = next();
  for (let y = 0; y < size; y++) {
    const yUp = ((y - 1) & (size - 1)) * size;
    const yRow = y * size;
    for (let x = 0; x < size; x++) {
      const fine = grid[yRow + x];
      const soft = (fine + grid[yRow + ((x - 1) & (size - 1))] + grid[yUp + x]) / 3;
      const v = fine * 0.65 + soft * 0.35;
      const p = (yRow + x) * 4;
      if (v > 0.62) {
        // Warm cream paper tooth peeking through the wax pigment
        d[p] = 250; d[p + 1] = 244; d[p + 2] = 226;
        d[p + 3] = Math.round(((v - 0.62) / 0.38) * 58);
      } else if (v < 0.28) {
        // Subtle warm shadow pore in the paper valley
        d[p] = 68; d[p + 1] = 56; d[p + 2] = 40;
        d[p + 3] = Math.round(((0.28 - v) / 0.28) * 28);
      }
    }
  }
  g.putImageData(img, 0, 0);
  paperTileCanvas = tile;
  return tile;
}

// Render a block of hex tiles in Colored Pencil mode:
//   1. Warm paper-tinted base wash per hex (with subtle mottle)
//   2. Layered directional colored-pencil hatching strokes clipped to each hex
//   3. World-anchored cold-press paper tooth texture
//   4. Double-pass hand-sketched terrain borders
//   5. Hand-sketched colored-pencil terrain glyphs
export function drawColoredPencilTerrainRange(ctx, s, offX, offY, r0, r1, c0, c1, env) {
  const {
    map, defOf, focusTerrain, CORNER_X, CORNER_Y, SHADE_AMTS,
    GLYPH_COUNTS, addHexPath, mottleLevel, hexRng, glyphKindOf,
  } = env;
  const cols = map.meta.cols, rows = map.meta.rows, terrain = map.terrain;

  // 1. Base warm paper-washed hex fills + union mask for paper grain.
  const basePaths = new Map();
  const allHexPath = new Path2D();
  for (let r = r0; r <= r1; r++) {
    const half = 0.5 * (r & 1);
    const cy = 1.5 * r * s + offY;
    for (let c = c0; c <= c1; c++) {
      const id = terrain[r * cols + c];
      const cx = SQ3 * (c + half) * s + offX;
      addHexPath(allHexPath, cx, cy, s);
      const key = id + "|" + mottleLevel(c, r);
      let p = basePaths.get(key);
      if (!p) { p = new Path2D(); basePaths.set(key, p); }
      addHexPath(p, cx, cy, s);
    }
  }

  for (const [key, p] of basePaths) {
    const bar = key.lastIndexOf("|");
    const id = key.slice(0, bar);
    const lvl = Number(key.slice(bar + 1));
    ctx.globalAlpha = focusTerrain && id !== focusTerrain ? 0.15 : 1;
    ctx.fillStyle = pencilPalette(defOf[id], SHADE_AMTS).baseShades[lvl];
    ctx.fill(p);
  }
  ctx.globalAlpha = 1;

  // 2. Layered directional colored-pencil strokes batched per terrain.
  const bodyPaths = new Map();
  const deepPaths = new Map();
  const lightPaths = new Map();
  const getPath = (store, id) => {
    let p = store.get(id);
    if (!p) { p = new Path2D(); store.set(id, p); }
    return p;
  };

  const nBody = Math.max(4, Math.min(13, Math.round(s * 0.23 + 3)));
  const nDeep = Math.max(2, Math.min(8, Math.round(s * 0.13 + 1.5)));
  const nLight = s >= 10 ? Math.max(2, Math.min(6, Math.round(s * 0.09 + 1))) : 0;

  const addStrokePass = (path, cx, cy, ang, count, spread, feather, bowAmt, rng) => {
    const dx = Math.cos(ang), dy = Math.sin(ang);
    const nx = -dy, ny = dx;
    for (let k = 0; k < count; k++) {
      const frac = count === 1 ? 0.5 : (k + 0.5) / count;
      const u = ((frac - 0.5) * 2 * spread + (rng() - 0.5) * (spread * 1.1 / count)) * s;
      const chord = hexChord(u, dx, dy, nx, ny, s);
      if (!chord) continue;
      const v0 = chord[0] + (rng() - 0.35) * feather * s;
      const v1 = chord[1] - (rng() - 0.35) * feather * s;
      if (v1 - v0 < 0.12 * s) continue;
      const x1 = cx + u * nx + v0 * dx;
      const y1 = cy + u * ny + v0 * dy;
      const x2 = cx + u * nx + v1 * dx;
      const y2 = cy + u * ny + v1 * dy;
      const bow = (rng() - 0.5) * bowAmt * s;
      path.moveTo(x1, y1);
      path.quadraticCurveTo((x1 + x2) * 0.5 + nx * bow, (y1 + y2) * 0.5 + ny * bow, x2, y2);
    }
  };

  for (let r = r0; r <= r1; r++) {
    const half = 0.5 * (r & 1);
    const cy = 1.5 * r * s + offY;
    for (let c = c0; c <= c1; c++) {
      const id = terrain[r * cols + c];
      if (focusTerrain && id !== focusTerrain) continue;
      const def = defOf[id];
      const kind = def ? glyphKindOf(def) : "dots";
      const cx = SQ3 * (c + half) * s + offX;
      const rng = hexRng(c * 3 + 17, r * 3 + 29);

      // Water gets calm horizontal strokes; land gets classic right-handed diagonal hatching.
      const isWater = kind === "waves";
      const baseAng = isWater
        ? -0.05 + (rng() - 0.5) * 0.14
        : -0.56 + (rng() - 0.5) * 0.24;

      addStrokePass(getPath(bodyPaths, id), cx, cy, baseAng, nBody, 0.84, 0.14, 0.08, rng);
      const crossAng = baseAng + (isWater ? 0.12 : 0.30) + (rng() - 0.5) * 0.14;
      addStrokePass(getPath(deepPaths, id), cx, cy, crossAng, nDeep, 0.78, 0.20, 0.10, rng);
      if (nLight > 0) {
        const hiAng = baseAng + (rng() - 0.5) * 0.12;
        addStrokePass(getPath(lightPaths, id), cx, cy, hiAng, nLight, 0.74, 0.24, 0.08, rng);
      }
    }
  }

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.globalAlpha = 0.40;
  ctx.lineWidth = Math.max(0.9, s * 0.175);
  for (const [id, p] of bodyPaths) {
    ctx.strokeStyle = pencilPalette(defOf[id], SHADE_AMTS).body;
    ctx.stroke(p);
  }

  ctx.globalAlpha = 0.30;
  ctx.lineWidth = Math.max(0.55, s * 0.068);
  for (const [id, p] of deepPaths) {
    ctx.strokeStyle = pencilPalette(defOf[id], SHADE_AMTS).deep;
    ctx.stroke(p);
  }

  if (nLight > 0) {
    ctx.globalAlpha = 0.32;
    ctx.lineWidth = Math.max(0.6, s * 0.078);
    for (const [id, p] of lightPaths) {
      ctx.strokeStyle = pencilPalette(defOf[id], SHADE_AMTS).light;
      ctx.stroke(p);
    }
  }
  ctx.restore();

  // 3. Subtle cold-press paper tooth anchored to world coordinates (no pan swim).
  const paperTile = getPaperTile();
  if (paperTile) {
    const pat = ctx.createPattern(paperTile, "repeat");
    if (pat) {
      if (pat.setTransform && typeof DOMMatrix !== "undefined") {
        // Keep tooth tactile without blowing up into giant blocks when zoomed way in.
        const grainScale = Math.max(0.55, Math.min(1.6, Math.sqrt(s / 18)));
        pat.setTransform(new DOMMatrix().translate(offX, offY).scale(grainScale, grainScale));
      }
      ctx.save();
      ctx.globalAlpha = focusTerrain ? 0.45 : 0.9;
      ctx.fillStyle = pat;
      ctx.fill(allHexPath);
      ctx.restore();
    }
  }

  // 4. Double-pass hand-sketched terrain borders where terrain changes.
  if (!focusTerrain) {
    strokePencilEdges(ctx, s, offX, offY, r0, r1, c0, c1, cols, rows, terrain, defOf, CORNER_X, CORNER_Y, hexRng);
  }

  // 5. Hand-sketched colored-pencil glyphs.
  drawPencilGlyphLayer(ctx, s, offX, offY, r0, r1, c0, c1, env);
}

function strokePencilEdges(ctx, s, offX, offY, r0, r1, c0, c1, cols, rows, terrain, defOf, CORNER_X, CORNER_Y, hexRng) {
  const primary = new Map();
  const secondary = new Map();
  const addEdge = (key, x1, y1, x2, y2, seedA, seedB) => {
    const rng = hexRng(seedA, seedB);
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const mx = (x1 + x2) * 0.5, my = (y1 + y2) * 0.5;

    let p1 = primary.get(key);
    if (!p1) { p1 = new Path2D(); primary.set(key, p1); }
    const w1 = (rng() - 0.5) * 0.11 * s;
    p1.moveTo(x1 + (rng() - 0.5) * 0.03 * s, y1 + (rng() - 0.5) * 0.03 * s);
    p1.quadraticCurveTo(mx + nx * w1, my + ny * w1,
      x2 + (rng() - 0.5) * 0.03 * s, y2 + (rng() - 0.5) * 0.03 * s);

    if (s >= 10) {
      let p2 = secondary.get(key);
      if (!p2) { p2 = new Path2D(); secondary.set(key, p2); }
      const w2 = (rng() - 0.5) * 0.13 * s;
      const off = (rng() - 0.5) * 0.05 * s;
      p2.moveTo(x1 + nx * off, y1 + ny * off);
      p2.quadraticCurveTo(mx + nx * (w2 + off), my + ny * (w2 + off),
        x2 - nx * off * 0.5, y2 - ny * off * 0.5);
    }
  };

  for (let r = r0; r <= r1; r++) {
    const odd = r & 1;
    const seC = odd ? 1 : 0, swC = odd ? 0 : -1;
    const cy = 1.5 * r * s + offY;
    for (let c = c0; c <= c1; c++) {
      const id = terrain[r * cols + c];
      const cx = SQ3 * (c + 0.5 * odd) * s + offX;
      const seams = [];
      if (c + 1 < cols) {
        const nid = terrain[r * cols + c + 1];
        if (nid !== id) seams.push([5, 0, nid, 1]);
      }
      if (r + 1 < rows) {
        const se = c + seC;
        if (se >= 0 && se < cols) {
          const nid = terrain[(r + 1) * cols + se];
          if (nid !== id) seams.push([0, 1, nid, 2]);
        }
        const sw = c + swC;
        if (sw >= 0 && sw < cols) {
          const nid = terrain[(r + 1) * cols + sw];
          if (nid !== id) seams.push([1, 2, nid, 3]);
        }
      }
      for (const [k1, k2, nid, dir] of seams) {
        const key = id < nid ? id + "|" + nid : nid + "|" + id;
        addEdge(
          key,
          cx + CORNER_X[k1] * s, cy + CORNER_Y[k1] * s,
          cx + CORNER_X[k2] * s, cy + CORNER_Y[k2] * s,
          c * 7 + dir, r * 11 + dir * 3,
        );
      }
    }
  }

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const baseW = Math.max(0.9, Math.min(2.3, s * 0.11));

  ctx.lineWidth = baseW;
  ctx.globalAlpha = 0.54;
  for (const [key, p] of primary) {
    const bar = key.indexOf("|");
    const a = defOf[key.slice(0, bar)], b = defOf[key.slice(bar + 1)];
    ctx.strokeStyle = pencilEdgeColor(a ? a.color : "#808080", b ? b.color : "#808080");
    ctx.stroke(p);
  }

  if (secondary.size) {
    ctx.lineWidth = Math.max(0.6, baseW * 0.58);
    ctx.globalAlpha = 0.28;
    for (const [key, p] of secondary) {
      const bar = key.indexOf("|");
      const a = defOf[key.slice(0, bar)], b = defOf[key.slice(bar + 1)];
      ctx.strokeStyle = pencilEdgeColor(a ? a.color : "#808080", b ? b.color : "#808080");
      ctx.stroke(p);
    }
  }
  ctx.restore();
}

function drawPencilGlyphLayer(c, s, offX, offY, r0, r1, c0, c1, env) {
  const { map, defOf, focusTerrain, SHADE_AMTS, GLYPH_COUNTS, hexRng, glyphKindOf } = env;
  const cols = map.meta.cols, terrain = map.terrain;
  c.save();
  c.lineCap = "round";
  c.lineJoin = "round";
  for (let r = r0; r <= r1; r++) {
    const half = 0.5 * (r & 1);
    const cy = 1.5 * r * s + offY;
    for (let col = c0; col <= c1; col++) {
      const id = terrain[r * cols + col];
      const def = defOf[id];
      const kind = def ? glyphKindOf(def) : null;
      if (!def || !GLYPH_COUNTS[kind]) continue;
      if (focusTerrain && id !== focusTerrain) continue;
      const pal = pencilPalette(def, SHADE_AMTS);
      const n = GLYPH_COUNTS[kind];
      const rng = hexRng(col, r);
      const cx = SQ3 * (col + half) * s + offX;
      for (let i = 0; i < n; i++) {
        const ang = rng() * Math.PI * 2;
        const rad = 0.5 * s * Math.sqrt(rng());
        const x = cx + Math.cos(ang) * rad;
        const y = cy + Math.sin(ang) * rad;
        const sz = s * (0.4 + 0.22 * rng());
        const highlight = rng() < 0.24;
        drawPencilGlyph(c, kind, x, y, sz, pal, highlight, rng);
      }
    }
  }
  c.restore();
}

function drawPencilGlyph(c, kind, x, y, sz, pal, highlight, rng) {
  const ink = highlight ? pal.glyphLight : pal.outline;
  const fill = highlight ? pal.glyphLight : pal.glyphFill;
  const lw = Math.max(0.8, sz * 0.085);
  c.lineWidth = lw;

  switch (kind) {
    case "trees":
    case "conifers": {
      const h = kind === "conifers" ? sz * 0.74 : sz * 0.56;
      const w = kind === "conifers" ? sz * 0.27 : sz * 0.35;
      const lean = (rng() - 0.5) * sz * 0.09;
      const topX = x + lean, topY = y - h;
      const leftX = x - w, rightX = x + w, baseY = y + h * 0.55;

      // Soft colored-pencil crown wash
      c.globalAlpha = 0.62;
      c.fillStyle = fill;
      c.beginPath();
      c.moveTo(topX, topY);
      c.quadraticCurveTo(x - w * 0.62, y - h * 0.05, leftX, baseY);
      c.quadraticCurveTo(x, baseY + h * 0.08, rightX, baseY);
      c.quadraticCurveTo(x + w * 0.62, y - h * 0.05, topX, topY);
      c.closePath();
      c.fill();

      // Quick diagonal pencil shading ticks across the crown + sketched contour
      c.strokeStyle = ink;
      c.globalAlpha = 0.78;
      c.beginPath();
      c.moveTo(topX, topY);
      c.lineTo(leftX + (rng() - 0.5) * lw, baseY);
      c.moveTo(topX, topY);
      c.lineTo(rightX + (rng() - 0.5) * lw, baseY);
      if (sz > 6) {
        c.moveTo(leftX * 0.7 + rightX * 0.3, baseY - h * 0.15);
        c.lineTo(rightX * 0.85 + leftX * 0.15, baseY - h * 0.52);
        c.moveTo(leftX * 0.4 + rightX * 0.6, baseY - h * 0.06);
        c.lineTo(rightX * 0.92 + leftX * 0.08, baseY - h * 0.28);
      }
      c.stroke();

      if (sz > 7) {
        c.strokeStyle = "#5c4632";
        c.lineWidth = Math.max(0.9, sz * 0.085);
        c.beginPath();
        c.moveTo(x, baseY);
        c.lineTo(x + (rng() - 0.5) * sz * 0.05, baseY + sz * 0.18);
        c.stroke();
      }
      c.globalAlpha = 1;
      break;
    }
    case "jungle": {
      const r = sz * 0.30;
      const ox = (rng() - 0.5) * r * 0.2;
      const oy = (rng() - 0.5) * r * 0.2;
      c.fillStyle = fill;
      c.globalAlpha = 0.58;
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();
      // Soft leafy crown contour with a gentle shaded arc on the lower-right rim
      c.strokeStyle = ink;
      c.globalAlpha = 0.68;
      c.beginPath();
      c.arc(x + ox, y + oy, r * 0.98, 0.35, Math.PI * 1.85);
      c.stroke();
      if (sz > 7) {
        c.lineWidth = Math.max(0.6, lw * 0.72);
        c.globalAlpha = 0.45;
        c.beginPath();
        c.arc(x + r * 0.1, y + r * 0.1, r * 0.66, 0.15, Math.PI * 0.95);
        c.stroke();
      }
      c.globalAlpha = 1;
      break;
    }
    case "ridges": {
      const lx = x - sz * 0.62, by = y + sz * 0.32;
      const p1x = x - sz * 0.18, p1y = y - sz * 0.42;
      const vx = x + sz * 0.08, vy = y + sz * 0.02;
      const p2x = x + sz * 0.34, p2y = y - sz * 0.28;
      const rx = x + sz * 0.66;

      // Sunlit left face vs shaded right face with pencil hatching
      c.globalAlpha = 0.46;
      c.fillStyle = pal.glyphLight;
      c.beginPath();
      c.moveTo(lx, by);
      c.lineTo(p1x, p1y);
      c.lineTo(vx, by);
      c.closePath();
      c.fill();

      c.fillStyle = pal.glyphFill;
      c.globalAlpha = 0.52;
      c.beginPath();
      c.moveTo(p1x, p1y);
      c.lineTo(vx, vy);
      c.lineTo(p2x, p2y);
      c.lineTo(rx, by);
      c.lineTo(vx, by);
      c.closePath();
      c.fill();

      // Sketched graphite/umber ridge contour + flank hatch marks
      c.strokeStyle = ink;
      c.globalAlpha = 0.82;
      c.beginPath();
      c.moveTo(lx, by);
      c.quadraticCurveTo((lx + p1x) * 0.5 - sz * 0.04, (by + p1y) * 0.5, p1x, p1y);
      c.lineTo(vx, vy);
      c.lineTo(p2x, p2y);
      c.quadraticCurveTo((p2x + rx) * 0.5 + sz * 0.04, (p2y + by) * 0.5, rx, by);
      c.stroke();

      c.lineWidth = Math.max(0.6, lw * 0.72);
      c.globalAlpha = 0.64;
      c.beginPath();
      c.moveTo(p1x + sz * 0.04, p1y + sz * 0.14);
      c.lineTo(vx - sz * 0.03, by - sz * 0.16);
      c.moveTo(p1x + sz * 0.14, p1y + sz * 0.30);
      c.lineTo(vx + sz * 0.06, by - sz * 0.06);
      c.moveTo(p2x + sz * 0.02, p2y + sz * 0.10);
      c.lineTo(rx - sz * 0.12, by - sz * 0.04);
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    case "bumps": {
      c.strokeStyle = ink;
      c.globalAlpha = 0.72;
      c.beginPath();
      c.arc(x, y + sz * 0.28, sz * 0.42, Math.PI * 1.04, Math.PI * 1.96);
      c.stroke();
      if (sz > 6) {
        c.lineWidth = Math.max(0.6, lw * 0.68);
        c.globalAlpha = 0.48;
        c.beginPath();
        c.moveTo(x + sz * 0.06, y - sz * 0.08);
        c.lineTo(x + sz * 0.22, y + sz * 0.14);
        c.moveTo(x + sz * 0.18, y - sz * 0.02);
        c.lineTo(x + sz * 0.34, y + sz * 0.18);
        c.stroke();
      }
      c.globalAlpha = 1;
      break;
    }
    case "waves": {
      c.strokeStyle = ink;
      c.globalAlpha = 0.64;
      const dy = (rng() - 0.5) * sz * 0.08;
      c.beginPath();
      c.moveTo(x - sz * 0.52, y + dy);
      c.quadraticCurveTo(x - sz * 0.24, y - sz * 0.26, x, y);
      c.quadraticCurveTo(x + sz * 0.24, y - sz * 0.26, x + sz * 0.52, y - dy);
      c.stroke();
      if (sz > 8) {
        c.strokeStyle = pal.glyphLight;
        c.globalAlpha = 0.45;
        c.lineWidth = Math.max(0.6, lw * 0.75);
        c.beginPath();
        c.moveTo(x - sz * 0.34, y + sz * 0.14);
        c.quadraticCurveTo(x, y + sz * 0.02, x + sz * 0.34, y + sz * 0.14);
        c.stroke();
      }
      c.globalAlpha = 1;
      break;
    }
    case "grass": {
      c.strokeStyle = ink;
      c.globalAlpha = 0.74;
      const tilt = (rng() - 0.5) * sz * 0.14;
      c.beginPath();
      c.moveTo(x - sz * 0.20, y + sz * 0.25);
      c.quadraticCurveTo(x - sz * 0.24, y, x - sz * 0.32 + tilt, y - sz * 0.18);
      c.moveTo(x, y + sz * 0.30);
      c.quadraticCurveTo(x + tilt * 0.4, y, x + tilt, y - sz * 0.28);
      c.moveTo(x + sz * 0.20, y + sz * 0.25);
      c.quadraticCurveTo(x + sz * 0.24, y, x + sz * 0.32 + tilt, y - sz * 0.18);
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    case "tufts":
    case "frost": {
      c.strokeStyle = ink;
      c.globalAlpha = 0.68;
      c.beginPath();
      c.moveTo(x - sz * 0.28, y + sz * 0.04);
      c.quadraticCurveTo(x, y - sz * 0.06, x + sz * 0.28, y + sz * 0.02);
      if (rng() < 0.6) {
        c.moveTo(x - sz * 0.14, y - sz * 0.28);
        c.quadraticCurveTo(x + sz * 0.05, y - sz * 0.35, x + sz * 0.22, y - sz * 0.26);
      }
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    case "dunes": {
      c.strokeStyle = ink;
      c.globalAlpha = 0.68;
      c.beginPath();
      c.arc(x, y + sz * 0.30, sz * 0.42, Math.PI * 1.14, Math.PI * 1.86);
      c.stroke();
      if (sz > 6) {
        c.globalAlpha = 0.44;
        c.lineWidth = Math.max(0.6, lw * 0.65);
        c.beginPath();
        c.moveTo(x + sz * 0.05, y - sz * 0.04);
        c.lineTo(x + sz * 0.24, y + sz * 0.10);
        c.stroke();
      }
      c.fillStyle = ink;
      c.globalAlpha = 0.55;
      c.beginPath();
      c.arc(x + sz * 0.30, y - sz * 0.22, Math.max(0.7, sz * 0.065), 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 1;
      break;
    }
    case "reeds": {
      c.strokeStyle = ink;
      c.globalAlpha = 0.76;
      c.beginPath();
      c.moveTo(x, y + sz * 0.30);
      c.quadraticCurveTo(x - sz * 0.08, y, x + sz * 0.04, y - sz * 0.32);
      c.moveTo(x + sz * 0.04, y - sz * 0.32);
      c.lineTo(x + sz * 0.20, y - sz * 0.44);
      c.moveTo(x - sz * 0.18, y + sz * 0.32);
      c.quadraticCurveTo(x, y + sz * 0.28, x + sz * 0.20, y + sz * 0.32);
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    default: {
      c.fillStyle = ink;
      c.globalAlpha = 0.65;
      c.beginPath();
      c.arc(x, y, Math.max(0.8, sz * 0.12), 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 1;
    }
  }
}
