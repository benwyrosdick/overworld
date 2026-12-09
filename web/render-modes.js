// Map rendering modes: registry and alternative tile renderers.
// Regular mode lives in app.js; additional modes (starting with colored pencil)
// are dispatched from drawTerrainRange through this module.

import { DEFAULT_RENDER_MODE, RENDER_MODES, normalizeRenderMode } from "../convex/features.ts";
import { arcDist, edgeKey, segDist } from "./roads.js";
export {
  SMW_PALETTE, smwTerrainColors, drawMarioWorldTerrainRange,
  drawMarioWorldRoads, drawMarioWorldCities,
} from "./smw-renderer.js";

export { DEFAULT_RENDER_MODE, RENDER_MODES, normalizeRenderMode };

export const RENDER_MODE_OPTIONS = [
  { id: "regular", label: "Regular" },
  { id: "colored_pencil", label: "Colored pencil" },
  { id: "pencil", label: "Pencil" },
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
//   2. Layered directional colored-pencil hatching in light/medium/heavy pressure buckets
//   3. Sparse paper-lift flecks so the warm page peeks through the wax
//   4. World-anchored cold-press paper tooth texture
//   5. Double-pass hand-sketched terrain borders
//   6. Hand-sketched colored-pencil terrain glyphs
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

  // 2. Layered directional colored-pencil strokes batched per terrain and
  //     pressure bucket (0 light, 1 medium, 2 heavy) so stroke weight varies
  //     like real hand pressure and the page breathes through the thin patches.
  const bodyPaths = new Map();
  const deepPaths = new Map();
  const lightPaths = new Map();
  const liftPaths = new Map();
  const getPath = (store, id, bucket = 0) => {
    let buckets = store.get(id);
    if (!buckets) { buckets = new Map(); store.set(id, buckets); }
    let p = buckets.get(bucket);
    if (!p) { p = new Path2D(); buckets.set(bucket, p); }
    return p;
  };

  const nBody = Math.max(4, Math.min(13, Math.round(s * 0.23 + 3)));
  const nDeep = Math.max(2, Math.min(8, Math.round(s * 0.13 + 1.5)));
  const nLight = s >= 10 ? Math.max(2, Math.min(6, Math.round(s * 0.09 + 1))) : 0;

  const addStrokePass = (store, id, cx, cy, ang, count, spread, feather, bowAmt, rng) => {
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
      const pr = rng();
      const path = getPath(store, id, pr < 0.34 ? 0 : pr < 0.72 ? 1 : 2);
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

      addStrokePass(bodyPaths, id, cx, cy, baseAng, nBody, 0.84, 0.14, 0.08, rng);
      const crossAng = baseAng + (isWater ? 0.12 : 0.30) + (rng() - 0.5) * 0.14;
      addStrokePass(deepPaths, id, cx, cy, crossAng, nDeep, 0.78, 0.20, 0.10, rng);
      if (nLight > 0) {
        const hiAng = baseAng + (rng() - 0.5) * 0.12;
        addStrokePass(lightPaths, id, cx, cy, hiAng, nLight, 0.74, 0.24, 0.08, rng);
      }

      // Sparse paper-lift flecks: warm page showing through the wax pigment.
      const liftAng = baseAng + (rng() - 0.5) * 0.7;
      const ldx = Math.cos(liftAng), ldy = Math.sin(liftAng);
      const lnx = -ldy, lny = ldx;
      const liftP = getPath(liftPaths, id);
      const nLift = 1 + Math.floor(rng() * 3);
      for (let k = 0; k < nLift; k++) {
        const u = (rng() - 0.5) * 1.5 * s;
        const chord = hexChord(u, ldx, ldy, lnx, lny, s);
        if (!chord) continue;
        const span = chord[1] - chord[0];
        if (span < 0.2 * s) continue;
        const len = Math.min(span * 0.85, (0.09 + rng() * 0.22) * s);
        const v0 = chord[0] + rng() * (span - len);
        liftP.moveTo(cx + u * lnx + v0 * ldx, cy + u * lny + v0 * ldy);
        liftP.lineTo(cx + u * lnx + (v0 + len) * ldx, cy + u * lny + (v0 + len) * ldy);
      }
    }
  }

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Light-pressure strokes stay translucent so the page shows through; heavy
  // strokes build waxy depth. Per-stroke pressure keeps the hatching hand-made.
  const strokePressure = (store, colorOf, alphas, widthAmts, minW) => {
    for (const [id, buckets] of store) {
      ctx.strokeStyle = colorOf(id);
      for (let b = 0; b < 3; b++) {
        const p = buckets.get(b);
        if (!p) continue;
        ctx.globalAlpha = alphas[b];
        ctx.lineWidth = Math.max(minW, s * widthAmts[b]);
        ctx.stroke(p);
      }
    }
  };

  strokePressure(bodyPaths, id => pencilPalette(defOf[id], SHADE_AMTS).body,
    [0.26, 0.40, 0.55], [0.10, 0.16, 0.235], 0.9);
  strokePressure(deepPaths, id => pencilPalette(defOf[id], SHADE_AMTS).deep,
    [0.18, 0.30, 0.42], [0.045, 0.068, 0.095], 0.55);
  if (nLight > 0) {
    strokePressure(lightPaths, id => pencilPalette(defOf[id], SHADE_AMTS).light,
      [0.20, 0.32, 0.46], [0.05, 0.078, 0.11], 0.6);
  }

  // Paper-lift flecks ride on top of the pigment so the page peeks through.
  ctx.globalAlpha = 0.5;
  ctx.strokeStyle = PAPER;
  ctx.lineWidth = Math.max(0.7, s * 0.05);
  for (const buckets of liftPaths.values()) ctx.stroke(buckets.get(0));

  ctx.restore();

  // 4. Subtle cold-press paper tooth anchored to world coordinates (no pan swim).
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

  // 5. Double-pass hand-sketched terrain borders where terrain changes.
  if (!focusTerrain) {
    strokePencilEdges(ctx, s, offX, offY, r0, r1, c0, c1, cols, rows, terrain, defOf, CORNER_X, CORNER_Y, hexRng);
  }

  // 6. Hand-sketched colored-pencil glyphs.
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


// Derived warm ochre/sienna colored-pencil road swatches tinted per terrain.
function pencilRoadPalette(def, shadeAmts) {
  if (!def) {
    return {
      baseShades: shadeAmts.map(() => "#d8c5a0"),
      body: "#9c7b4c", deep: "#6b502e", light: "#ede0c4", edge: "#523b20",
    };
  }
  if (!def._pencilRoad) {
    const earth = mixHex("#b79663", def.color, 0.58);
    const washed = mixHex(PAPER, earth, 0.34);
    def._pencilRoad = {
      baseShades: shadeAmts.map(a => shadeHex(washed, a * 0.65)),
      body: shadeHex(earth, -0.10),
      deep: shadeHex(earth, -0.34),
      light: mixHex(PAPER, earth, 0.64),
      edge: shadeHex(earth, -0.48),
    };
  }
  return def._pencilRoad;
}

// Render roads in Colored Pencil mode:
//   1. Warm paper-washed ochre road base tinted per hex
//   2. Layered longitudinal colored-pencil shading in light/medium/heavy pressure buckets
//   3. Sparse paper-lift flecks so the page peeks through the wax
//   4. World-anchored cold-press paper tooth texture over the road union
//   5. Hand-sketched double-pass sepia borders & loose organic seam ticks (suppressed at junction mouths)
export function drawColoredPencilRoads(ctx, layout, view, env) {
  const { terrain, defOf, SHADE_AMTS, mottleLevel, hexRng, tick, step } = env;
  const s = view.scale;

  const roadMask = new Path2D();
  const bodyPaths = new Map();
  const deepPaths = new Map();
  const lightPaths = new Map();
  const liftPaths = new Map();
  const edgePrimary = new Map();
  const edgeSecondary = new Map();
  const tickPaths = new Map();

  const getPath = (store, id, bucket = 0) => {
    let buckets = store.get(id);
    if (!buckets) { buckets = new Map(); store.set(id, buckets); }
    let p = buckets.get(bucket);
    if (!p) { p = new Path2D(); buckets.set(bucket, p); }
    return p;
  };

  const cellBaseFill = (idx, col, row) =>
    pencilRoadPalette(defOf[terrain[idx]], SHADE_AMTS).baseShades[mottleLevel(col, row)];

  const addQuad = (p, ax, ay, bx, by, nx, ny, hw) => {
    p.moveTo(ax + nx * hw, ay + ny * hw);
    p.lineTo(bx + nx * hw, by + ny * hw);
    p.lineTo(bx - nx * hw, by - ny * hw);
    p.lineTo(ax - nx * hw, ay - ny * hw);
    p.closePath();
  };

  const fillQuad = (ax, ay, bx, by, nx, ny, hw, fill) => {
    ctx.beginPath();
    ctx.moveTo(ax + nx * hw, ay + ny * hw);
    ctx.lineTo(bx + nx * hw, by + ny * hw);
    ctx.lineTo(bx - nx * hw, by - ny * hw);
    ctx.lineTo(ax - nx * hw, ay - ny * hw);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    addQuad(roadMask, ax, ay, bx, by, nx, ny, hw);
  };

  const fillArcBand = (ox, oy, r, aStart, aEnd, ccw, hw, fill) => {
    const inner = Math.max(0.5, r - hw);
    ctx.beginPath();
    ctx.arc(ox, oy, r + hw, aStart, aEnd, ccw);
    ctx.arc(ox, oy, inner, aEnd, aStart, !ccw);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    // Mirror into roadMask for paper tooth overlay
    roadMask.moveTo(ox + Math.cos(aStart) * (r + hw), oy + Math.sin(aStart) * (r + hw));
    roadMask.arc(ox, oy, r + hw, aStart, aEnd, ccw);
    roadMask.arc(ox, oy, inner, aEnd, aStart, !ccw);
    roadMask.closePath();
  };

  // Junction mouth suppression helpers (identical geometry to regular mode)
  const inBranchOf = (th, ex, ey, skipNIdx = -1) => {
    for (const br of th.branches) {
      if (br.nIdx === skipNIdx) continue;
      if (br.len > 1e-3 && segDist(ex, ey, br.kx, br.ky, br.ex, br.ey) < br.hw) return true;
      if (br.fillet && arcDist(ex, ey, br.fillet) < br.hw) return true;
    }
    return false;
  };

  const inDominantOf = (th, idx, ex, ey) => {
    if (th.straight && segDist(ex, ey, th.straight.ax, th.straight.ay, th.straight.bx, th.straight.by) < th.hw) {
      return true;
    }
    const f0 = layout.edgeFillets.get(edgeKey(idx, th.n0));
    if (f0 && arcDist(ex, ey, f0) < th.hw) return true;
    const f1 = layout.edgeFillets.get(edgeKey(idx, th.n1));
    if (f1 && arcDist(ex, ey, f1) < th.hw) return true;
    return false;
  };

  // Add layered longitudinal colored-pencil strokes along a straight band
  const addStraightPencilStrokes = (id, ax, ay, bx, by, nx, ny, len, hw, rng) => {
    const nBody = Math.max(2, Math.min(6, Math.round(hw / (0.045 * s) + 1)));
    for (let k = 0; k < nBody; k++) {
      const f = nBody === 1 ? 0 : ((k + 0.5) / nBody - 0.5) * 1.65;
      const off1 = (f + (rng() - 0.5) * 0.28) * hw;
      const off2 = (f + (rng() - 0.5) * 0.28) * hw;
      const t0 = (rng() - 0.35) * 0.08;
      const t1 = 1 - (rng() - 0.35) * 0.08;
      const x1 = ax + (bx - ax) * t0 + nx * off1;
      const y1 = ay + (by - ay) * t0 + ny * off1;
      const x2 = ax + (bx - ax) * t1 + nx * off2;
      const y2 = ay + (by - ay) * t1 + ny * off2;
      const bow = (rng() - 0.5) * hw * 0.35;
      const pr = rng();
      const bodyP = getPath(bodyPaths, id, pr < 0.34 ? 0 : pr < 0.72 ? 1 : 2);
      bodyP.moveTo(x1, y1);
      bodyP.quadraticCurveTo((x1 + x2) * 0.5 + nx * bow, (y1 + y2) * 0.5 + ny * bow, x2, y2);
    }

    const nDeep = Math.max(1, Math.min(4, Math.round(hw / (0.075 * s))));
    for (let k = 0; k < nDeep; k++) {
      const off = (rng() - 0.5) * 1.6 * hw;
      const t0 = rng() * 0.18;
      const t1 = 1 - rng() * 0.18;
      const x1 = ax + (bx - ax) * t0 + nx * off;
      const y1 = ay + (by - ay) * t0 + ny * off;
      const x2 = ax + (bx - ax) * t1 + nx * (off + (rng() - 0.5) * hw * 0.3);
      const y2 = ay + (by - ay) * t1 + ny * (off + (rng() - 0.5) * hw * 0.3);
      const bow = (rng() - 0.5) * hw * 0.3;
      const pr = rng();
      const deepP = getPath(deepPaths, id, pr < 0.34 ? 0 : pr < 0.72 ? 1 : 2);
      deepP.moveTo(x1, y1);
      deepP.quadraticCurveTo((x1 + x2) * 0.5 + nx * bow, (y1 + y2) * 0.5 + ny * bow, x2, y2);
    }

    if (s >= 9) {
      const off = (rng() - 0.5) * 0.65 * hw;
      const t0 = rng() * 0.14, t1 = 1 - rng() * 0.14;
      const x1 = ax + (bx - ax) * t0 + nx * off;
      const y1 = ay + (by - ay) * t0 + ny * off;
      const x2 = ax + (bx - ax) * t1 + nx * (off + (rng() - 0.5) * hw * 0.25);
      const y2 = ay + (by - ay) * t1 + ny * (off + (rng() - 0.5) * hw * 0.25);
      const pr = rng();
      const lightP = getPath(lightPaths, id, pr < 0.34 ? 0 : pr < 0.72 ? 1 : 2);
      lightP.moveTo(x1, y1);
      lightP.quadraticCurveTo((x1 + x2) * 0.5 + nx * (rng() - 0.5) * hw * 0.25,
        (y1 + y2) * 0.5 + ny * (rng() - 0.5) * hw * 0.25, x2, y2);
    }

    // Sparse paper-lift flecks so the page peeks through the wax pigment
    const liftP = getPath(liftPaths, id);
    const nLift = rng() < 0.55 ? 1 + Math.floor(rng() * 2) : 0;
    for (let k = 0; k < nLift; k++) {
      const off = (rng() - 0.5) * 1.4 * hw;
      const t0 = 0.08 + rng() * 0.5;
      const t1 = Math.min(1, t0 + 0.12 + rng() * 0.3);
      const wobble = (rng() - 0.5) * hw * 0.25;
      liftP.moveTo(ax + (bx - ax) * t0 + nx * off, ay + (by - ay) * t0 + ny * off);
      liftP.lineTo(ax + (bx - ax) * t1 + nx * (off + wobble), ay + (by - ay) * t1 + ny * (off + wobble));
    }
  };

  // Add hand-sketched double-pass borders + loose hand-drawn ticks along a straight band
  const addStraightEdgesAndTicks = (id, ax, ay, bx, by, nx, ny, len, hw, rng, skip) => {
    const ux = (bx - ax) / (len || 1), uy = (by - ay) / (len || 1);
    const e1 = getPath(edgePrimary, id);
    const e2 = getPath(edgeSecondary, id);
    const tp = getPath(tickPaths, id);

    // Subdivide borders into sketchy segments so junction mouths stay cleanly open
    const segs = Math.max(1, Math.round(len / Math.max(0.28 * s, 6)));
    for (const side of [1, -1]) {
      for (let i = 0; i < segs; i++) {
        const f0 = i / segs, f1 = (i + 1) / segs;
        const fm = (f0 + f1) * 0.5;
        const mx = ax + (bx - ax) * fm + side * nx * hw;
        const my = ay + (by - ay) * fm + side * ny * hw;
        if (skip && skip(mx, my)) continue;
        const x1 = ax + (bx - ax) * f0 + side * nx * hw;
        const y1 = ay + (by - ay) * f0 + side * ny * hw;
        const x2 = ax + (bx - ax) * f1 + side * nx * hw;
        const y2 = ay + (by - ay) * f1 + side * ny * hw;
        const w1 = (rng() - 0.5) * 0.042 * s;
        e1.moveTo(x1 + nx * (rng() - 0.5) * 0.018 * s, y1 + ny * (rng() - 0.5) * 0.018 * s);
        e1.quadraticCurveTo(mx + nx * w1, my + ny * w1,
          x2 + nx * (rng() - 0.5) * 0.018 * s, y2 + ny * (rng() - 0.5) * 0.018 * s);
        if (s >= 10) {
          const w2 = (rng() - 0.5) * 0.055 * s;
          const off = (rng() - 0.5) * 0.025 * s;
          e2.moveTo(x1 + nx * off, y1 + ny * off);
          e2.quadraticCurveTo(mx + nx * (w2 + off), my + ny * (w2 + off), x2 - nx * off * 0.5, y2 - ny * off * 0.5);
        }
      }
    }

    // Loose hand-sketched seam ticks along the band edges
    const count = Math.round(len / step);
    for (let k = 0; k < count; k++) {
      const f = Math.max(0.02, Math.min(0.98, (k + 0.5 + (rng() - 0.5) * 0.24) / count));
      const px = ax + (bx - ax) * f, py = ay + (by - ay) * f;
      for (const side of [1, -1]) {
        const ex = px + side * nx * hw, ey = py + side * ny * hw;
        if (skip && skip(ex, ey)) continue;
        const tLen = tick * (0.76 + rng() * 0.44);
        const slant = (rng() - 0.5) * 0.34;
        const tdx = (side * nx + ux * slant) * tLen;
        const tdy = (side * ny + uy * slant) * tLen;
        tp.moveTo(ex - tdx, ey - tdy);
        tp.lineTo(ex + tdx, ey + tdy);
      }
    }
  };

  // Add curved colored-pencil longitudinal strokes along a fillet arc (split at aMid)
  const addArcPencilStrokes = (id, f, aStart, aEnd, ccw, rng) => {
    const sweep = aEnd - aStart;

    const traceWobblyArc = (path, rOff, startFrac, endFrac) => {
      const r = Math.max(1, f.radius + rOff);
      const a0 = aStart + sweep * startFrac;
      const a1 = aStart + sweep * endFrac;
      const am = (a0 + a1) * 0.5;
      const rMid = r + (rng() - 0.5) * f.hw * 0.30;
      const x0 = f.ox + Math.cos(a0) * r, y0 = f.oy + Math.sin(a0) * r;
      const x1 = f.ox + Math.cos(a1) * r, y1 = f.oy + Math.sin(a1) * r;
      // Approximate short arc with quadratic curve slightly bowed by rMid
      const halfAng = (a1 - a0) * 0.5;
      const ctrlR = rMid / Math.max(0.5, Math.cos(halfAng));
      path.moveTo(x0, y0);
      path.quadraticCurveTo(f.ox + Math.cos(am) * ctrlR, f.oy + Math.sin(am) * ctrlR, x1, y1);
    };

    const nBody = Math.max(2, Math.min(6, Math.round(f.hw / (0.045 * s) + 1)));
    for (let k = 0; k < nBody; k++) {
      const frac = nBody === 1 ? 0 : ((k + 0.5) / nBody - 0.5) * 1.65;
      const pr = rng();
      traceWobblyArc(getPath(bodyPaths, id, pr < 0.34 ? 0 : pr < 0.72 ? 1 : 2),
        (frac + (rng() - 0.5) * 0.25) * f.hw, (rng() - 0.35) * 0.08, 1 - (rng() - 0.35) * 0.08);
    }
    const nDeep = Math.max(1, Math.min(4, Math.round(f.hw / (0.075 * s))));
    for (let k = 0; k < nDeep; k++) {
      const pr = rng();
      traceWobblyArc(getPath(deepPaths, id, pr < 0.34 ? 0 : pr < 0.72 ? 1 : 2), (rng() - 0.5) * 1.6 * f.hw, rng() * 0.16, 1 - rng() * 0.16);
    }
    if (s >= 9) {
      const pr = rng();
      traceWobblyArc(getPath(lightPaths, id, pr < 0.34 ? 0 : pr < 0.72 ? 1 : 2), (rng() - 0.5) * 0.65 * f.hw, rng() * 0.14, 1 - rng() * 0.14);
    }

    // Sparse paper-lift flecks along the fillet
    const liftP = getPath(liftPaths, id);
    if (rng() < 0.5) {
      const a0 = f.a1 + f.sweep * (0.15 + rng() * 0.5);
      const a1 = a0 + f.sweep * (0.08 + rng() * 0.18);
      const r = Math.max(1, f.radius + (rng() - 0.5) * f.hw);
      liftP.moveTo(f.ox + Math.cos(a0) * r, f.oy + Math.sin(a0) * r);
      liftP.lineTo(f.ox + Math.cos(a1) * r, f.oy + Math.sin(a1) * r);
    }
  };

  // 1 & 2. Straight chords inside pass-through and dominant-junction hexes
  for (const st of layout.straights) {
    const id = terrain[st.idx];
    fillQuad(st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.hw, cellBaseFill(st.idx, st.col, st.row));
    const rng = hexRng(st.col * 5 + 31, st.row * 5 + 47);
    addStraightPencilStrokes(id, st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.len, st.hw, rng);
    const th = layout.through.get(st.idx);
    const skip = th && th.branches.length ? (ex, ey) => inBranchOf(th, ex, ey) : null;
    addStraightEdgesAndTicks(id, st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.len, st.hw, rng, skip);
  }

  // Narrower branches joining dominant-junction chords at midpoint K
  for (const br of layout.branches) {
    if (br.len <= 1e-3) continue;
    const id = terrain[br.idx];
    fillQuad(br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.hw, cellBaseFill(br.idx, br.col, br.row));
    const rng = hexRng(br.col * 7 + br.nIdx, br.row * 7 + 53);
    addStraightPencilStrokes(id, br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.len, br.hw, rng);
    const th = layout.through.get(br.idx);
    const skip = (ex, ey) => inDominantOf(th, br.idx, ex, ey) || inBranchOf(th, ex, ey, br.nIdx);
    addStraightEdgesAndTicks(id, br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.len, br.hw, rng, skip);
  }

  // Circular fillets bridging bent hex borders
  for (const f of layout.fillets) {
    const uId = terrain[f.uIdx], vId = terrain[f.vIdx];
    const uFill = cellBaseFill(f.uIdx, f.uCol, f.uRow);
    const vFill = cellBaseFill(f.vIdx, f.vCol, f.vRow);
    if (uFill === vFill) {
      fillArcBand(f.ox, f.oy, f.radius, f.a1, f.a2, f.ccw, f.hw, uFill);
    } else {
      fillArcBand(f.ox, f.oy, f.radius, f.a1, f.aMid, f.ccw, f.hw, uFill);
      fillArcBand(f.ox, f.oy, f.radius, f.aMid, f.a2, f.ccw, f.hw, vFill);
    }

    const rngU = hexRng(f.uCol * 11 + f.vCol, f.uRow * 11 + f.vRow);
    const rngV = hexRng(f.vCol * 13 + f.uCol, f.vRow * 13 + f.uRow);
    addArcPencilStrokes(uId, f, f.a1, f.aMid, f.ccw, rngU);
    addArcPencilStrokes(vId, f, f.aMid, f.a2, f.ccw, rngV);

    const uTh = layout.through.get(f.uIdx);
    const vTh = layout.through.get(f.vIdx);
    const skipArcPoint = (onU, ex, ey) => {
      const th = onU ? uTh : vTh;
      if (!th || !th.branches.length) return false;
      const cellIdx = onU ? f.uIdx : f.vIdx;
      const otherIdx = onU ? f.vIdx : f.uIdx;
      const isBranch = onU ? f.uIsBranch : f.vIsBranch;
      return isBranch
        ? (inDominantOf(th, cellIdx, ex, ey) || inBranchOf(th, ex, ey, otherIdx))
        : inBranchOf(th, ex, ey);
    };

    // Sketched outer & inner edges along the fillet
    const arcLen = f.radius * f.theta;
    const edgeSegs = Math.max(2, Math.round(arcLen / Math.max(0.26 * s, 6)));
    for (const side of [1, -1]) {
      const edgeR = Math.max(0.5, f.radius + side * f.hw);
      for (let i = 0; i < edgeSegs; i++) {
        const f0 = i / edgeSegs, f1 = (i + 1) / edgeSegs, fm = (f0 + f1) * 0.5;
        const onU = fm < 0.5;
        const id = onU ? uId : vId;
        const rng = onU ? rngU : rngV;
        const a0 = f.a1 + f.sweep * f0, a1 = f.a1 + f.sweep * f1, am = f.a1 + f.sweep * fm;
        const mx = f.ox + Math.cos(am) * edgeR, my = f.oy + Math.sin(am) * edgeR;
        if (skipArcPoint(onU, mx, my)) continue;
        const x0 = f.ox + Math.cos(a0) * edgeR, y0 = f.oy + Math.sin(a0) * edgeR;
        const x1 = f.ox + Math.cos(a1) * edgeR, y1 = f.oy + Math.sin(a1) * edgeR;
        const w1 = (rng() - 0.5) * 0.040 * s;
        const cmx = f.ox + Math.cos(am) * (edgeR + w1), cmy = f.oy + Math.sin(am) * (edgeR + w1);
        const e1 = getPath(edgePrimary, id);
        e1.moveTo(x0, y0);
        e1.quadraticCurveTo(cmx, cmy, x1, y1);
        if (s >= 10) {
          const w2 = (rng() - 0.5) * 0.055 * s;
          const off = (rng() - 0.5) * 0.022 * s;
          const e2 = getPath(edgeSecondary, id);
          e2.moveTo(f.ox + Math.cos(a0) * (edgeR + off), f.oy + Math.sin(a0) * (edgeR + off));
          e2.quadraticCurveTo(f.ox + Math.cos(am) * (edgeR + off + w2), f.oy + Math.sin(am) * (edgeR + off + w2),
            f.ox + Math.cos(a1) * (edgeR - off * 0.5), f.oy + Math.sin(a1) * (edgeR - off * 0.5));
        }
      }
    }

    // Loose hand-sketched radial ticks along the fillet
    const count = Math.round(arcLen / step);
    for (let k = 0; k < count; k++) {
      const frac = Math.max(0.02, Math.min(0.98, (k + 0.5 + (rngU() - 0.5) * 0.24) / count));
      const onU = frac < 0.5;
      const id = onU ? uId : vId;
      const rng = onU ? rngU : rngV;
      const ang = f.a1 + f.sweep * frac;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const tx = -sa, ty = ca;
      const tp = getPath(tickPaths, id);
      for (const side of [1, -1]) {
        const edgeR = f.radius + side * f.hw;
        const ex = f.ox + ca * edgeR, ey = f.oy + sa * edgeR;
        if (skipArcPoint(onU, ex, ey)) continue;
        const tLen = tick * (0.76 + rng() * 0.44);
        const slant = (rng() - 0.5) * 0.34;
        const dx = (ca + tx * slant) * tLen;
        const dy = (sa + ty * slant) * tLen;
        tp.moveTo(ex - dx, ey - dy);
        tp.lineTo(ex + dx, ey + dy);
      }
    }
  }

  // Hubs (endpoints, cities, size transitions, and equal-top-width junctions)
  for (const hub of layout.hubs) {
    const id = terrain[hub.idx];
    const fill = cellBaseFill(hub.idx, hub.col, hub.row);
    const rng = hexRng(hub.col * 17 + 7, hub.row * 17 + 19);

    ctx.beginPath();
    ctx.arc(hub.cx, hub.cy, hub.hw, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    roadMask.moveTo(hub.cx + hub.hw, hub.cy);
    roadMask.arc(hub.cx, hub.cy, hub.hw, 0, Math.PI * 2);

    // Subtle shading strokes across the hub disc so junctions look hand-colored too
    const hAng = -0.5 + (rng() - 0.5) * 0.6;
    const hdx = Math.cos(hAng), hdy = Math.sin(hAng);
    const hnx = -hdy, hny = hdx;
    for (let k = -1; k <= 1; k++) {
      const off = k * hub.hw * 0.42;
      const span = Math.sqrt(Math.max(0.1, hub.hw * hub.hw - off * off)) * 0.85;
      const pr = rng();
      const bodyP = getPath(bodyPaths, id, pr < 0.34 ? 0 : pr < 0.72 ? 1 : 2);
      bodyP.moveTo(hub.cx + hnx * off - hdx * span, hub.cy + hny * off - hdy * span);
      bodyP.lineTo(hub.cx + hnx * off + hdx * span, hub.cy + hny * off + hdy * span);
    }

    // Sparse paper-lift flecks across the hub disc
    const liftP = getPath(liftPaths, id);
    const nLift = 1 + Math.floor(rng() * 2);
    for (let k = 0; k < nLift; k++) {
      const a = rng() * Math.PI * 2;
      const rr = hub.hw * (0.15 + rng() * 0.6);
      const hx = hub.cx + Math.cos(a) * rr, hy = hub.cy + Math.sin(a) * rr;
      const tang = a + Math.PI / 2 + (rng() - 0.5) * 0.6;
      const tl = hub.hw * (0.18 + rng() * 0.3);
      const tdx = Math.cos(tang) * tl, tdy = Math.sin(tang) * tl;
      liftP.moveTo(hx - tdx, hy - tdy);
      liftP.lineTo(hx + tdx, hy + tdy);
    }

    for (let j = 0; j < hub.spokes.length; j++) {
      const sp = hub.spokes[j];
      if (sp.len <= 1e-3) continue;
      fillQuad(hub.cx, hub.cy, sp.ex, sp.ey, sp.nx, sp.ny, sp.hw, fill);
      addStraightPencilStrokes(id, hub.cx, hub.cy, sp.ex, sp.ey, sp.nx, sp.ny, sp.len, sp.hw, rng);
      const skip = (ex, ey) => {
        if (Math.hypot(ex - hub.cx, ey - hub.cy) < hub.hw) return true;
        for (let m = 0; m < hub.spokes.length; m++) {
          if (m === j) continue;
          if (segDist(ex, ey, hub.cx, hub.cy, hub.spokes[m].mx, hub.spokes[m].my) < hub.spokes[m].hw) {
            return true;
          }
        }
        return false;
      };
      addStraightEdgesAndTicks(id, hub.cx, hub.cy, sp.ex, sp.ey, sp.nx, sp.ny, sp.len, sp.hw, rng, skip);
    }

    // Sketched rounded endcap arc on single-spoke dead-end hubs
    if (hub.spokes.length === 1) {
      const sp = hub.spokes[0];
      const ang = Math.atan2(sp.ey - hub.cy, sp.ex - hub.cx);
      const e1 = getPath(edgePrimary, id);
      const a0 = ang + Math.PI * 0.5, a1 = ang + Math.PI * 1.5;
      e1.moveTo(hub.cx + Math.cos(a0) * hub.hw, hub.cy + Math.sin(a0) * hub.hw);
      e1.arc(hub.cx, hub.cy, hub.hw, a0, a1, false);
    }
  }

  // Stroke layered longitudinal colored-pencil fills
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const strokePressure = (store, colorOf, alphas, widthAmts, minW) => {
    for (const [id, buckets] of store) {
      ctx.strokeStyle = colorOf(id);
      for (let b = 0; b < 3; b++) {
        const p = buckets.get(b);
        if (!p) continue;
        ctx.globalAlpha = alphas[b];
        ctx.lineWidth = Math.max(minW, s * widthAmts[b]);
        ctx.stroke(p);
      }
    }
  };

  strokePressure(bodyPaths, id => pencilRoadPalette(defOf[id], SHADE_AMTS).body,
    [0.22, 0.36, 0.50], [0.045, 0.068, 0.10], 0.75);
  strokePressure(deepPaths, id => pencilRoadPalette(defOf[id], SHADE_AMTS).deep,
    [0.16, 0.28, 0.40], [0.028, 0.038, 0.06], 0.5);
  if (s >= 9) {
    strokePressure(lightPaths, id => pencilRoadPalette(defOf[id], SHADE_AMTS).light,
      [0.18, 0.32, 0.44], [0.032, 0.048, 0.075], 0.55);
  }

  // Paper-lift flecks ride on top of the road pigment so the page peeks through.
  ctx.globalAlpha = 0.5;
  ctx.strokeStyle = PAPER;
  ctx.lineWidth = Math.max(0.6, s * 0.045);
  for (const buckets of liftPaths.values()) ctx.stroke(buckets.get(0));

  // 4. Stamp world-anchored cold-press paper tooth right onto the road surface
  const paperTile = getPaperTile();
  if (paperTile) {
    const pat = ctx.createPattern(paperTile, "repeat");
    if (pat) {
      if (pat.setTransform && typeof DOMMatrix !== "undefined") {
        const grainScale = Math.max(0.55, Math.min(1.6, Math.sqrt(s / 18)));
        pat.setTransform(new DOMMatrix().translate(view.offX, view.offY).scale(grainScale, grainScale));
      }
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = pat;
      ctx.fill(roadMask);
    }
  }

  // 5. Double-pass hand-sketched borders + organic sepia seam ticks
  ctx.globalAlpha = 0.56;
  ctx.lineWidth = Math.max(0.7, Math.min(2.0, s * 0.036));
  for (const [id, buckets] of edgePrimary) {
    ctx.strokeStyle = pencilRoadPalette(defOf[id], SHADE_AMTS).edge;
    ctx.stroke(buckets.get(0));
  }

  if (s >= 10) {
    for (const [id, buckets] of edgeSecondary) {
      ctx.strokeStyle = pencilRoadPalette(defOf[id], SHADE_AMTS).edge;
      ctx.stroke(buckets.get(0));
    }
  }

  for (const [id, buckets] of tickPaths) {
    ctx.strokeStyle = pencilRoadPalette(defOf[id], SHADE_AMTS).edge;
    ctx.stroke(buckets.get(0));
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Graphite Pencil mode (black-and-white sketch on cool sketchbook paper using
// four distinct graphite grades: 2H, HB, 2B, and 4B).
// ---------------------------------------------------------------------------

export const GRAPHITE_PAPER = "#f1f3f5";

export const GRAPHITE_GRADES = {
  "2H": { color: "#a4aab2", widths: [0.032, 0.046, 0.062], minW: 0.45, alphas: [0.30, 0.44, 0.58] },
  "HB": { color: "#696e75", widths: [0.065, 0.095, 0.130], minW: 0.75, alphas: [0.34, 0.50, 0.66] },
  "2B": { color: "#383b40", widths: [0.095, 0.140, 0.190], minW: 1.05, alphas: [0.34, 0.52, 0.70] },
  "4B": { color: "#15171a", widths: [0.125, 0.175, 0.235], minW: 1.35, alphas: [0.42, 0.62, 0.80] },
};

// Terrain tonal weight (0 = very bright/open, 1 = very dark/dense) derived from
// the terrain's base luminance, cached on the terrain definition.
function terrainDarkness(def) {
  if (!def || !def.color) return 0.4;
  if (def._graphiteDarkness === undefined) {
    const [r, g, b] = parseRgb(def.color);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    def._graphiteDarkness = Math.max(0, Math.min(1, 1 - lum));
  }
  return def._graphiteDarkness;
}

let graphitePaperShadesCache = null;
function getGraphitePaperShades(shadeAmts) {
  if (!graphitePaperShadesCache || graphitePaperShadesCache.length !== shadeAmts.length) {
    // Very subtle cool-paper mottle — never a flat gray fill of the terrain color.
    graphitePaperShadesCache = shadeAmts.map(a => shadeHex(GRAPHITE_PAPER, a * 0.28));
  }
  return graphitePaperShadesCache;
}

// Deterministic 128×128 neutral-gray cold-press paper tooth texture for Pencil mode.
let graphitePaperTileCanvas = null;
function getGraphitePaperTile() {
  if (graphitePaperTileCanvas) return graphitePaperTileCanvas;
  if (typeof document === "undefined") return null;
  const size = 128;
  const tile = document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  const g = tile.getContext("2d");
  if (!g) return null;
  const img = g.createImageData(size, size);
  const d = img.data;
  let a = 0x39c4e1b7 | 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
        // Cool light paper tooth highlight
        d[p] = 244; d[p + 1] = 246; d[p + 2] = 248;
        d[p + 3] = Math.round(((v - 0.62) / 0.38) * 52);
      } else if (v < 0.28) {
        // Neutral cool-gray paper valley pore
        d[p] = 88; d[p + 1] = 92; d[p + 2] = 98;
        d[p + 3] = Math.round(((0.28 - v) / 0.28) * 24);
      }
    }
  }
  g.putImageData(img, 0, 0);
  graphitePaperTileCanvas = tile;
  return tile;
}

// Render a block of hex tiles in Pencil (graphite) mode:
//   1. Cool light sketchbook paper base per hex (subtle paper mottle, no flat terrain fill)
//   2. Layered directional graphite strokes across 2H, HB, 2B, and 4B grades
//      (calm horizontal for water, diagonal hatching for land)
//   3. Sparse cool paper-lift flecks so sketchbook paper peeks through the graphite
//   4. World-anchored neutral-gray cold-press paper tooth texture
//   5. Double-pass hand-sketched graphite borders (4B primary, extra bold on coasts; HB/2B secondary)
//   6. Hand-sketched graphite terrain glyphs
export function drawPencilTerrainRange(ctx, s, offX, offY, r0, r1, c0, c1, env) {
  const {
    map, defOf, focusTerrain, CORNER_X, CORNER_Y, SHADE_AMTS,
    addHexPath, mottleLevel, hexRng, glyphKindOf,
  } = env;
  const cols = map.meta.cols, rows = map.meta.rows, terrain = map.terrain;
  const paperShades = getGraphitePaperShades(SHADE_AMTS);

  // 1. Cool sketchbook paper base fills + union mask for neutral paper grain.
  const basePaths = new Map();
  const allHexPath = new Path2D();
  for (let r = r0; r <= r1; r++) {
    const half = 0.5 * (r & 1);
    const cy = 1.5 * r * s + offY;
    for (let c = c0; c <= c1; c++) {
      const id = terrain[r * cols + c];
      const cx = SQ3 * (c + half) * s + offX;
      addHexPath(allHexPath, cx, cy, s);
      const dimmed = focusTerrain && id !== focusTerrain ? 1 : 0;
      const key = dimmed + "|" + mottleLevel(c, r);
      let p = basePaths.get(key);
      if (!p) { p = new Path2D(); basePaths.set(key, p); }
      addHexPath(p, cx, cy, s);
    }
  }

  for (const [key, p] of basePaths) {
    const bar = key.indexOf("|");
    const dimmed = key.slice(0, bar) === "1";
    const lvl = Number(key.slice(bar + 1));
    ctx.globalAlpha = dimmed ? 0.15 : 1;
    ctx.fillStyle = paperShades[lvl];
    ctx.fill(p);
  }
  ctx.globalAlpha = 1;

  // 2. Layered directional graphite strokes batched by grade (2H, HB, 2B, 4B)
  //    and pressure bucket (0 light, 1 medium, 2 heavy).
  const gradePaths = {
    "2H": [new Path2D(), new Path2D(), new Path2D()],
    "HB": [new Path2D(), new Path2D(), new Path2D()],
    "2B": [new Path2D(), new Path2D(), new Path2D()],
    "4B": [new Path2D(), new Path2D(), new Path2D()],
  };
  const liftPath = new Path2D();

  const addGraphitePass = (grade, cx, cy, ang, count, spread, feather, bowAmt, rng) => {
    const buckets = gradePaths[grade];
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
      const pr = rng();
      const path = buckets[pr < 0.34 ? 0 : pr < 0.72 ? 1 : 2];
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
      const darkness = terrainDarkness(def);
      const cx = SQ3 * (c + half) * s + offX;
      const rng = hexRng(c * 3 + 17, r * 3 + 29);

      // Water gets calm horizontal strokes; land gets classic right-handed diagonal hatching.
      const isWater = kind === "waves";
      const baseAng = isWater
        ? -0.04 + (rng() - 0.5) * 0.12
        : -0.58 + (rng() - 0.5) * 0.22;

      // 2H: pale, finest light hatch — always present at every zoom so open/light areas read as sketched.
      const n2H = Math.max(2, Math.min(9, Math.round(s * (0.11 + (1 - darkness) * 0.08) + 2)));
      addGraphitePass("2H", cx, cy, baseAng + (rng() - 0.5) * 0.10, n2H, 0.84, 0.18, 0.07, rng);

      // HB: mid-gray body of the sketch.
      const nHB = Math.max(3, Math.min(11, Math.round(s * (0.12 + darkness * 0.09) + 2)));
      addGraphitePass("HB", cx, cy, baseAng, nHB, 0.84, 0.14, 0.08, rng);

      // 2B: darker, broader cross-hatch / deeper shade, heavier on darker terrains.
      const n2B = Math.max(1, Math.min(7, Math.round(s * (0.045 + darkness * 0.10) + (darkness > 0.38 ? 1.4 : 0.7))));
      const crossAng = baseAng + (isWater ? 0.08 : 0.42) + (rng() - 0.5) * 0.14;
      addGraphitePass("2B", cx, cy, crossAng, n2B, 0.78, 0.20, 0.10, rng);

      // 4B: near-black heaviest accent marks in darker/rugged terrains.
      const heavyTerrain = darkness >= 0.48 || kind === "ridges" || kind === "trees" || kind === "conifers" || kind === "jungle";
      if (heavyTerrain) {
        const n4B = Math.max(1, Math.min(4, Math.round(s * (0.035 + darkness * 0.055) + 0.5)));
        const accentAng = baseAng + (isWater ? 0.04 : 0.58) + (rng() - 0.5) * 0.16;
        addGraphitePass("4B", cx, cy, accentAng, n4B, 0.70, 0.28, 0.09, rng);
      }

      // Sparse cool paper-lift flecks so sketchbook paper breathes through the graphite.
      const liftAng = baseAng + (rng() - 0.5) * 0.7;
      const ldx = Math.cos(liftAng), ldy = Math.sin(liftAng);
      const lnx = -ldy, lny = ldx;
      const nLift = 1 + Math.floor(rng() * 3);
      for (let k = 0; k < nLift; k++) {
        const u = (rng() - 0.5) * 1.5 * s;
        const chord = hexChord(u, ldx, ldy, lnx, lny, s);
        if (!chord) continue;
        const span = chord[1] - chord[0];
        if (span < 0.2 * s) continue;
        const len = Math.min(span * 0.85, (0.09 + rng() * 0.22) * s);
        const v0 = chord[0] + rng() * (span - len);
        liftPath.moveTo(cx + u * lnx + v0 * ldx, cy + u * lny + v0 * ldy);
        liftPath.lineTo(cx + u * lnx + (v0 + len) * ldx, cy + u * lny + (v0 + len) * ldy);
      }
    }
  }

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const gradeName of ["2H", "HB", "2B", "4B"]) {
    const g = GRAPHITE_GRADES[gradeName];
    const buckets = gradePaths[gradeName];
    ctx.strokeStyle = g.color;
    for (let b = 0; b < 3; b++) {
      ctx.globalAlpha = g.alphas[b];
      ctx.lineWidth = Math.max(g.minW, s * g.widths[b]);
      ctx.stroke(buckets[b]);
    }
  }

  // Cool paper-lift flecks ride on top of the graphite.
  ctx.globalAlpha = 0.55;
  ctx.strokeStyle = GRAPHITE_PAPER;
  ctx.lineWidth = Math.max(0.7, s * 0.048);
  ctx.stroke(liftPath);
  ctx.restore();

  // 4. Neutral-gray cold-press paper tooth anchored to world coordinates.
  const paperTile = getGraphitePaperTile();
  if (paperTile) {
    const pat = ctx.createPattern(paperTile, "repeat");
    if (pat) {
      if (pat.setTransform && typeof DOMMatrix !== "undefined") {
        const grainScale = Math.max(0.55, Math.min(1.6, Math.sqrt(s / 18)));
        pat.setTransform(new DOMMatrix().translate(offX, offY).scale(grainScale, grainScale));
      }
      ctx.save();
      ctx.globalAlpha = focusTerrain ? 0.45 : 0.85;
      ctx.fillStyle = pat;
      ctx.fill(allHexPath);
      ctx.restore();
    }
  }

  // 5. Double-pass hand-sketched graphite terrain borders (4B primary, extra bold on coasts).
  if (!focusTerrain) {
    strokeGraphiteEdges(ctx, s, offX, offY, r0, r1, c0, c1, cols, rows, terrain, defOf, CORNER_X, CORNER_Y, hexRng, glyphKindOf);
  }

  // 6. Hand-sketched graphite terrain glyphs.
  drawGraphiteGlyphLayer(ctx, s, offX, offY, r0, r1, c0, c1, env);
}

function strokeGraphiteEdges(ctx, s, offX, offY, r0, r1, c0, c1, cols, rows, terrain, defOf, CORNER_X, CORNER_Y, hexRng, glyphKindOf) {
  const landPrimary = new Path2D();
  const landSecondary = new Path2D();
  const coastPrimary = new Path2D();
  const coastSecondary = new Path2D();

  const isWater = id => {
    const def = defOf[id];
    return def ? glyphKindOf(def) === "waves" : false;
  };

  const addEdge = (isCoast, x1, y1, x2, y2, seedA, seedB) => {
    const rng = hexRng(seedA, seedB);
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const mx = (x1 + x2) * 0.5, my = (y1 + y2) * 0.5;

    const p1 = isCoast ? coastPrimary : landPrimary;
    const w1 = (rng() - 0.5) * 0.11 * s;
    p1.moveTo(x1 + (rng() - 0.5) * 0.03 * s, y1 + (rng() - 0.5) * 0.03 * s);
    p1.quadraticCurveTo(mx + nx * w1, my + ny * w1,
      x2 + (rng() - 0.5) * 0.03 * s, y2 + (rng() - 0.5) * 0.03 * s);

    const p2 = isCoast ? coastSecondary : landSecondary;
    const w2 = (rng() - 0.5) * 0.13 * s;
    const off = (rng() - 0.5) * 0.05 * s;
    p2.moveTo(x1 + nx * off, y1 + ny * off);
    p2.quadraticCurveTo(mx + nx * (w2 + off), my + ny * (w2 + off),
      x2 - nx * off * 0.5, y2 - ny * off * 0.5);
  };

  for (let r = r0; r <= r1; r++) {
    const odd = r & 1;
    const seC = odd ? 1 : 0, swC = odd ? 0 : -1;
    const cy = 1.5 * r * s + offY;
    for (let c = c0; c <= c1; c++) {
      const id = terrain[r * cols + c];
      const wA = isWater(id);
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
        const isCoast = wA !== isWater(nid);
        addEdge(
          isCoast,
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

  const baseW = Math.max(1.0, Math.min(2.4, s * 0.105));
  const coastW = Math.max(1.4, Math.min(3.2, s * 0.145));

  // Secondary loose sketch pass (HB for land seams, 2B for coastlines)
  ctx.strokeStyle = GRAPHITE_GRADES["HB"].color;
  ctx.lineWidth = Math.max(0.6, baseW * 0.56);
  ctx.globalAlpha = 0.34;
  ctx.stroke(landSecondary);

  ctx.strokeStyle = GRAPHITE_GRADES["2B"].color;
  ctx.lineWidth = Math.max(0.85, coastW * 0.55);
  ctx.globalAlpha = 0.46;
  ctx.stroke(coastSecondary);

  // Primary bold 4B graphite borders
  ctx.strokeStyle = GRAPHITE_GRADES["4B"].color;
  ctx.lineWidth = baseW;
  ctx.globalAlpha = 0.68;
  ctx.stroke(landPrimary);

  ctx.lineWidth = coastW;
  ctx.globalAlpha = 0.88;
  ctx.stroke(coastPrimary);

  ctx.restore();
}

function drawGraphiteGlyphLayer(c, s, offX, offY, r0, r1, c0, c1, env) {
  const { map, defOf, focusTerrain, GLYPH_COUNTS, hexRng, glyphKindOf } = env;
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
      const n = GLYPH_COUNTS[kind];
      const rng = hexRng(col, r);
      const cx = SQ3 * (col + half) * s + offX;
      for (let i = 0; i < n; i++) {
        const ang = rng() * Math.PI * 2;
        const rad = 0.5 * s * Math.sqrt(rng());
        const x = cx + Math.cos(ang) * rad;
        const y = cy + Math.sin(ang) * rad;
        const sz = s * (0.4 + 0.22 * rng());
        const light = rng() < 0.22;
        drawGraphiteGlyph(c, kind, x, y, sz, light, rng);
      }
    }
  }
  c.restore();
}

function drawGraphiteGlyph(c, kind, x, y, sz, light, rng) {
  const g2H = GRAPHITE_GRADES["2H"].color;
  const gHB = GRAPHITE_GRADES["HB"].color;
  const g2B = GRAPHITE_GRADES["2B"].color;
  const g4B = GRAPHITE_GRADES["4B"].color;
  const outline = light ? g2B : g4B;
  const shade = light ? gHB : g2B;
  const lw = Math.max(0.85, sz * 0.092);
  c.lineWidth = lw;

  switch (kind) {
    case "trees":
    case "conifers": {
      const h = kind === "conifers" ? sz * 0.74 : sz * 0.56;
      const w = kind === "conifers" ? sz * 0.27 : sz * 0.35;
      const lean = (rng() - 0.5) * sz * 0.09;
      const topX = x + lean, topY = y - h;
      const leftX = x - w, rightX = x + w, baseY = y + h * 0.55;

      // Light paper lift inside the crown so sketched graphite lines stand out cleanly
      c.globalAlpha = 0.62;
      c.fillStyle = GRAPHITE_PAPER;
      c.beginPath();
      c.moveTo(topX, topY);
      c.quadraticCurveTo(x - w * 0.62, y - h * 0.05, leftX, baseY);
      c.quadraticCurveTo(x, baseY + h * 0.08, rightX, baseY);
      c.quadraticCurveTo(x + w * 0.62, y - h * 0.05, topX, topY);
      c.closePath();
      c.fill();

      // 2B diagonal crown shading ticks on the shaded right side
      c.strokeStyle = shade;
      c.lineWidth = Math.max(0.65, lw * 0.78);
      c.globalAlpha = 0.76;
      c.beginPath();
      c.moveTo(leftX * 0.65 + rightX * 0.35, baseY - h * 0.14);
      c.lineTo(rightX * 0.85 + leftX * 0.15, baseY - h * 0.52);
      c.moveTo(leftX * 0.35 + rightX * 0.65, baseY - h * 0.05);
      c.lineTo(rightX * 0.92 + leftX * 0.08, baseY - h * 0.26);
      c.stroke();

      // 4B sketched crown contour & trunk
      c.strokeStyle = outline;
      c.lineWidth = lw;
      c.globalAlpha = 0.88;
      c.beginPath();
      c.moveTo(topX, topY);
      c.lineTo(leftX + (rng() - 0.5) * lw, baseY);
      c.moveTo(topX, topY);
      c.lineTo(rightX + (rng() - 0.5) * lw, baseY);
      c.moveTo(x, baseY);
      c.lineTo(x + (rng() - 0.5) * sz * 0.05, baseY + sz * 0.20);
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    case "jungle": {
      const r = sz * 0.30;
      const ox = (rng() - 0.5) * r * 0.2;
      const oy = (rng() - 0.5) * r * 0.2;
      c.fillStyle = GRAPHITE_PAPER;
      c.globalAlpha = 0.58;
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();

      // 2B shaded inner crescent on lower-right rim
      c.strokeStyle = shade;
      c.lineWidth = Math.max(0.65, lw * 0.75);
      c.globalAlpha = 0.64;
      c.beginPath();
      c.arc(x + r * 0.1, y + r * 0.1, r * 0.66, 0.15, Math.PI * 0.95);
      c.stroke();

      // 4B leafy crown contour
      c.strokeStyle = outline;
      c.lineWidth = lw;
      c.globalAlpha = 0.82;
      c.beginPath();
      c.arc(x + ox, y + oy, r * 0.98, 0.35, Math.PI * 1.85);
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    case "ridges": {
      const lx = x - sz * 0.62, by = y + sz * 0.32;
      const p1x = x - sz * 0.18, p1y = y - sz * 0.42;
      const vx = x + sz * 0.08, vy = y + sz * 0.02;
      const p2x = x + sz * 0.34, p2y = y - sz * 0.28;
      const rx = x + sz * 0.66;

      // Crisp paper sunlit left slope so the peak reads starkly in black and white
      c.globalAlpha = 0.75;
      c.fillStyle = GRAPHITE_PAPER;
      c.beginPath();
      c.moveTo(lx, by);
      c.lineTo(p1x, p1y);
      c.lineTo(vx, by);
      c.closePath();
      c.fill();

      // Fine 2H sunlit slope tick
      c.strokeStyle = g2H;
      c.lineWidth = Math.max(0.5, lw * 0.55);
      c.globalAlpha = 0.68;
      c.beginPath();
      c.moveTo((lx + p1x) * 0.5, (by + p1y) * 0.52);
      c.lineTo(vx - sz * 0.18, by - sz * 0.06);
      c.stroke();

      // 2B shaded right flank hatching
      c.strokeStyle = shade;
      c.lineWidth = Math.max(0.75, lw * 0.85);
      c.globalAlpha = 0.78;
      c.beginPath();
      c.moveTo(p1x + sz * 0.04, p1y + sz * 0.14);
      c.lineTo(vx - sz * 0.03, by - sz * 0.16);
      c.moveTo(p1x + sz * 0.14, p1y + sz * 0.30);
      c.lineTo(vx + sz * 0.06, by - sz * 0.04);
      c.moveTo(p2x + sz * 0.02, p2y + sz * 0.10);
      c.lineTo(rx - sz * 0.12, by - sz * 0.04);
      c.stroke();

      // Bold 4B ridge silhouette
      c.strokeStyle = outline;
      c.lineWidth = Math.max(1.0, lw * 1.15);
      c.globalAlpha = 0.92;
      c.beginPath();
      c.moveTo(lx, by);
      c.quadraticCurveTo((lx + p1x) * 0.5 - sz * 0.04, (by + p1y) * 0.5, p1x, p1y);
      c.lineTo(vx, vy);
      c.lineTo(p2x, p2y);
      c.quadraticCurveTo((p2x + rx) * 0.5 + sz * 0.04, (p2y + by) * 0.5, rx, by);
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    case "bumps": {
      c.strokeStyle = outline;
      c.globalAlpha = 0.80;
      c.beginPath();
      c.arc(x, y + sz * 0.28, sz * 0.42, Math.PI * 1.04, Math.PI * 1.96);
      c.stroke();
      c.strokeStyle = shade;
      c.lineWidth = Math.max(0.6, lw * 0.7);
      c.globalAlpha = 0.60;
      c.beginPath();
      c.moveTo(x + sz * 0.06, y - sz * 0.08);
      c.lineTo(x + sz * 0.22, y + sz * 0.14);
      c.moveTo(x + sz * 0.18, y - sz * 0.02);
      c.lineTo(x + sz * 0.34, y + sz * 0.18);
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    case "waves": {
      c.strokeStyle = shade;
      c.globalAlpha = 0.72;
      const dy = (rng() - 0.5) * sz * 0.08;
      c.beginPath();
      c.moveTo(x - sz * 0.52, y + dy);
      c.quadraticCurveTo(x - sz * 0.24, y - sz * 0.26, x, y);
      c.quadraticCurveTo(x + sz * 0.24, y - sz * 0.26, x + sz * 0.52, y - dy);
      c.stroke();
      c.strokeStyle = g2H;
      c.globalAlpha = 0.62;
      c.lineWidth = Math.max(0.5, lw * 0.62);
      c.beginPath();
      c.moveTo(x - sz * 0.34, y + sz * 0.14);
      c.quadraticCurveTo(x, y + sz * 0.02, x + sz * 0.34, y + sz * 0.14);
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    case "grass": {
      c.strokeStyle = gHB;
      c.globalAlpha = 0.78;
      const tilt = (rng() - 0.5) * sz * 0.14;
      c.beginPath();
      c.moveTo(x - sz * 0.20, y + sz * 0.25);
      c.quadraticCurveTo(x - sz * 0.24, y, x - sz * 0.32 + tilt, y - sz * 0.18);
      c.moveTo(x + sz * 0.20, y + sz * 0.25);
      c.quadraticCurveTo(x + sz * 0.24, y, x + sz * 0.32 + tilt, y - sz * 0.18);
      c.stroke();
      c.strokeStyle = shade;
      c.beginPath();
      c.moveTo(x, y + sz * 0.30);
      c.quadraticCurveTo(x + tilt * 0.4, y, x + tilt, y - sz * 0.28);
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    case "tufts":
    case "frost": {
      c.strokeStyle = gHB;
      c.globalAlpha = 0.72;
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
      c.strokeStyle = shade;
      c.globalAlpha = 0.74;
      c.beginPath();
      c.arc(x, y + sz * 0.30, sz * 0.42, Math.PI * 1.14, Math.PI * 1.86);
      c.stroke();
      c.strokeStyle = g2H;
      c.globalAlpha = 0.60;
      c.lineWidth = Math.max(0.5, lw * 0.60);
      c.beginPath();
      c.moveTo(x + sz * 0.05, y - sz * 0.04);
      c.lineTo(x + sz * 0.24, y + sz * 0.10);
      c.stroke();
      c.fillStyle = shade;
      c.globalAlpha = 0.62;
      c.beginPath();
      c.arc(x + sz * 0.30, y - sz * 0.22, Math.max(0.7, sz * 0.065), 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 1;
      break;
    }
    case "reeds": {
      c.strokeStyle = outline;
      c.globalAlpha = 0.82;
      c.beginPath();
      c.moveTo(x, y + sz * 0.30);
      c.quadraticCurveTo(x - sz * 0.08, y, x + sz * 0.04, y - sz * 0.32);
      c.moveTo(x + sz * 0.04, y - sz * 0.32);
      c.lineTo(x + sz * 0.20, y - sz * 0.44);
      c.stroke();
      c.strokeStyle = gHB;
      c.globalAlpha = 0.70;
      c.beginPath();
      c.moveTo(x - sz * 0.18, y + sz * 0.32);
      c.quadraticCurveTo(x, y + sz * 0.28, x + sz * 0.20, y + sz * 0.32);
      c.stroke();
      c.globalAlpha = 1;
      break;
    }
    default: {
      c.fillStyle = shade;
      c.globalAlpha = 0.68;
      c.beginPath();
      c.arc(x, y, Math.max(0.8, sz * 0.12), 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 1;
    }
  }
}

// Render roads in Pencil (graphite) mode:
//   1. Cool light sketchbook paper road ribbon so roads lift cleanly off terrain hatching
//   2. Layered longitudinal graphite strokes (2H light, HB body, 2B deep shade)
//   3. Sparse cool paper-lift flecks + neutral-gray cold-press paper tooth over the road union
//   4. Hand-sketched double-pass graphite borders (4B primary, HB secondary) + 2B seam ticks
export function drawPencilRoads(ctx, layout, view, env) {
  const { SHADE_AMTS, mottleLevel, hexRng, tick, step } = env;
  const s = view.scale;
  const paperShades = getGraphitePaperShades(SHADE_AMTS);

  const roadMask = new Path2D();
  const gradePaths = {
    "2H": [new Path2D(), new Path2D(), new Path2D()],
    "HB": [new Path2D(), new Path2D(), new Path2D()],
    "2B": [new Path2D(), new Path2D(), new Path2D()],
  };
  const liftPath = new Path2D();
  const edgePrimary = new Path2D();
  const edgeSecondary = new Path2D();
  const tickPath = new Path2D();

  const cellBaseFill = (col, row) => paperShades[mottleLevel(col, row)];

  const addQuad = (p, ax, ay, bx, by, nx, ny, hw) => {
    p.moveTo(ax + nx * hw, ay + ny * hw);
    p.lineTo(bx + nx * hw, by + ny * hw);
    p.lineTo(bx - nx * hw, by - ny * hw);
    p.lineTo(ax - nx * hw, ay - ny * hw);
    p.closePath();
  };

  const fillQuad = (ax, ay, bx, by, nx, ny, hw, fill) => {
    ctx.beginPath();
    ctx.moveTo(ax + nx * hw, ay + ny * hw);
    ctx.lineTo(bx + nx * hw, by + ny * hw);
    ctx.lineTo(bx - nx * hw, by - ny * hw);
    ctx.lineTo(ax - nx * hw, ay - ny * hw);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    addQuad(roadMask, ax, ay, bx, by, nx, ny, hw);
  };

  const fillArcBand = (ox, oy, r, aStart, aEnd, ccw, hw, fill) => {
    const inner = Math.max(0.5, r - hw);
    ctx.beginPath();
    ctx.arc(ox, oy, r + hw, aStart, aEnd, ccw);
    ctx.arc(ox, oy, inner, aEnd, aStart, !ccw);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    roadMask.moveTo(ox + Math.cos(aStart) * (r + hw), oy + Math.sin(aStart) * (r + hw));
    roadMask.arc(ox, oy, r + hw, aStart, aEnd, ccw);
    roadMask.arc(ox, oy, inner, aEnd, aStart, !ccw);
    roadMask.closePath();
  };

  const inBranchOf = (th, ex, ey, skipNIdx = -1) => {
    for (const br of th.branches) {
      if (br.nIdx === skipNIdx) continue;
      if (br.len > 1e-3 && segDist(ex, ey, br.kx, br.ky, br.ex, br.ey) < br.hw) return true;
      if (br.fillet && arcDist(ex, ey, br.fillet) < br.hw) return true;
    }
    return false;
  };

  const inDominantOf = (th, idx, ex, ey) => {
    if (th.straight && segDist(ex, ey, th.straight.ax, th.straight.ay, th.straight.bx, th.straight.by) < th.hw) {
      return true;
    }
    const f0 = layout.edgeFillets.get(edgeKey(idx, th.n0));
    if (f0 && arcDist(ex, ey, f0) < th.hw) return true;
    const f1 = layout.edgeFillets.get(edgeKey(idx, th.n1));
    if (f1 && arcDist(ex, ey, f1) < th.hw) return true;
    return false;
  };

  const pickBucket = (grade, rng) => {
    const pr = rng();
    return gradePaths[grade][pr < 0.34 ? 0 : pr < 0.72 ? 1 : 2];
  };

  const addStraightGraphiteStrokes = (ax, ay, bx, by, nx, ny, hw, rng) => {
    // HB longitudinal body strokes
    const nBody = Math.max(2, Math.min(6, Math.round(hw / (0.045 * s) + 1)));
    for (let k = 0; k < nBody; k++) {
      const f = nBody === 1 ? 0 : ((k + 0.5) / nBody - 0.5) * 1.65;
      const off1 = (f + (rng() - 0.5) * 0.28) * hw;
      const off2 = (f + (rng() - 0.5) * 0.28) * hw;
      const t0 = (rng() - 0.35) * 0.08;
      const t1 = 1 - (rng() - 0.35) * 0.08;
      const x1 = ax + (bx - ax) * t0 + nx * off1;
      const y1 = ay + (by - ay) * t0 + ny * off1;
      const x2 = ax + (bx - ax) * t1 + nx * off2;
      const y2 = ay + (by - ay) * t1 + ny * off2;
      const bow = (rng() - 0.5) * hw * 0.35;
      const p = pickBucket("HB", rng);
      p.moveTo(x1, y1);
      p.quadraticCurveTo((x1 + x2) * 0.5 + nx * bow, (y1 + y2) * 0.5 + ny * bow, x2, y2);
    }

    // 2B darker edge/rut strokes
    const nDeep = Math.max(1, Math.min(4, Math.round(hw / (0.075 * s))));
    for (let k = 0; k < nDeep; k++) {
      const off = (rng() - 0.5) * 1.6 * hw;
      const t0 = rng() * 0.18;
      const t1 = 1 - rng() * 0.18;
      const x1 = ax + (bx - ax) * t0 + nx * off;
      const y1 = ay + (by - ay) * t0 + ny * off;
      const x2 = ax + (bx - ax) * t1 + nx * (off + (rng() - 0.5) * hw * 0.3);
      const y2 = ay + (by - ay) * t1 + ny * (off + (rng() - 0.5) * hw * 0.3);
      const bow = (rng() - 0.5) * hw * 0.3;
      const p = pickBucket("2B", rng);
      p.moveTo(x1, y1);
      p.quadraticCurveTo((x1 + x2) * 0.5 + nx * bow, (y1 + y2) * 0.5 + ny * bow, x2, y2);
    }

    // 2H fine center highlight stroke
    const off = (rng() - 0.5) * 0.65 * hw;
    const t0 = rng() * 0.14, t1 = 1 - rng() * 0.14;
    const x1 = ax + (bx - ax) * t0 + nx * off;
    const y1 = ay + (by - ay) * t0 + ny * off;
    const x2 = ax + (bx - ax) * t1 + nx * (off + (rng() - 0.5) * hw * 0.25);
    const y2 = ay + (by - ay) * t1 + ny * (off + (rng() - 0.5) * hw * 0.25);
    const lightP = pickBucket("2H", rng);
    lightP.moveTo(x1, y1);
    lightP.quadraticCurveTo((x1 + x2) * 0.5 + nx * (rng() - 0.5) * hw * 0.25,
      (y1 + y2) * 0.5 + ny * (rng() - 0.5) * hw * 0.25, x2, y2);

    // Sparse cool paper-lift flecks
    const nLift = rng() < 0.55 ? 1 + Math.floor(rng() * 2) : 0;
    for (let k = 0; k < nLift; k++) {
      const lOff = (rng() - 0.5) * 1.4 * hw;
      const lt0 = 0.08 + rng() * 0.5;
      const lt1 = Math.min(1, lt0 + 0.12 + rng() * 0.3);
      const wobble = (rng() - 0.5) * hw * 0.25;
      liftPath.moveTo(ax + (bx - ax) * lt0 + nx * lOff, ay + (by - ay) * lt0 + ny * lOff);
      liftPath.lineTo(ax + (bx - ax) * lt1 + nx * (lOff + wobble), ay + (by - ay) * lt1 + ny * (lOff + wobble));
    }
  };

  const addStraightEdgesAndTicks = (ax, ay, bx, by, nx, ny, len, hw, rng, skip) => {
    const ux = (bx - ax) / (len || 1), uy = (by - ay) / (len || 1);
    const segs = Math.max(1, Math.round(len / Math.max(0.28 * s, 6)));
    for (const side of [1, -1]) {
      for (let i = 0; i < segs; i++) {
        const f0 = i / segs, f1 = (i + 1) / segs;
        const fm = (f0 + f1) * 0.5;
        const mx = ax + (bx - ax) * fm + side * nx * hw;
        const my = ay + (by - ay) * fm + side * ny * hw;
        if (skip && skip(mx, my)) continue;
        const x1 = ax + (bx - ax) * f0 + side * nx * hw;
        const y1 = ay + (by - ay) * f0 + side * ny * hw;
        const x2 = ax + (bx - ax) * f1 + side * nx * hw;
        const y2 = ay + (by - ay) * f1 + side * ny * hw;
        const w1 = (rng() - 0.5) * 0.042 * s;
        edgePrimary.moveTo(x1 + nx * (rng() - 0.5) * 0.018 * s, y1 + ny * (rng() - 0.5) * 0.018 * s);
        edgePrimary.quadraticCurveTo(mx + nx * w1, my + ny * w1,
          x2 + nx * (rng() - 0.5) * 0.018 * s, y2 + ny * (rng() - 0.5) * 0.018 * s);
        const w2 = (rng() - 0.5) * 0.055 * s;
        const off = (rng() - 0.5) * 0.025 * s;
        edgeSecondary.moveTo(x1 + nx * off, y1 + ny * off);
        edgeSecondary.quadraticCurveTo(mx + nx * (w2 + off), my + ny * (w2 + off), x2 - nx * off * 0.5, y2 - ny * off * 0.5);
      }
    }

    const count = Math.round(len / step);
    for (let k = 0; k < count; k++) {
      const f = Math.max(0.02, Math.min(0.98, (k + 0.5 + (rng() - 0.5) * 0.24) / count));
      const px = ax + (bx - ax) * f, py = ay + (by - ay) * f;
      for (const side of [1, -1]) {
        const ex = px + side * nx * hw, ey = py + side * ny * hw;
        if (skip && skip(ex, ey)) continue;
        const tLen = tick * (0.76 + rng() * 0.44);
        const slant = (rng() - 0.5) * 0.34;
        const tdx = (side * nx + ux * slant) * tLen;
        const tdy = (side * ny + uy * slant) * tLen;
        tickPath.moveTo(ex - tdx, ey - tdy);
        tickPath.lineTo(ex + tdx, ey + tdy);
      }
    }
  };

  const addArcGraphiteStrokes = (f, aStart, aEnd, rng) => {
    const sweep = aEnd - aStart;
    const traceWobblyArc = (path, rOff, startFrac, endFrac) => {
      const r = Math.max(1, f.radius + rOff);
      const a0 = aStart + sweep * startFrac;
      const a1 = aStart + sweep * endFrac;
      const am = (a0 + a1) * 0.5;
      const rMid = r + (rng() - 0.5) * f.hw * 0.30;
      const x0 = f.ox + Math.cos(a0) * r, y0 = f.oy + Math.sin(a0) * r;
      const x1 = f.ox + Math.cos(a1) * r, y1 = f.oy + Math.sin(a1) * r;
      const halfAng = (a1 - a0) * 0.5;
      const ctrlR = rMid / Math.max(0.5, Math.cos(halfAng));
      path.moveTo(x0, y0);
      path.quadraticCurveTo(f.ox + Math.cos(am) * ctrlR, f.oy + Math.sin(am) * ctrlR, x1, y1);
    };

    const nBody = Math.max(2, Math.min(6, Math.round(f.hw / (0.045 * s) + 1)));
    for (let k = 0; k < nBody; k++) {
      const frac = nBody === 1 ? 0 : ((k + 0.5) / nBody - 0.5) * 1.65;
      traceWobblyArc(pickBucket("HB", rng),
        (frac + (rng() - 0.5) * 0.25) * f.hw, (rng() - 0.35) * 0.08, 1 - (rng() - 0.35) * 0.08);
    }
    const nDeep = Math.max(1, Math.min(4, Math.round(f.hw / (0.075 * s))));
    for (let k = 0; k < nDeep; k++) {
      traceWobblyArc(pickBucket("2B", rng), (rng() - 0.5) * 1.6 * f.hw, rng() * 0.16, 1 - rng() * 0.16);
    }
    traceWobblyArc(pickBucket("2H", rng), (rng() - 0.5) * 0.65 * f.hw, rng() * 0.14, 1 - rng() * 0.14);

    if (rng() < 0.5) {
      const a0 = f.a1 + f.sweep * (0.15 + rng() * 0.5);
      const a1 = a0 + f.sweep * (0.08 + rng() * 0.18);
      const r = Math.max(1, f.radius + (rng() - 0.5) * f.hw);
      liftPath.moveTo(f.ox + Math.cos(a0) * r, f.oy + Math.sin(a0) * r);
      liftPath.lineTo(f.ox + Math.cos(a1) * r, f.oy + Math.sin(a1) * r);
    }
  };

  for (const st of layout.straights) {
    fillQuad(st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.hw, cellBaseFill(st.col, st.row));
    const rng = hexRng(st.col * 5 + 31, st.row * 5 + 47);
    addStraightGraphiteStrokes(st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.hw, rng);
    const th = layout.through.get(st.idx);
    const skip = th && th.branches.length ? (ex, ey) => inBranchOf(th, ex, ey) : null;
    addStraightEdgesAndTicks(st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.len, st.hw, rng, skip);
  }

  for (const br of layout.branches) {
    if (br.len <= 1e-3) continue;
    fillQuad(br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.hw, cellBaseFill(br.col, br.row));
    const rng = hexRng(br.col * 7 + br.nIdx, br.row * 7 + 53);
    addStraightGraphiteStrokes(br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.hw, rng);
    const th = layout.through.get(br.idx);
    const skip = (ex, ey) => inDominantOf(th, br.idx, ex, ey) || inBranchOf(th, ex, ey, br.nIdx);
    addStraightEdgesAndTicks(br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.len, br.hw, rng, skip);
  }

  for (const f of layout.fillets) {
    const uFill = cellBaseFill(f.uCol, f.uRow);
    const vFill = cellBaseFill(f.vCol, f.vRow);
    if (uFill === vFill) {
      fillArcBand(f.ox, f.oy, f.radius, f.a1, f.a2, f.ccw, f.hw, uFill);
    } else {
      fillArcBand(f.ox, f.oy, f.radius, f.a1, f.aMid, f.ccw, f.hw, uFill);
      fillArcBand(f.ox, f.oy, f.radius, f.aMid, f.a2, f.ccw, f.hw, vFill);
    }

    const rngU = hexRng(f.uCol * 11 + f.vCol, f.uRow * 11 + f.vRow);
    const rngV = hexRng(f.vCol * 13 + f.uCol, f.vRow * 13 + f.uRow);
    addArcGraphiteStrokes(f, f.a1, f.aMid, rngU);
    addArcGraphiteStrokes(f, f.aMid, f.a2, rngV);

    const uTh = layout.through.get(f.uIdx);
    const vTh = layout.through.get(f.vIdx);
    const skipArcPoint = (onU, ex, ey) => {
      const th = onU ? uTh : vTh;
      if (!th || !th.branches.length) return false;
      const cellIdx = onU ? f.uIdx : f.vIdx;
      const otherIdx = onU ? f.vIdx : f.uIdx;
      const isBranch = onU ? f.uIsBranch : f.vIsBranch;
      return isBranch
        ? (inDominantOf(th, cellIdx, ex, ey) || inBranchOf(th, ex, ey, otherIdx))
        : inBranchOf(th, ex, ey);
    };

    const arcLen = f.radius * f.theta;
    const edgeSegs = Math.max(2, Math.round(arcLen / Math.max(0.26 * s, 6)));
    for (const side of [1, -1]) {
      const edgeR = Math.max(0.5, f.radius + side * f.hw);
      for (let i = 0; i < edgeSegs; i++) {
        const f0 = i / edgeSegs, f1 = (i + 1) / edgeSegs, fm = (f0 + f1) * 0.5;
        const onU = fm < 0.5;
        const rng = onU ? rngU : rngV;
        const a0 = f.a1 + f.sweep * f0, a1 = f.a1 + f.sweep * f1, am = f.a1 + f.sweep * fm;
        const mx = f.ox + Math.cos(am) * edgeR, my = f.oy + Math.sin(am) * edgeR;
        if (skipArcPoint(onU, mx, my)) continue;
        const x0 = f.ox + Math.cos(a0) * edgeR, y0 = f.oy + Math.sin(a0) * edgeR;
        const x1 = f.ox + Math.cos(a1) * edgeR, y1 = f.oy + Math.sin(a1) * edgeR;
        const w1 = (rng() - 0.5) * 0.040 * s;
        const cmx = f.ox + Math.cos(am) * (edgeR + w1), cmy = f.oy + Math.sin(am) * (edgeR + w1);
        edgePrimary.moveTo(x0, y0);
        edgePrimary.quadraticCurveTo(cmx, cmy, x1, y1);
        const w2 = (rng() - 0.5) * 0.055 * s;
        const off = (rng() - 0.5) * 0.022 * s;
        edgeSecondary.moveTo(f.ox + Math.cos(a0) * (edgeR + off), f.oy + Math.sin(a0) * (edgeR + off));
        edgeSecondary.quadraticCurveTo(f.ox + Math.cos(am) * (edgeR + off + w2), f.oy + Math.sin(am) * (edgeR + off + w2),
          f.ox + Math.cos(a1) * (edgeR - off * 0.5), f.oy + Math.sin(a1) * (edgeR - off * 0.5));
      }
    }

    const count = Math.round(arcLen / step);
    for (let k = 0; k < count; k++) {
      const frac = Math.max(0.02, Math.min(0.98, (k + 0.5 + (rngU() - 0.5) * 0.24) / count));
      const onU = frac < 0.5;
      const rng = onU ? rngU : rngV;
      const ang = f.a1 + f.sweep * frac;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const tx = -sa, ty = ca;
      for (const side of [1, -1]) {
        const edgeR = f.radius + side * f.hw;
        const ex = f.ox + ca * edgeR, ey = f.oy + sa * edgeR;
        if (skipArcPoint(onU, ex, ey)) continue;
        const tLen = tick * (0.76 + rng() * 0.44);
        const slant = (rng() - 0.5) * 0.34;
        const dx = (ca + tx * slant) * tLen;
        const dy = (sa + ty * slant) * tLen;
        tickPath.moveTo(ex - dx, ey - dy);
        tickPath.lineTo(ex + dx, ey + dy);
      }
    }
  }

  for (const hub of layout.hubs) {
    const fill = cellBaseFill(hub.col, hub.row);
    const rng = hexRng(hub.col * 17 + 7, hub.row * 17 + 19);

    ctx.beginPath();
    ctx.arc(hub.cx, hub.cy, hub.hw, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    roadMask.moveTo(hub.cx + hub.hw, hub.cy);
    roadMask.arc(hub.cx, hub.cy, hub.hw, 0, Math.PI * 2);

    const hAng = -0.5 + (rng() - 0.5) * 0.6;
    const hdx = Math.cos(hAng), hdy = Math.sin(hAng);
    const hnx = -hdy, hny = hdx;
    for (let k = -1; k <= 1; k++) {
      const off = k * hub.hw * 0.42;
      const span = Math.sqrt(Math.max(0.1, hub.hw * hub.hw - off * off)) * 0.85;
      const p = pickBucket("HB", rng);
      p.moveTo(hub.cx + hnx * off - hdx * span, hub.cy + hny * off - hdy * span);
      p.lineTo(hub.cx + hnx * off + hdx * span, hub.cy + hny * off + hdy * span);
    }

    const nLift = 1 + Math.floor(rng() * 2);
    for (let k = 0; k < nLift; k++) {
      const a = rng() * Math.PI * 2;
      const rr = hub.hw * (0.15 + rng() * 0.6);
      const hx = hub.cx + Math.cos(a) * rr, hy = hub.cy + Math.sin(a) * rr;
      const tang = a + Math.PI / 2 + (rng() - 0.5) * 0.6;
      const tl = hub.hw * (0.18 + rng() * 0.3);
      const tdx = Math.cos(tang) * tl, tdy = Math.sin(tang) * tl;
      liftPath.moveTo(hx - tdx, hy - tdy);
      liftPath.lineTo(hx + tdx, hy + tdy);
    }

    for (let j = 0; j < hub.spokes.length; j++) {
      const sp = hub.spokes[j];
      if (sp.len <= 1e-3) continue;
      fillQuad(hub.cx, hub.cy, sp.ex, sp.ey, sp.nx, sp.ny, sp.hw, fill);
      addStraightGraphiteStrokes(hub.cx, hub.cy, sp.ex, sp.ey, sp.nx, sp.ny, sp.hw, rng);
      const skip = (ex, ey) => {
        if (Math.hypot(ex - hub.cx, ey - hub.cy) < hub.hw) return true;
        for (let m = 0; m < hub.spokes.length; m++) {
          if (m === j) continue;
          if (segDist(ex, ey, hub.cx, hub.cy, hub.spokes[m].mx, hub.spokes[m].my) < hub.spokes[m].hw) {
            return true;
          }
        }
        return false;
      };
      addStraightEdgesAndTicks(hub.cx, hub.cy, sp.ex, sp.ey, sp.nx, sp.ny, sp.len, sp.hw, rng, skip);
    }

    if (hub.spokes.length === 1) {
      const sp = hub.spokes[0];
      const ang = Math.atan2(sp.ey - hub.cy, sp.ex - hub.cx);
      const a0 = ang + Math.PI * 0.5, a1 = ang + Math.PI * 1.5;
      edgePrimary.moveTo(hub.cx + Math.cos(a0) * hub.hw, hub.cy + Math.sin(a0) * hub.hw);
      edgePrimary.arc(hub.cx, hub.cy, hub.hw, a0, a1, false);
    }
  }

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const roadSpecs = [
    ["2H", [0.22, 0.34, 0.46], [0.024, 0.036, 0.052], 0.45],
    ["HB", [0.26, 0.40, 0.54], [0.042, 0.064, 0.092], 0.70],
    ["2B", [0.24, 0.38, 0.52], [0.055, 0.082, 0.115], 0.90],
  ];
  for (const [gradeName, alphas, widthAmts, minW] of roadSpecs) {
    ctx.strokeStyle = GRAPHITE_GRADES[gradeName].color;
    const buckets = gradePaths[gradeName];
    for (let b = 0; b < 3; b++) {
      ctx.globalAlpha = alphas[b];
      ctx.lineWidth = Math.max(minW, s * widthAmts[b]);
      ctx.stroke(buckets[b]);
    }
  }

  ctx.globalAlpha = 0.52;
  ctx.strokeStyle = GRAPHITE_PAPER;
  ctx.lineWidth = Math.max(0.6, s * 0.042);
  ctx.stroke(liftPath);

  const paperTile = getGraphitePaperTile();
  if (paperTile) {
    const pat = ctx.createPattern(paperTile, "repeat");
    if (pat) {
      if (pat.setTransform && typeof DOMMatrix !== "undefined") {
        const grainScale = Math.max(0.55, Math.min(1.6, Math.sqrt(s / 18)));
        pat.setTransform(new DOMMatrix().translate(view.offX, view.offY).scale(grainScale, grainScale));
      }
      ctx.globalAlpha = 0.80;
      ctx.fillStyle = pat;
      ctx.fill(roadMask);
    }
  }

  // Hand-sketched road borders (HB secondary, 4B primary) + 2B seam ticks
  ctx.strokeStyle = GRAPHITE_GRADES["HB"].color;
  ctx.globalAlpha = 0.38;
  ctx.lineWidth = Math.max(0.55, Math.min(1.4, s * 0.026));
  ctx.stroke(edgeSecondary);

  ctx.strokeStyle = GRAPHITE_GRADES["4B"].color;
  ctx.globalAlpha = 0.78;
  ctx.lineWidth = Math.max(0.85, Math.min(2.2, s * 0.042));
  ctx.stroke(edgePrimary);

  ctx.strokeStyle = GRAPHITE_GRADES["2B"].color;
  ctx.globalAlpha = 0.56;
  ctx.lineWidth = Math.max(0.65, Math.min(1.6, s * 0.032));
  ctx.stroke(tickPath);
  ctx.restore();
}
