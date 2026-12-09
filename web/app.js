"use strict";
import { drawRegionLabels, roadTextZoomFactor, textZoomFactor } from "./region-labels.js";
import {
  arcDist, buildRoadLayout, edgeKey, ROAD_TICK, roadHalfWidth, segDist,
} from "./roads.js";
import { DEFAULT_ROAD_SIZE } from "../convex/features.ts";
import { ConvexClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import {
  initEditor, setEditActive, editorPointerDown, editorPointerMove,
  editorPointerUp, editorClick, editorDoubleClick, editorKeyDown,
  drawEditorOverlay, editorMapApplied, editorPainting, editorClearSelection,
  startNewMapEditing,
} from "./editor.js";
import { TOKEN_COLORS, effectiveTokenColor } from "../convex/tokenColors.ts";
import { initNewMap } from "./new-map.js";
import {
  drawColoredPencilRoads, drawColoredPencilTerrainRange, drawMarioWorldCities,
  drawMarioWorldRoads, drawMarioWorldTerrainRange, drawPencilRoads,
  drawPencilTerrainRange, normalizeRenderMode,
} from "./render-modes.js";

// Overworld Atlas — hex map viewer: pan, zoom, hover info, route measurement.
// Maps are loaded and updated through Convex subscriptions.
// Edit mode lives in editor.js; initEditor() below hands it the viewer state.

const SQ3 = Math.sqrt(3);
const MAPS = {};
const convexUrl = import.meta.env.VITE_CONVEX_URL;
const client = convexUrl ? new ConvexClient(convexUrl) : null;
const api = Object.fromEntries(["list", "get", "put", "create", "setTerrain", "editFeatures", "setRenderMode"].map(
  name => [name, makeFunctionReference(`maps:${name}`)]));
const tokenApi = Object.fromEntries(["list", "add", "move", "rename", "setColor", "remove"].map(
  name => [name, makeFunctionReference(`tokens:${name}`)]));
let selectedSlug = null;
let newMapToEdit = null;
let stopMapSubscription = null;
let stopTokenSubscription = null;

const canvas = document.getElementById("map");
const ctx = canvas.getContext("2d");
const mapSelect = document.getElementById("mapSelect");
const mapInfo = document.getElementById("mapInfo");
const legendEl = document.getElementById("legend");
const hexInfoEl = document.getElementById("hexInfo");
const measureInfoEl = document.getElementById("measureInfo");
const measureToggle = document.getElementById("measureToggle");
const fileInput = document.getElementById("fileInput");
const addTokenBtn = document.getElementById("addToken");
const tokenListEl = document.getElementById("tokenList");
const tokenEmptyEl = document.getElementById("tokenEmpty");
const tokenEditorEl = document.getElementById("tokenEditor");
const tokenNameEl = document.getElementById("tokenName");
const tokenHexEl = document.getElementById("tokenHex");
const tokenColorsEl = document.getElementById("tokenColors");
const tokenErrorEl = document.getElementById("tokenError");

// Unit hex corners, pointy-top: angles 30° + k·60°.
const CORNER_X = [], CORNER_Y = [];
for (let k = 0; k < 6; k++) {
  const a = Math.PI / 6 + k * Math.PI / 3;
  CORNER_X.push(Math.cos(a));
  CORNER_Y.push(Math.sin(a));
}

let map = null;            // current map object
let colorOf = {};          // terrain id -> css color
let nameOf = {};           // terrain id -> display name
let view = { scale: 8, offX: 0, offY: 0 };
let hover = null;          // {col, row}
let pins = [];             // [{col, row}]
let focusTerrain = null;   // legend isolation
let drawQueued = false;
let dragState = null;
let defOf = {};           // terrain id -> terrain def (color + texture)
let tokens = [];           // [{_id, name, col, row}] for the selected map
let selectedTokenId = null;
let pendingTokenSelect = null;  // id of a token we just added, to select on arrival
const tokenAnims = new Map();    // token id -> {fromX, fromY, toCol, toRow, start, dur, shift} (world units)
const terrainDirty = new Set();  // cells repainted since the cache last synced
let countsDirty = false;   // legend counts need refreshing

// ---------------------------------------------------------------- coordinates

// World units: one hex has radius 1. Odd rows shifted right half a column.
function worldOf(col, row) {
  return { x: SQ3 * (col + 0.5 * (row & 1)), y: 1.5 * row };
}

// Fractional axial (q, r) -> nearest odd-r offset cell, via cube rounding.
function roundAxial(fq, fr) {
  const x = fq, z = fr, y = -x - z;
  let rx = Math.round(x), ry = Math.round(y), rz = Math.round(z);
  const dx = Math.abs(rx - x), dy = Math.abs(ry - y), dz = Math.abs(rz - z);
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy > dz) ry = -rx - rz;
  else rz = -rx - ry;
  const row = rz;
  const col = rx + (row - (row & 1)) / 2;
  return { col, row };
}

// Screen px -> hex coords (odd-r offset), via pointy-top axial + cube rounding.
function screenToHex(sx, sy) {
  const wx = (sx - view.offX) / view.scale;
  const wy = (sy - view.offY) / view.scale;
  return roundAxial((SQ3 / 3) * wx - wy / 3, (2 / 3) * wy);
}

// Contiguous hex cells on the straight line from one cell to another,
// both ends included (cube lerp; the nudge breaks ties consistently).
function hexLine(c1, r1, c2, r2) {
  const n = hexDistance(c1, r1, c2, r2);
  const q1 = c1 - (r1 - (r1 & 1)) / 2 + 1e-6, s1 = r1 + 2e-6;
  const q2 = c2 - (r2 - (r2 & 1)) / 2 + 1e-6, s2 = r2 + 2e-6;
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = n ? i / n : 0;
    const h = roundAxial(q1 + (q2 - q1) * t, s1 + (s2 - s1) * t);
    out.push([h.col, h.row]);
  }
  return out;
}

// In-map cells within `radius` hexes of a cell (radius 0 = the cell itself).
function hexesWithin(col, row, radius) {
  const out = [];
  const q0 = col - (row - (row & 1)) / 2;
  for (let dr = -radius; dr <= radius; dr++) {
    const lo = Math.max(-radius, -dr - radius), hi = Math.min(radius, -dr + radius);
    const r = row + dr;
    for (let dq = lo; dq <= hi; dq++) {
      const c = q0 + dq + (r - (r & 1)) / 2;
      if (inMap(c, r)) out.push([c, r]);
    }
  }
  return out;
}

// Hex distance between two odd-r offset cells (via axial cube distance).
function hexDistance(c1, r1, c2, r2) {
  const q1 = c1 - (r1 - (r1 & 1)) / 2;
  const q2 = c2 - (r2 - (r2 & 1)) / 2;
  const dq = q1 - q2, dr = r1 - r2;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

function inMap(col, row) {
  return map && col >= 0 && col < map.meta.cols && row >= 0 && row < map.meta.rows;
}

function fmt(n) {
  if (Number.isInteger(n)) return n.toLocaleString();
  return (Math.round(n * 10) / 10).toLocaleString();
}

// ---------------------------------------------------------------- drawing

function scheduleDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
}

let terrainCache = null;

function currentRenderMode() {
  return normalizeRenderMode(map && map.meta && map.meta.renderMode);
}

function setRenderModeLocal(mode) {
  if (!map) return;
  const next = normalizeRenderMode(mode);
  if (map.meta.renderMode === next) return;
  map.meta.renderMode = next;
  terrainCache = null;
  terrainDirty.clear();
  scheduleDraw();
}

function cachedTerrain() {
  const renderMode = currentRenderMode();
  if (terrainCache && terrainCache.map === map &&
      terrainCache.focus === focusTerrain &&
      terrainCache.renderMode === renderMode) {
    if (!terrainDirty.size) return terrainCache;
    // Painting over the raster only works while fills are opaque; with a
    // legend focus (translucent fills) or a huge change, rebuild instead.
    if (!focusTerrain && terrainDirty.size <= 4000) {
      patchTerrainCache(terrainCache, terrainDirty);
      terrainDirty.clear();
      return terrainCache;
    }
  }
  terrainDirty.clear();
  const worldW = SQ3 * (map.meta.cols + 0.5);
  const worldH = 1.5 * (map.meta.rows - 1) + 2;
  // Bound both memory and texture dimensions; request CPU backing rather
  // than depending on a large GPU-backed offscreen surface.
  const scale = Math.min(8, 2048 / Math.max(worldW, worldH));
  const image = document.createElement("canvas");
  image.width = Math.ceil(worldW * scale);
  image.height = Math.ceil(worldH * scale);
  const g = image.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  const camera = { scale, offX: SQ3 * scale / 2, offY: scale };
  drawTerrain(g, camera, image.width, image.height);
  if (g.isContextLost && g.isContextLost()) return null;
  // Validate actual pixels before selecting the raster rendering path.
  if (!g.getImageData(Math.floor(camera.offX), Math.floor(camera.offY), 1, 1).data[3]) {
    return null;
  }
  const cache = { map, focus: focusTerrain, renderMode, image, scale };
  image.addEventListener("contextlost", () => {
    if (terrainCache === cache) terrainCache = null;
    scheduleDraw();
  });
  terrainCache = cache;
  return cache;
}

// Re-render just the edited cells into the cached raster: clip to those cells
// plus one ring (their seams and glyphs bleed into neighbours) and redraw a
// slightly larger block so everything that reaches into the clip is repainted.
function patchTerrainCache(cache, cells) {
  const g = cache.image.getContext("2d");
  const s = cache.scale, offX = SQ3 * s / 2, offY = s;
  const cols = map.meta.cols, rows = map.meta.rows;
  const clip = new Path2D();
  const seen = new Set();
  let r0 = Infinity, r1 = -Infinity, c0 = Infinity, c1 = -Infinity;
  for (const idx of cells) {
    for (const [c, r] of hexesWithin(idx % cols, (idx / cols) | 0, 1)) {
      const k = r * cols + c;
      if (seen.has(k)) continue;
      seen.add(k);
      const w = worldOf(c, r);
      addHexPath(clip, w.x * s + offX, w.y * s + offY, s);
      if (r < r0) r0 = r;
      if (r > r1) r1 = r;
      if (c < c0) c0 = c;
      if (c > c1) c1 = c;
    }
  }
  if (!seen.size) return;
  g.save();
  g.clip(clip);
  drawTerrainRange(g, s, offX, offY,
    Math.max(0, r0 - 2), Math.min(rows - 1, r1 + 2),
    Math.max(0, c0 - 2), Math.min(cols - 1, c1 + 2));
  g.restore();
}

// The single write path for terrain edits: keeps counts and the raster cache
// in sync with map.terrain.
function setTerrainAt(idx, id) {
  const old = map.terrain[idx];
  if (old === id) return;
  map.terrain[idx] = id;
  map.counts[old] = (map.counts[old] || 0) - 1;
  map.counts[id] = (map.counts[id] || 0) + 1;
  terrainDirty.add(idx);
  countsDirty = true;
}

function draw() {
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#0a0f18";
  ctx.fillRect(0, 0, W, H);
  if (!map) return;

  const cached = view.scale <= 12 ? cachedTerrain() : null;
  if (cached) {
    ctx.drawImage(cached.image,
      view.offX - SQ3 * view.scale / 2, view.offY - view.scale,
      cached.image.width * view.scale / cached.scale,
      cached.image.height * view.scale / cached.scale);
  } else {
    drawTerrain(ctx, view, W, H);
  }
  drawRoads();
  drawRoadLabels();
  drawCities();
  drawRegionLabels(ctx, map.regionLabels, worldOf, view);
  drawEditorOverlay();
  drawHover();
  drawPins();
  drawTokenDragLine();
  drawTokens();
  drawTokenGhost();
  if (countsDirty) updateLegendCounts();
  if (tokenAnims.size) scheduleDraw();  // keep frames coming while tokens slide
}

function drawTerrain(ctx, view, W, H) {
  const s = view.scale, cols = map.meta.cols, rows = map.meta.rows;

  // Visible world rect, then cull to row/column ranges with a margin.
  const wx0 = -view.offX / s, wy0 = -view.offY / s;
  const wx1 = (W - view.offX) / s, wy1 = (H - view.offY) / s;
  drawTerrainRange(ctx, s, view.offX, view.offY,
    Math.max(0, Math.floor(wy0 / 1.5) - 1),
    Math.min(rows - 1, Math.ceil(wy1 / 1.5) + 1),
    Math.max(0, Math.floor(wx0 / SQ3 - 0.5) - 1),
    Math.min(cols - 1, Math.ceil(wx1 / SQ3) + 1));
}

// Terrain fills, seams and glyphs for the cell block rows r0..r1 × cols c0..c1.
function drawTerrainRange(ctx, s, offX, offY, r0, r1, c0, c1) {
  const mode = currentRenderMode();
  if (mode === "colored_pencil" || mode === "pencil" || mode === "mario_world") {
    const env = {
      map, defOf, focusTerrain, CORNER_X, CORNER_Y, SHADE_AMTS,
      GLYPH_COUNTS, addHexPath, mottleLevel, hexRng, glyphKindOf,
    };
    if (mode === "mario_world") {
      drawMarioWorldTerrainRange(ctx, s, offX, offY, r0, r1, c0, c1, env);
    } else if (mode === "pencil") {
      drawPencilTerrainRange(ctx, s, offX, offY, r0, r1, c0, c1, env);
    } else {
      drawColoredPencilTerrainRange(ctx, s, offX, offY, r0, r1, c0, c1, env);
    }
    return;
  }
  const cols = map.meta.cols, terrain = map.terrain;

  // Batch hexes by (terrain, mottle level) into Path2D objects: the per-hex
  // tint jitter gives a hand-painted feel while keeping the fill count low.
  const paths = new Map();
  for (let r = r0; r <= r1; r++) {
    const half = 0.5 * (r & 1);
    const cy = 1.5 * r * s + offY;
    for (let c = c0; c <= c1; c++) {
      const id = terrain[r * cols + c];
      const key = id + "|" + mottleLevel(c, r);
      let p = paths.get(key);
      if (!p) { p = new Path2D(); paths.set(key, p); }
      addHexPath(p, SQ3 * (c + half) * s + offX, cy, s);
    }
  }

  for (const [key, p] of paths) {
    const bar = key.lastIndexOf("|");
    const id = key.slice(0, bar);
    ctx.globalAlpha = focusTerrain && id !== focusTerrain ? 0.15 : 1;
    ctx.fillStyle = fillShade(id, Number(key.slice(bar + 1)));
    ctx.fill(p);
  }
  ctx.globalAlpha = 1;

  // Ink only the seams where terrain changes (not the hex grid itself),
  // then scatter the hand-drawn glyphs on top so regions blend together.
  if (!focusTerrain) strokeTerrainEdges(ctx, s, offX, offY, r0, r1, c0, c1);
  drawGlyphLayer(ctx, s, offX, offY, r0, r1, c0, c1);
}

function addHexPath(p, cx, cy, s) {
  p.moveTo(cx + CORNER_X[0] * s, cy + CORNER_Y[0] * s);
  for (let k = 1; k < 6; k++) {
    p.lineTo(cx + CORNER_X[k] * s, cy + CORNER_Y[k] * s);
  }
  p.closePath();
}

function drawHover() {
  if (!inMap(hover ? hover.col : -1, hover ? hover.row : -1)) return;
  const w = worldOf(hover.col, hover.row);
  const X = w.x * view.scale + view.offX;
  const Y = w.y * view.scale + view.offY;
  ctx.beginPath();
  for (let k = 0; k < 6; k++) {
    const px = X + CORNER_X[k] * view.scale;
    const py = Y + CORNER_Y[k] * view.scale;
    if (k) ctx.lineTo(px, py); else ctx.moveTo(px, py);
  }
  ctx.closePath();
  ctx.strokeStyle = "#ffd75e";
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawPins() {
  if (!pins.length) return;
  const s = view.scale;
  const pts = pins.map(p => {
    const w = worldOf(p.col, p.row);
    return { x: w.x * s + view.offX, y: w.y * s + view.offY };
  });

  if (pts.length > 1) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.strokeStyle = "#ffd75e";
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 5]);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = "12px system-ui, sans-serif";
    ctx.textAlign = "center";
    for (let i = 1; i < pts.length; i++) {
      const d = hexDistance(pins[i - 1].col, pins[i - 1].row,
                            pins[i].col, pins[i].row);
      const mx = (pts[i - 1].x + pts[i].x) / 2;
      const my = (pts[i - 1].y + pts[i].y) / 2;
      strokeLabel(`${fmt(d)} hexes · ${fmt(d * map.meta.hexMiles)} mi`, mx, my - 8);
    }
  }

  for (const p of pts) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffd75e";
    ctx.fill();
    ctx.strokeStyle = "#0a0f18";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

function strokeLabel(text, x, y) {
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(8, 12, 20, 0.85)";
  ctx.strokeText(text, x, y);
  ctx.fillStyle = "#ffe9a8";
  ctx.fillText(text, x, y);
}


// ---------------------------------------------------------------- textures

function shade(hexColor, amt) {
  const n = parseInt(hexColor.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (amt >= 0) {
    r += (255 - r) * amt;
    g += (255 - g) * amt;
    b += (255 - b) * amt;
  } else {
    r *= 1 + amt;
    g *= 1 + amt;
    b *= 1 + amt;
  }
  return `rgb(${r | 0}, ${g | 0}, ${b | 0})`;
}

// ------------------------------------------------------------ hand-drawn texture
// Forgotten-Realms style: instead of flat tiles, every hex gets a slightly
// mottled base tint plus a few small inked glyphs (conifers, ridges, wave
// arcs, grass tufts...) scattered inside it, and only the seams where the
// terrain *changes* are outlined — so grouped hexes blend into one organic
// region instead of reading as a grid.

// Five tint levels per terrain, chosen per hex by a stable hash.
const SHADE_AMTS = [-0.08, -0.035, 0.0, 0.045, 0.09];
const EDGE_ALPHA = 0.5;
const edgeColorCache = new Map();

// Border ink for a seam between two terrains: a darkened mix of their colors,
// so each region's outline reads as a deep version of its own palette.
function edgeColorOf(h1, h2) {
  const key = h1 < h2 ? h1 + "|" + h2 : h2 + "|" + h1;
  let col = edgeColorCache.get(key);
  if (col === undefined) {
    col = shade(mixHex(h1, h2), -0.5);
    edgeColorCache.set(key, col);
  }
  return col;
}

function mixHex(h1, h2, t = 0.5) {
  const a = parseInt(h1.slice(1), 16), b = parseInt(h2.slice(1), 16);
  const r = (((a >> 16) & 255) * t + ((b >> 16) & 255) * (1 - t)) | 0;
  const g = (((a >> 8) & 255) * t + ((b >> 8) & 255) * (1 - t)) | 0;
  const bl = ((a & 255) * t + (b & 255) * (1 - t)) | 0;
  return "#" + ((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1);
}

function darkenHex(h, amt) {
  const n = parseInt(h.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (amt >= 0) {
    r += (255 - r) * amt;
    g += (255 - g) * amt;
    b += (255 - b) * amt;
  } else {
    r *= 1 + amt;
    g *= 1 + amt;
    b *= 1 + amt;
  }
  return "#" + ((1 << 24) | ((r | 0) << 16) | ((g | 0) << 8) | (b | 0))
    .toString(16).slice(1);
}

function ih2(x, y) {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

// Smooth value noise, so the tint mottling forms soft washes instead of a grid.
function vnoise2(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const h00 = ih2(ix, iy), h10 = ih2(ix + 1, iy);
  const h01 = ih2(ix, iy + 1), h11 = ih2(ix + 1, iy + 1);
  const a = h00 + (h10 - h00) * sx;
  const b = h01 + (h11 - h01) * sx;
  return a + (b - a) * sy;
}

function mottleLevel(col, row) {
  const n = vnoise2(col * 0.16, row * 0.16) * 0.6 +
            vnoise2(col * 0.42 + 91.7, row * 0.42 + 17.3) * 0.4;
  return Math.min(SHADE_AMTS.length - 1, (n * SHADE_AMTS.length) | 0);
}

// Deterministic per-hex PRNG (mulberry32) so glyphs never shimmer between frames.
function hexRng(col, row) {
  let a = (Math.imul(col + 0x1a2c3d, 0x7feb352d) ^
           Math.imul(row + 0x4b5c6d, 0x846ca68b)) | 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Glyphs scattered per hex, by texture kind.
const GLYPH_COUNTS = {
  trees: 4, jungle: 5, conifers: 3, ridges: 3, bumps: 2,
  waves: 3, grass: 3, tufts: 2, dunes: 3, frost: 2, reeds: 3,
};

// Stable terrain ids -> glyph kinds; also rescues maps saved by older
// generate.py runs whose texture names no longer exist.
const KIND_BY_ID = {
  ocean_deep: "waves", ocean: "waves", sea_shallow: "waves",
  coast: "waves", swamp: "reeds", jungle: "jungle", forest: "trees",
  plains: "grass", savanna: "tufts", desert: "dunes", taiga: "conifers",
  tundra: "frost", hills: "bumps", mountains: "ridges",
};

function glyphKindOf(def) {
  if (def._kind === undefined) {
    def._kind = GLYPH_COUNTS[def.texture] ? def.texture
      : (KIND_BY_ID[def.id] || "dots");
  }
  return def._kind;
}

function fillShade(id, lvl) {
  const def = defOf[id];
  if (!def) return "#e05577";
  if (!def._shades) {
    def._shades = SHADE_AMTS.map(a => shade(def.color, a));
  }
  return def._shades[lvl];
}

// Collect the shared edges of hex pairs whose terrain differs (E, SE and SW
// are checked per hex, so every seam is inked exactly once), grouped by the
// pair of terrains it borders.
function collectTerrainEdges(s, offX, offY, r0, r1, c0, c1) {
  const groups = new Map();
  const cols = map.meta.cols, rows = map.meta.rows;
  const terrain = map.terrain;
  for (let r = r0; r <= r1; r++) {
    const odd = r & 1;
    const seC = odd ? 1 : 0, swC = odd ? 0 : -1;
    const cy = 1.5 * r * s + offY;
    for (let c = c0; c <= c1; c++) {
      const id = terrain[r * cols + c];
      const cx = SQ3 * (c + 0.5 * odd) * s + offX;
      // E, SE, SW seams; each shared seam is inked exactly once
      const seams = [];
      if (c + 1 < cols) {
        const nid = terrain[r * cols + c + 1];
        if (nid !== id) seams.push([5, 0, nid]);
      }
      if (r + 1 < rows) {
        const se = c + seC;
        if (se >= 0 && se < cols) {
          const nid = terrain[(r + 1) * cols + se];
          if (nid !== id) seams.push([0, 1, nid]);
        }
        const sw = c + swC;
        if (sw >= 0 && sw < cols) {
          const nid = terrain[(r + 1) * cols + sw];
          if (nid !== id) seams.push([1, 2, nid]);
        }
      }
      for (const [k1, k2, nid] of seams) {
        const key = id < nid ? id + "|" + nid : nid + "|" + id;
        let p = groups.get(key);
        if (!p) { p = new Path2D(); groups.set(key, p); }
        edgeSegment(p, cx, cy, s, k1, k2);
      }
    }
  }
  return groups;
}

function edgeSegment(p, cx, cy, s, k1, k2) {
  p.moveTo(cx + CORNER_X[k1] * s, cy + CORNER_Y[k1] * s);
  p.lineTo(cx + CORNER_X[k2] * s, cy + CORNER_Y[k2] * s);
}

function strokeTerrainEdges(c, s, offX, offY, r0, r1, c0, c1) {
  const groups = collectTerrainEdges(s, offX, offY, r0, r1, c0, c1);
  c.lineWidth = Math.max(1, Math.min(2.2, s * 0.14));
  c.lineJoin = "round";
  c.globalAlpha = EDGE_ALPHA;
  for (const [key, p] of groups) {
    const bar = key.indexOf("|");
    const a = defOf[key.slice(0, bar)], b = defOf[key.slice(bar + 1)];
    c.strokeStyle = edgeColorOf(a ? a.color : "#808080",
                                 b ? b.color : "#808080");
    c.stroke(p);
  }
  c.globalAlpha = 1;
}

// Scatter the glyph set for every visible hex of a textured terrain.
function drawGlyphLayer(c, s, offX, offY, r0, r1, c0, c1) {
  if (!map) return;
  const cols = map.meta.cols, terrain = map.terrain;
  for (let r = r0; r <= r1; r++) {
    const half = 0.5 * (r & 1);
    const cy = 1.5 * r * s + offY;
    for (let col = c0; col <= c1; col++) {
      const id = terrain[r * cols + col];
      const def = defOf[id];
      if (!def || !GLYPH_COUNTS[glyphKindOf(def)]) continue;
      if (focusTerrain && id !== focusTerrain) continue;
      drawGlyphs(c, def, glyphKindOf(def), col, r, s,
                 SQ3 * (col + half) * s + offX, cy);
    }
  }
}

function drawGlyphs(c, def, kind, col, row, s, cx, cy) {
  const n = GLYPH_COUNTS[kind];
  const rng = hexRng(col, row);
  if (!def._gc) {
    def._gc = [shade(def.color, -0.34), shade(def.color, 0.3)];
  }
  for (let i = 0; i < n; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = 0.5 * s * Math.sqrt(rng());
    const x = cx + Math.cos(ang) * rad;
    const y = cy + Math.sin(ang) * rad;
    const sz = s * (0.4 + 0.22 * rng());
    const colr = rng() < 0.22 ? def._gc[1] : def._gc[0];
    drawGlyph(c, kind, x, y, sz, colr, rng);
  }
}

function drawGlyph(c, kind, x, y, sz, colr, rng) {
  c.fillStyle = colr;
  c.strokeStyle = colr;
  c.lineWidth = Math.max(1, sz * 0.11);
  switch (kind) {
    case "trees":
    case "conifers": {
      // little inked conifer: one triangle, trunk only when it's big
      const h = kind === "conifers" ? sz * 0.72 : sz * 0.55;
      const w = kind === "conifers" ? sz * 0.26 : sz * 0.34;
      c.beginPath();
      c.moveTo(x, y - h);
      c.lineTo(x - w, y + h * 0.55);
      c.lineTo(x + w, y + h * 0.55);
      c.closePath();
      c.fill();
      if (sz > 7) {
        c.fillRect(x - sz * 0.05, y + h * 0.55, sz * 0.1, sz * 0.16);
      }
      break;
    }
    case "jungle": {
      // broadleaf crowns, packed dense
      c.beginPath();
      c.arc(x, y, sz * 0.3, 0, Math.PI * 2);
      c.fill();
      break;
    }
    case "ridges": {
      // twin-peaked rocky ridge with a little hatch on the flank
      c.beginPath();
      c.moveTo(x - sz * 0.62, y + sz * 0.32);
      c.lineTo(x - sz * 0.18, y - sz * 0.42);
      c.lineTo(x + sz * 0.08, y + sz * 0.02);
      c.lineTo(x + sz * 0.34, y - sz * 0.28);
      c.lineTo(x + sz * 0.66, y + sz * 0.32);
      c.stroke();
      c.beginPath();
      c.moveTo(x - sz * 0.02, y - sz * 0.08);
      c.lineTo(x + sz * 0.18, y + sz * 0.14);
      c.moveTo(x + sz * 0.3, y + sz * 0.02);
      c.lineTo(x + sz * 0.48, y + sz * 0.2);
      c.stroke();
      break;
    }
    case "bumps": {
      c.beginPath();
      c.arc(x, y + sz * 0.28, sz * 0.42, Math.PI, 0);
      c.stroke();
      break;
    }
    case "waves": {
      c.beginPath();
      c.moveTo(x - sz * 0.5, y);
      c.quadraticCurveTo(x - sz * 0.25, y - sz * 0.3, x, y);
      c.quadraticCurveTo(x + sz * 0.25, y - sz * 0.3, x + sz * 0.5, y);
      c.stroke();
      break;
    }
    case "grass": {
      // three-blade tuft
      c.beginPath();
      c.moveTo(x - sz * 0.22, y + sz * 0.25);
      c.lineTo(x - sz * 0.3, y - sz * 0.18);
      c.moveTo(x, y + sz * 0.3);
      c.lineTo(x, y - sz * 0.28);
      c.moveTo(x + sz * 0.22, y + sz * 0.25);
      c.lineTo(x + sz * 0.3, y - sz * 0.18);
      c.stroke();
      break;
    }
    case "tufts":
    case "frost": {
      c.fillRect(x - sz * 0.24, y, sz * 0.48, Math.max(1, sz * 0.1));
      if (rng() < 0.5) {
        c.fillRect(x - sz * 0.1, y - sz * 0.35, sz * 0.3,
                   Math.max(1, sz * 0.1));
      }
      break;
    }
    case "dunes": {
      c.beginPath();
      c.arc(x, y + sz * 0.3, sz * 0.4, Math.PI * 1.15, Math.PI * 1.85);
      c.stroke();
      c.beginPath();
      c.arc(x + sz * 0.3, y - sz * 0.25, Math.max(0.8, sz * 0.07),
            0, Math.PI * 2);
      c.fill();
      break;
    }
    case "reeds": {
      c.fillRect(x - sz * 0.04, y - sz * 0.3, Math.max(1, sz * 0.08),
                 sz * 0.6);
      c.beginPath();
      c.moveTo(x, y - sz * 0.3);
      c.lineTo(x + sz * 0.18, y - sz * 0.45);
      c.stroke();
      break;
    }
    default: {
      c.beginPath();
      c.arc(x, y, Math.max(0.8, sz * 0.12), 0, Math.PI * 2);
      c.fill();
    }
  }
}

// ---------------------------------------------------------------- cities & roads

// Roads read as part of the map, not as a line laid over it: each hex the
// road crosses gets a compacted-earth band tinted from that hex's terrain,
// broken by perpendicular seam ticks so the way looks like stylized tiles.
const DIRT = "#b7a077";

function roadTint(id) {
  const def = defOf[id];
  if (!def) return { fill: "#8a7048", seam: "#57452c" };
  if (!def._road) {
    const fill = darkenHex(mixHex(def.color, DIRT, 0.45), -0.15);
    def._road = { fill, seam: darkenHex(fill, -0.45) };
  }
  return def._road;
}

function drawRoads() {
  if (!map || !map.roads.length) return;
  drawRoadPaths(map.roads);
}

// Render roads (`{ path, size }` objects or bare hex paths `[[col, row], ...]`)
// as road bands; also used by the editor to preview a road while it is being
// laid. Pass-through hexes route edge-midpoint to edge-midpoint with circular
// fillets at bent hex borders (so straight hex axes and north-south zigzags
// both run straight); endpoints, cities, size transitions, and junctions with
// 3+ road edges meet at the hex centre.
function drawRoadPaths(roads) {
  const s = view.scale;
  const cols = map.meta.cols, terrain = map.terrain;
  const hatches = new Map();  // terrain id -> Path2D of edge hatch ticks
  const tick = ROAD_TICK * s; // hatch half-length, centered on the band edge
  const step = 0.18 * s;      // nominal tick spacing along the centerline

  const layout = buildRoadLayout(roads, map.cities, cols, worldOf, view, hw => hw + tick);

  if (currentRenderMode() === "mario_world") {
    drawMarioWorldRoads(ctx, layout, s, terrain, defOf, glyphKindOf, bandQuad);
    return;
  }
  if (currentRenderMode() === "colored_pencil") {
    drawColoredPencilRoads(ctx, layout, view, {
      terrain, defOf, SHADE_AMTS, mottleLevel, hexRng, tick, step,
    });
    return;
  }
  if (currentRenderMode() === "pencil") {
    drawPencilRoads(ctx, layout, view, {
      terrain, defOf, SHADE_AMTS, mottleLevel, hexRng, tick, step,
    });
    return;
  }

  const cellFill = (idx, col, row) => shade(
    roadTint(terrain[idx]).fill,
    SHADE_AMTS[mottleLevel(col, row)] * 0.5,
  );

  const hatchPath = id => {
    let p = hatches.get(id);
    if (!p) { p = new Path2D(); hatches.set(id, p); }
    return p;
  };

  const addStraightHatches = (p, ax, ay, bx, by, nx, ny, len, hw, skip) => {
    const count = Math.round(len / step);
    for (let k = 0; k < count; k++) {
      const f = (k + 0.5) / count;
      const px = ax + (bx - ax) * f, py = ay + (by - ay) * f;
      for (const side of [1, -1]) {
        if (skip && skip(px + side * nx * hw, py + side * ny * hw)) continue;
        p.moveTo(px + side * nx * (hw - tick), py + side * ny * (hw - tick));
        p.lineTo(px + side * nx * (hw + tick), py + side * ny * (hw + tick));
      }
    }
  };

  // True if (ex, ey) falls inside any narrower branch joining `th` (excluding `skipNIdx`).
  const inBranchOf = (th, ex, ey, skipNIdx = -1) => {
    for (const br of th.branches) {
      if (br.nIdx === skipNIdx) continue;
      if (br.len > 1e-3 && segDist(ex, ey, br.kx, br.ky, br.ex, br.ey) < br.hw) return true;
      if (br.fillet && arcDist(ex, ey, br.fillet) < br.hw) return true;
    }
    return false;
  };

  // True if (ex, ey) falls inside the dominant through-road band of hex `idx`.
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

  const fillArcBand = (ox, oy, r, aStart, aEnd, ccw, hw, fill) => {
    ctx.beginPath();
    ctx.arc(ox, oy, r + hw, aStart, aEnd, ccw);
    ctx.arc(ox, oy, r - hw, aEnd, aStart, !ccw);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };

  // Straight chords inside pass-through and dominant-junction hexes
  for (const st of layout.straights) {
    const fill = cellFill(st.idx, st.col, st.row);
    bandQuad(st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.hw, fill);
    const th = layout.through.get(st.idx);
    const skip = th && th.branches.length ? (ex, ey) => inBranchOf(th, ex, ey) : null;
    addStraightHatches(hatchPath(terrain[st.idx]), st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.len, st.hw, skip);
  }

  // Narrower branches joining dominant-junction chords at their midpoint K
  for (const br of layout.branches) {
    if (br.len <= 1e-3) continue;
    const fill = cellFill(br.idx, br.col, br.row);
    bandQuad(br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.hw, fill);
    const th = layout.through.get(br.idx);
    const skip = (ex, ey) => inDominantOf(th, br.idx, ex, ey) || inBranchOf(th, ex, ey, br.nIdx);
    addStraightHatches(hatchPath(terrain[br.idx]), br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.len, br.hw, skip);
  }

  // Circular fillets bridging bent hex borders, split at aMid so tint changes at the border
  for (const f of layout.fillets) {
    const uFill = cellFill(f.uIdx, f.uCol, f.uRow);
    const vFill = cellFill(f.vIdx, f.vCol, f.vRow);
    if (uFill === vFill) {
      fillArcBand(f.ox, f.oy, f.radius, f.a1, f.a2, f.ccw, f.hw, uFill);
    } else {
      fillArcBand(f.ox, f.oy, f.radius, f.a1, f.aMid, f.ccw, f.hw, uFill);
      fillArcBand(f.ox, f.oy, f.radius, f.aMid, f.a2, f.ccw, f.hw, vFill);
    }
    const uP = hatchPath(terrain[f.uIdx]);
    const vP = hatchPath(terrain[f.vIdx]);
    const uTh = layout.through.get(f.uIdx);
    const vTh = layout.through.get(f.vIdx);
    const count = Math.round((f.radius * f.theta) / step);
    for (let k = 0; k < count; k++) {
      const frac = (k + 0.5) / count;
      const ang = f.a1 + f.sweep * frac;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const onU = frac < 0.5;
      const p = onU ? uP : vP;
      const th = onU ? uTh : vTh;
      const cellIdx = onU ? f.uIdx : f.vIdx;
      const otherIdx = onU ? f.vIdx : f.uIdx;
      const isBranch = onU ? f.uIsBranch : f.vIsBranch;
      const checkJoin = th && th.branches.length > 0;
      for (const side of [1, -1]) {
        const edgeR = f.radius + side * f.hw;
        if (checkJoin) {
          const ex = f.ox + ca * edgeR, ey = f.oy + sa * edgeR;
          if (isBranch
              ? (inDominantOf(th, cellIdx, ex, ey) || inBranchOf(th, ex, ey, otherIdx))
              : inBranchOf(th, ex, ey)) continue;
        }
        p.moveTo(f.ox + ca * (edgeR - tick), f.oy + sa * (edgeR - tick));
        p.lineTo(f.ox + ca * (edgeR + tick), f.oy + sa * (edgeR + tick));
      }
    }
  }

  // Endpoints (1 edge), cities, size transitions, and junctions (3+ edges): hub and trimmed spokes
  for (const hub of layout.hubs) {
    const fill = cellFill(hub.idx, hub.col, hub.row);
    const p = hatchPath(terrain[hub.idx]);
    ctx.beginPath();
    ctx.arc(hub.cx, hub.cy, hub.hw, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();

    for (let j = 0; j < hub.spokes.length; j++) {
      const sp = hub.spokes[j];
      if (sp.len <= 1e-3) continue;
      bandQuad(hub.cx, hub.cy, sp.ex, sp.ey, sp.nx, sp.ny, sp.hw, fill);
      const count = Math.round(sp.len / step);
      for (let k = 0; k < count; k++) {
        const frac = (k + 0.5) / count;
        const px = hub.cx + (sp.ex - hub.cx) * frac;
        const py = hub.cy + (sp.ey - hub.cy) * frac;
        for (const side of [1, -1]) {
          const ex = px + side * sp.nx * sp.hw, ey = py + side * sp.ny * sp.hw;
          let insideOther = Math.hypot(ex - hub.cx, ey - hub.cy) < hub.hw;
          for (let m = 0; !insideOther && m < hub.spokes.length; m++) {
            if (m === j) continue;
            if (segDist(ex, ey, hub.cx, hub.cy, hub.spokes[m].mx, hub.spokes[m].my) < hub.spokes[m].hw) {
              insideOther = true;
              break;
            }
          }
          if (insideOther) continue;
          p.moveTo(px + side * sp.nx * (sp.hw - tick), py + side * sp.ny * (sp.hw - tick));
          p.lineTo(px + side * sp.nx * (sp.hw + tick), py + side * sp.ny * (sp.hw + tick));
        }
      }
    }
  }

  ctx.globalAlpha = 0.65;
  ctx.lineWidth = Math.max(0.5, s * 0.035);
  for (const [hid, p] of hatches) {
    ctx.strokeStyle = roadTint(hid).seam;
    ctx.stroke(p);
  }
  ctx.globalAlpha = 1;
}

// Optional road names, lettered along the middle of the road and kept
// upright; skipped when zoomed too far out for text to fit.
function drawRoadLabels() {
  if (!map || view.scale < 2.5) return;
  const s = view.scale;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  // Road names scale with the zoom on a damped shared factor (see
  // roadTextZoomFactor): 10px at the reference zoom, growing gently to ~16px
  // at max zoom, always smaller than the city names beside them.
  const px = Math.round(10 * roadTextZoomFactor(view));
  ctx.font = `italic ${px}px Georgia, "Times New Roman", serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const road of map.roads) {
    const p = road.path, n = p.length;
    if (!road.name || n < 2) continue;
    // Letter along the straightest stretch of a few cells, preferring the
    // middle of the road; hex steps zigzag, so use that stretch's chord.
    const span = Math.min(n - 1, 6);
    let bestI = 0, bestScore = -Infinity;
    for (let i = 0; i + span < n; i++) {
      const a = worldOf(p[i][0], p[i][1]), b = worldOf(p[i + span][0], p[i + span][1]);
      const off = Math.abs(i + span / 2 - (n - 1) / 2) / n;
      const score = Math.hypot(b.x - a.x, b.y - a.y) / (span * SQ3) - off * 0.6;
      if (score > bestScore) { bestScore = score; bestI = i; }
    }
    const wa = worldOf(p[bestI][0], p[bestI][1]);
    const wb = worldOf(p[bestI + span][0], p[bestI + span][1]);
    const x = (wa.x + wb.x) / 2 * s + view.offX;
    const y = (wa.y + wb.y) / 2 * s + view.offY;
    if (x < -200 || y < -40 || x > W + 200 || y > H + 40) continue;
    let ang = Math.atan2(wb.y - wa.y, wb.x - wa.x);
    if (ang > Math.PI / 2) ang -= Math.PI;
    else if (ang < -Math.PI / 2) ang += Math.PI;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    const dy = -(roadHalfWidth(road.size) * s + px * 0.7);  // sit just above the band
    const smw = currentRenderMode() === "mario_world";
    ctx.lineWidth = smw ? 3.5 : 3;
    ctx.strokeStyle = smw ? "#181820" : "rgba(244, 238, 222, 0.8)";
    ctx.strokeText(road.name, 0, dy);
    ctx.fillStyle = smw ? "#fff4c0" : "#4a3620";
    ctx.fillText(road.name, 0, dy);
    ctx.restore();
  }
}

function bandQuad(ax, ay, bx, by, nx, ny, hw, fill) {
  ctx.beginPath();
  ctx.moveTo(ax + nx * hw, ay + ny * hw);
  ctx.lineTo(bx + nx * hw, by + ny * hw);
  ctx.lineTo(bx - nx * hw, by - ny * hw);
  ctx.lineTo(ax - nx * hw, ay - ny * hw);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function drawCities() {
  if (!map || !map.cities) return;
  const s = view.scale;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (currentRenderMode() === "mario_world") {
    drawMarioWorldCities(ctx, map.cities, worldOf, view, W, H, textZoomFactor);
    return;
  }
  // City names scale with the zoom like region labels: the base 11px is the
  // size at the reference zoom, grown or shrunk by the same clamped factor.
  const px = Math.round(11 * textZoomFactor(view));
  const gap = Math.max(4, px * 0.35);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = `${px}px system-ui, sans-serif`;
  for (const city of map.cities) {
    const w = worldOf(city.col, city.row);
    const X = w.x * s + view.offX;
    const Y = w.y * s + view.offY;
    if (X < -60 || Y < -20 || X > W + 60 || Y > H + 20) continue;
    const rad = city.kind === "capital" ? 3.8 :
                city.kind === "major" ? 3.0 :
                city.kind === "city" ? 2.5 : 2.1;
    ctx.beginPath();
    ctx.arc(X, Y, rad + 1.1, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(244, 238, 222, 0.95)";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(X, Y, rad, 0, Math.PI * 2);
    ctx.fillStyle = "#191919";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(244, 238, 222, 0.85)";
    ctx.strokeText(city.name, X + rad + gap, Y);
    ctx.fillStyle = "#2a2d33";
    ctx.fillText(city.name, X + rad + gap, Y);
  }
}

// ---------------------------------------------------------------- tokens

// The one colour lookup for a token, so its marker, drag ghost, list dot and
// editor swatch always agree: the colour it was given (tokens:add picks an
// unused one, the editor's swatches change it), or for a token from before
// colours were stored, the colour hashed from its id that it has always had.
function tokenColor(t) {
  return effectiveTokenColor(t);
}

// Screen-space size with a floor and a ceiling, so a token stays a readable
// marker when zoomed far out and doesn't swallow its hex when zoomed in.
function tokenRadius() {
  return Math.max(7, Math.min(16, view.scale * 0.55));
}

const TOKEN_FONT = "600 12px system-ui, sans-serif";

// ---- tokens sharing a hex

// Tokens on the same hex are spread in a small cluster around its centre so
// each marker can be seen and grabbed: two side by side, three in a
// triangle, more in a ring. The layout is kept as unit directions per token
// (zoom-independent); slotSpreadPx scales it for the current zoom.
let slotCache = { list: null, slots: new Map() };  // token id -> {ux, uy, n, k}

// Outward normals of a pointy-top hex's six edges, to keep markers inside.
const HEX_NORMALS = [0, 60, 120, 180, 240, 300].map(d =>
  [Math.cos(d * Math.PI / 180), Math.sin(d * Math.PI / 180)]);
const SLOT_GAP = 4;  // screen px between neighbouring markers' rims

// Unit directions for n tokens, in reading order (top row first, then left
// to right) so the oldest token sits top-left.
function clusterDirs(n) {
  if (n < 2) return [[0, 0]];
  const start = n === 3 ? -Math.PI / 2 : -Math.PI / 2 + Math.PI / n;
  const dirs = [];
  for (let i = 0; i < n; i++) {
    const a = start + i * 2 * Math.PI / n;
    dirs.push([Math.cos(a), Math.sin(a)]);
  }
  return dirs.sort((a, b) =>
    (Math.round(a[1] * 1000) - Math.round(b[1] * 1000)) || a[0] - b[0]);
}

// Stable order within a hex, the same in every browser: oldest first, ties
// (or a server without creation times) broken by id.
function tokenAge(a, b) {
  const ta = a._creationTime ?? 0, tb = b._creationTime ?? 0;
  if (ta !== tb) return ta - tb;
  return a._id < b._id ? -1 : a._id > b._id ? 1 : 0;
}

// Each token's slot in its hex, recomputed only when the token list changes.
function tokenSlots() {
  if (slotCache.list === tokens) return slotCache.slots;
  const groups = new Map();
  for (const t of tokens) {
    const key = t.col + "," + t.row;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const slots = new Map();
  for (const g of groups.values()) {
    g.sort(tokenAge);
    const dirs = clusterDirs(g.length);
    // How far the cluster reaches toward the nearest hex edge, per unit of
    // spread: the spread is capped so the outermost marker stays inside.
    let k = 0;
    for (const [x, y] of dirs) {
      for (const [nx, ny] of HEX_NORMALS) k = Math.max(k, x * nx + y * ny);
    }
    g.forEach((t, i) => slots.set(t._id, { ux: dirs[i][0], uy: dirs[i][1], n: g.length, k }));
  }
  slotCache = { list: tokens, slots };
  return slots;
}

// Screen distance from hex centre to each marker in a cluster of n: enough
// to keep neighbouring markers apart, but no more than keeps the markers
// (all but at most half a radius of overhang) inside the hex. When the hex
// is too small at this zoom the markers spread as far as it allows and
// overlap a little; zooming in separates them.
function slotSpreadPx(n, k) {
  if (n < 2) return 0;
  const r = tokenRadius() + 1;  // marker plus its dark rim
  const want = (2 * r + SLOT_GAP) / (2 * Math.sin(Math.PI / n));
  const inner = view.scale * SQ3 / 2;  // hex centre to edge
  const room = Math.max(inner - r / 2, inner * 0.5) / k;
  return Math.min(want, room);
}

function tokenSlot(t) {
  return tokenSlots().get(t._id) || null;
}

// A token's resting place: its hex centre, or its slot when it shares it.
function tokenHome(t) {
  const c = worldOf(t.col, t.row);
  const s = tokenSlot(t);
  if (!s || s.n < 2) return c;
  const d = slotSpreadPx(s.n, s.k) / view.scale;
  return { x: c.x + s.ux * d, y: c.y + s.uy * d };
}

// Labels point away from the cluster, so a name never runs across a
// neighbour's marker: tokens on its left side get their label on the left.
function tokenLabelLeft(t) {
  const s = tokenSlot(t);
  return !!s && s.n > 1 && s.ux < -0.01;
}

// Where a token is drawn: at its home (hex centre or slot), or partway
// there while a move animation is running. (A dragged token stays put; the
// ghost follows the pointer instead.)
function tokenWorld(t, now = performance.now()) {
  const to = tokenHome(t);
  const a = tokenAnims.get(t._id);
  if (!a) return to;
  const k = Math.min(1, (now - a.start) / a.dur);
  if (k >= 1) return to;
  const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;  // ease in-out
  return { x: a.fromX + (to.x - a.fromX) * e, y: a.fromY + (to.y - a.fromY) * e };
}

function toScreen(w) {
  return { x: w.x * view.scale + view.offX, y: w.y * view.scale + view.offY };
}

function tokenScreen(t) {
  return toScreen(tokenWorld(t));
}

function hexScreen(col, row) {
  return toScreen(worldOf(col, row));
}

function onCanvas(px, py) {
  return px >= 0 && py >= 0 && px <= canvas.clientWidth && py <= canvas.clientHeight;
}

// Slide a token from a world point to its (already updated) hex, over a
// duration that grows a little with distance. The slide ends at the token's
// home there, so it lands in its slot when the hex is shared.
function animateToken(id, from, toCol, toRow) {
  const to = worldOf(toCol, toRow);
  const hexes = Math.hypot(to.x - from.x, to.y - from.y) / SQ3;
  if (hexes < 0.01) { tokenAnims.delete(id); return; }
  tokenAnims.set(id, {
    fromX: from.x, fromY: from.y, toCol, toRow,
    start: performance.now(), dur: Math.min(800, 150 + 45 * hexes),
  });
  scheduleDraw();
}

// Slide a token that stays on its hex to a new slot there, after another
// token arrived or left.
function shiftToken(t, from) {
  tokenAnims.set(t._id, {
    fromX: from.x, fromY: from.y, toCol: t.col, toRow: t.row,
    start: performance.now(), dur: 220, shift: true,
  });
  scheduleDraw();
}

function pruneTokenAnims() {
  const now = performance.now();
  for (const [id, a] of tokenAnims) {
    if (now - a.start >= a.dur) tokenAnims.delete(id);
  }
}

// Where a token being dragged would land: the hex under the pointer, and
// whether that's a valid drop (on the canvas and inside the map).
function tokenDragTarget() {
  if (!dragState || !dragState.tokenId || !dragState.moved || !map) return null;
  const t = tokenById(dragState.tokenId);
  if (!t) return null;
  const { px, py } = dragState;
  const h = screenToHex(px, py);
  return { t, col: h.col, row: h.row, px, py,
           ok: onCanvas(px, py) && inMap(h.col, h.row),
           same: h.col === t.col && h.row === t.row };
}

// Dotted line from a dragged token's hex to the hex under the pointer, or,
// while a move animates, the stretch of line the token still has to cover.
function drawTokenDragLine() {
  const segs = [];
  const d = tokenDragTarget();
  if (d && !d.same) {
    const a = hexScreen(d.t.col, d.t.row);
    const b = d.ok ? hexScreen(d.col, d.row) : { x: d.px, y: d.py };
    segs.push({ a, b, ok: d.ok });
  }
  for (const [id, a] of tokenAnims) {
    const t = tokenById(id);
    if (!t || a.shift) continue;
    segs.push({ a: tokenScreen(t), b: toScreen(tokenHome(t)), ok: true });
  }
  if (!segs.length) return;
  ctx.save();
  for (const s of segs) {
    ctx.globalAlpha = s.ok ? 1 : 0.4;
    ctx.beginPath();
    ctx.moveTo(s.a.x, s.a.y);
    ctx.lineTo(s.b.x, s.b.y);
    ctx.strokeStyle = "#ffd75e";
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

// Translucent copy of the dragged token on the hex it would drop onto (or
// under the pointer, dimmed further, when the drop would be off the map),
// with the move's distance in the measure tool's format.
function drawTokenGhost() {
  const d = tokenDragTarget();
  if (!d || d.same) return;
  const a = hexScreen(d.t.col, d.t.row);
  const b = d.ok ? hexScreen(d.col, d.row) : { x: d.px, y: d.py };
  ctx.save();
  ctx.globalAlpha = d.ok ? 0.55 : 0.25;
  drawTokenMarker(d.t, b.x, b.y, tokenRadius());
  ctx.globalAlpha = 1;
  if (d.ok) {
    const n = hexDistance(d.t.col, d.t.row, d.col, d.row);
    ctx.font = "12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    strokeLabel(`${fmt(n)} hexes · ${fmt(n * map.meta.hexMiles)} mi`,
                (a.x + b.x) / 2, (a.y + b.y) / 2 - 8);
  }
  ctx.restore();
}

function visibleTokens() {
  return tokens.filter(t => inMap(t.col, t.row));
}

function drawTokens() {
  pruneTokenAnims();
  if (!map || !tokens.length) return;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const r = tokenRadius();
  // Selected token on top of the rest; a dragged token on top of everything.
  // Every name label goes down before any marker, so a label can never hide
  // a marker (in a shared hex or a neighbouring one).
  const order = [];
  for (const t of visibleTokens().sort((a, b) => tokenRank(a) - tokenRank(b))) {
    const { x, y } = tokenScreen(t);
    if (x < -200 || y < -40 || x > W + 200 || y > H + 40) continue;
    order.push({ t, x, y });
  }
  for (const { t, x, y } of order) drawTokenLabel(t, x, y, r);
  for (const { t, x, y } of order) {
    drawTokenMarker(t, x, y, r, { selected: t._id === selectedTokenId });
  }
}

function drawTokenLabel(t, x, y, r) {
  const left = tokenLabelLeft(t);
  ctx.textBaseline = "middle";
  ctx.font = TOKEN_FONT;
  ctx.textAlign = left ? "right" : "left";
  const lx = left ? x - r - 5 : x + r + 5;
  ctx.lineWidth = 4;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(8, 12, 20, 0.9)";
  ctx.strokeText(t.name, lx, y);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(t.name, lx, y);
}

function drawTokenMarker(t, x, y, r, { selected = false } = {}) {
  ctx.textBaseline = "middle";
  if (selected) {
    ctx.beginPath();
    ctx.arc(x, y, r + 4, 0, Math.PI * 2);
    ctx.strokeStyle = "#57a8ff";
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  // drop shadow, dark rim, white ring, colored core
  ctx.beginPath();
  ctx.arc(x + 1, y + 2, r + 1, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, r + 1, 0, Math.PI * 2);
  ctx.fillStyle = "#0a0f18";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, r * 0.72, 0, Math.PI * 2);
  ctx.fillStyle = tokenColor(t);
  ctx.fill();
  if (r >= 10) {
    ctx.font = `700 ${Math.round(r * 0.9)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(Array.from(t.name)[0].toUpperCase(), x, y + 0.5);
  }
}

function tokenRank(t) {
  if (dragState && dragState.tokenId === t._id) return 2;
  return t._id === selectedTokenId ? 1 : 0;
}

// Topmost token whose marker or name label is under a screen point. Markers
// are drawn above all labels, so they win over a label they overlap; among
// markers, the nearest centre wins, so a token half-covered by a neighbour
// at low zoom can still be grabbed by its visible side.
function tokenAt(sx, sy) {
  if (!map) return null;
  const r = tokenRadius();
  const order = visibleTokens().sort((a, b) => tokenRank(b) - tokenRank(a))
    .map(t => ({ t, ...tokenScreen(t) }));
  let best = null, bestD = Infinity;
  for (const o of order) {
    const d = Math.hypot(sx - o.x, sy - o.y);
    if (d <= r + 3 && d < bestD - 0.5) { best = o.t; bestD = d; }
  }
  if (best) return best;
  ctx.font = TOKEN_FONT;
  for (const { t, x, y } of order) {
    const labelW = ctx.measureText(t.name).width;
    const x0 = tokenLabelLeft(t) ? x - r - 5 - labelW - 2 : x + r;
    if (sx >= x0 && sx <= x0 + 5 + labelW + 2 && Math.abs(sy - y) <= 9) return t;
  }
  return null;
}

function tokenById(id) {
  return tokens.find(t => t._id === id) || null;
}

function applyTokens(list) {
  const prev = new Map(tokens.map(t => [t._id, t]));
  // Where each token is drawn now and its slot, under the old layout.
  const oldSlots = tokenSlots();
  const drawn = new Map(tokens.map(t => [t._id, tokenWorld(t)]));
  tokens = list || [];
  const slots = tokenSlots();
  for (const t of tokens) {
    const p = prev.get(t._id);
    if (!p) continue;
    const a = tokenAnims.get(t._id);
    if (p.col !== t.col || p.row !== t.row) {
      // Slide any token whose hex changed (a move from another browser, or a
      // rollback) from wherever it's drawn now, unless it's already heading
      // there.
      if (a && a.toCol === t.col && a.toRow === t.row) continue;
      animateToken(t._id, drawn.get(t._id), t.col, t.row);
      continue;
    }
    // Same hex, new slot (a token arrived or left): shift over to it. A token
    // still sliding in keeps its slide, which now ends at the new slot.
    const o = oldSlots.get(t._id), s = slots.get(t._id);
    if (a && !a.shift) continue;
    if (o && s && (o.n !== s.n || o.ux !== s.ux || o.uy !== s.uy)) shiftToken(t, drawn.get(t._id));
  }
  if (pendingTokenSelect && tokenById(pendingTokenSelect)) {
    const id = pendingTokenSelect;
    pendingTokenSelect = null;
    selectToken(id, { focusName: true });
    return;
  }
  if (selectedTokenId && !tokenById(selectedTokenId)) selectedTokenId = null;
  if (dragState && dragState.tokenId && !tokenById(dragState.tokenId)) {
    dragState = null;
    canvas.classList.remove("dragging-token");
  }
  renderTokenPanel();
  scheduleDraw();
}

function selectToken(id, { focusName = false } = {}) {
  selectedTokenId = id && tokenById(id) ? id : null;
  // One selection at a time, so Del and Esc are never ambiguous.
  if (selectedTokenId) editorClearSelection();
  showTokenError("");
  renderTokenPanel({ syncName: true });
  scheduleDraw();
  if (focusName && selectedTokenId) {
    tokenNameEl.focus();
    tokenNameEl.select();
  }
}

function showTokenError(msg) {
  tokenErrorEl.textContent = msg;
  tokenErrorEl.hidden = !msg;
}

function renderTokenPanel({ syncName = false } = {}) {
  addTokenBtn.disabled = !client || !map;
  tokenListEl.innerHTML = "";
  for (const t of tokens) {
    const li = document.createElement("li");
    li.classList.toggle("active", t._id === selectedTokenId);
    const dot = document.createElement("span");
    dot.className = "tokdot";
    dot.style.background = tokenColor(t);
    const nm = document.createElement("span");
    nm.className = "tokname";
    nm.textContent = t.name;
    const pos = document.createElement("span");
    pos.className = "count";
    pos.textContent = `${t.col}, ${t.row}`;
    li.append(dot, nm, pos);
    li.title = "Select and centre on this token";
    li.addEventListener("click", () => {
      selectToken(t._id);
      centreOn(t.col, t.row);
    });
    tokenListEl.appendChild(li);
  }
  tokenEmptyEl.hidden = tokens.length > 0;
  const sel = tokenById(selectedTokenId);
  tokenEditorEl.hidden = !sel;
  if (!sel) return;
  // Don't clobber a name the user is in the middle of typing.
  if (syncName || document.activeElement !== tokenNameEl) tokenNameEl.value = sel.name;
  const id = inMap(sel.col, sel.row) ? map.terrain[sel.row * map.meta.cols + sel.col] : null;
  tokenHexEl.textContent = `${sel.col}, ${sel.row}` + (id ? ` · ${nameOf[id] || id}` : "");
  const color = tokenColor(sel);
  for (const b of tokenColorsEl.children) {
    const on = b.dataset.color === color;
    b.classList.toggle("selected", on);
    b.setAttribute("aria-checked", String(on));
    b.tabIndex = on ? 0 : -1;
  }
}

// One swatch per palette colour, built once; renderTokenPanel marks the
// selected token's. A radio group: arrows move between swatches.
function buildColorSwatches() {
  for (const { hex, name } of TOKEN_COLORS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "colorswatch";
    b.dataset.color = hex;
    b.style.background = hex;
    b.title = name;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", name);
    b.addEventListener("click", () => setTokenColor(hex));
    tokenColorsEl.appendChild(b);
  }
  tokenColorsEl.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = [...tokenColorsEl.children];
    const i = all.indexOf(document.activeElement);
    const next = all[(Math.max(0, i) + step + all.length) % all.length];
    next.focus();
    setTokenColor(next.dataset.color);
  });
}

function centreOn(col, row) {
  if (!inMap(col, row)) return;
  const w = worldOf(col, row);
  view.offX = canvas.clientWidth / 2 - w.x * view.scale;
  view.offY = canvas.clientHeight / 2 - w.y * view.scale;
  scheduleDraw();
}

// Optimistically rewrite the token list query for the current map, so the
// map reflects a change at once; Convex rolls it back if the mutation fails.
function tokenOptimistic(slug, fn) {
  return store => {
    const cur = store.getQuery(tokenApi.list, { slug });
    if (cur !== undefined) store.setQuery(tokenApi.list, { slug }, fn(cur));
  };
}

function tokenMutation(name, args, update) {
  if (!client || !selectedSlug) return Promise.resolve(null);
  const options = update ? { optimisticUpdate: tokenOptimistic(selectedSlug, update) } : undefined;
  return client.mutation(tokenApi[name], args, options).catch(err => {
    showTokenError(cleanError(err));
    return null;
  });
}

function cleanError(err) {
  const msg = String(err && err.message || err);
  // Convex wraps server errors in request/stack detail; keep the reason.
  const m = msg.match(/Uncaught Error: ([^\n]+)/);
  return m ? m[1].trim() : msg;
}

function defaultTokenName() {
  const used = new Set(tokens.map(t => t.name));
  if (!used.has("Party")) return "Party";
  let n = 1;
  while (used.has(`Player ${n}`)) n++;
  return `Player ${n}`;
}

// Nearest in-map hex to (col, row) that no token occupies yet, so newly added
// tokens don't stack invisibly on top of each other.
function freeHexNear(col, row) {
  col = Math.min(map.meta.cols - 1, Math.max(0, col));
  row = Math.min(map.meta.rows - 1, Math.max(0, row));
  const taken = new Set(tokens.map(t => t.col + "," + t.row));
  let best = null, bestD = Infinity;
  for (let r = row - 6; r <= row + 6; r++) {
    for (let c = col - 6; c <= col + 6; c++) {
      if (!inMap(c, r) || taken.has(c + "," + r)) continue;
      const d = hexDistance(col, row, c, r);
      if (d < bestD) { best = { col: c, row: r }; bestD = d; }
    }
  }
  return best || { col, row };
}

async function addToken() {
  if (!map || !client || !selectedSlug) return;
  const centre = screenToHex(canvas.clientWidth / 2, canvas.clientHeight / 2);
  const { col, row } = freeHexNear(centre.col, centre.row);
  showTokenError("");
  const id = await tokenMutation("add",
    { slug: selectedSlug, name: defaultTokenName(), col, row });
  if (!id) return;
  if (tokenById(id)) selectToken(id, { focusName: true });
  else pendingTokenSelect = id;
}

function moveToken(id, col, row) {
  const t = tokenById(id);
  if (!t || (t.col === col && t.row === row)) return;
  showTokenError("");
  animateToken(id, tokenWorld(t), col, row);
  tokenMutation("move", { id, col, row },
    list => list.map(x => x._id === id ? { ...x, col, row } : x));
}

function renameToken() {
  const t = tokenById(selectedTokenId);
  if (!t) return;
  const name = tokenNameEl.value.trim();
  if (!name) {
    showTokenError("A token needs a name.");
    tokenNameEl.value = t.name;
    return;
  }
  showTokenError("");
  if (name === t.name) { tokenNameEl.value = name; return; }
  const id = t._id;
  tokenMutation("rename", { id, name },
    list => list.map(x => x._id === id ? { ...x, name } : x));
}

function setTokenColor(color) {
  const t = tokenById(selectedTokenId);
  if (!t || tokenColor(t) === color) return;
  showTokenError("");
  const id = t._id;
  tokenMutation("setColor", { id, color },
    list => list.map(x => x._id === id ? { ...x, color } : x));
}

function deleteToken() {
  const id = selectedTokenId;
  if (!id) return;
  selectedTokenId = null;
  showTokenError("");
  tokenMutation("remove", { id }, list => list.filter(x => x._id !== id));
  renderTokenPanel();
  scheduleDraw();
}

function subscribeTokens(slug) {
  stopTokenSubscription?.();
  stopTokenSubscription = client.onUpdate(tokenApi.list, { slug }, list => {
    if (selectedSlug !== slug) return;
    applyTokens(list);
  }, err => { showTokenError(`Token subscription failed: ${err.message}`); });
}

function clearTokens() {
  stopTokenSubscription?.();
  stopTokenSubscription = null;
  tokens = [];
  tokenAnims.clear();
  selectedTokenId = null;
  pendingTokenSelect = null;
  renderTokenPanel();
}

// ---------------------------------------------------------------- UI updates

function updateInfo() {
  if (!map) {
    mapInfo.textContent = "No maps loaded — run npm run maps:import.";
    return;
  }
  const m = map.meta;
  mapInfo.textContent =
    `${m.cols}×${m.rows} hexes · 1 hex = ${fmt(m.hexMiles)} mi · seed ${m.seed}`;
}

function updateHexInfo() {
  if (!inMap(hover ? hover.col : -1, hover ? hover.row : -1)) {
    hexInfoEl.textContent = "—";
    return;
  }
  const id = map.terrain[hover.row * map.meta.cols + hover.col];
  let text = `(${hover.col}, ${hover.row}) · ${nameOf[id] || id}`;
  const city = map.cities.find(c => c.col === hover.col && c.row === hover.row);
  if (city) text += ` · ${city.name}`;
  const roads = map.roads.filter(r =>
    r.path.some(cell => cell[0] === hover.col && cell[1] === hover.row));
  if (roads.length) {
    const named = roads.filter(r => r.name).map(r => r.name);
    text += named.length ? ` · ${named.join(", ")}` : " · road";
  }
  if (pins.length) {
    const last = pins[pins.length - 1];
    const d = hexDistance(last.col, last.row, hover.col, hover.row);
    text += ` · ${fmt(d)} hexes / ${fmt(d * map.meta.hexMiles)} mi from last pin`;
  }
  hexInfoEl.textContent = text;
}

function updateMeasureInfo() {
  if (!map) { measureInfoEl.textContent = ""; return; }
  if (!pins.length) {
    measureInfoEl.innerHTML = measureToggle.checked
      ? "Click hexes to pin a route."
      : "Enable <b>Measure</b>, then click hexes to pin a route.";
    return;
  }
  const milesPer = map.meta.hexMiles;
  let total = 0;
  const rows = [];
  pins.forEach((p, i) => {
    const id = map.terrain[p.row * map.meta.cols + p.col];
    let line = `${i + 1}. (${p.col}, ${p.row}) — ${nameOf[id] || id}`;
    if (i > 0) {
      const d = hexDistance(pins[i - 1].col, pins[i -1].row, p.col, p.row);
      total += d;
      line += ` → ${fmt(d)} hexes · ${fmt(d * milesPer)} mi`;
    }
    rows.push(`<li>${line}</li>`);
  });
  measureInfoEl.innerHTML =
    `<ol>${rows.join("")}</ol>` +
    `<p><b>Total: ${fmt(total)} hexes · ${fmt(total * milesPer)} mi</b></p>`;
}

function buildLegend() {
  legendEl.innerHTML = "";
  if (!map) return;
  for (const t of map.terrains) {
    const count = (map.counts && map.counts[t.id]) || 0;
    const li = document.createElement("li");
    li.dataset.id = t.id;
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = t.color;
    const nm = document.createElement("span");
    nm.textContent = t.name;
    const ct = document.createElement("span");
    ct.className = "count";
    ct.textContent = count.toLocaleString();
    li.append(sw, nm, ct);
    li.title = "Click to isolate this terrain";
    li.addEventListener("click", () => {
      focusTerrain = focusTerrain === t.id ? null : t.id;
      for (const el of legendEl.children) {
        el.classList.toggle("active", el.dataset.id === focusTerrain);
      }
      scheduleDraw();
    });
    legendEl.appendChild(li);
  }
}

function updateLegendCounts() {
  countsDirty = false;
  for (const li of legendEl.children) {
    const ct = li.querySelector(".count");
    if (ct) ct.textContent = (map.counts[li.dataset.id] || 0).toLocaleString();
  }
}

function rebuildSelector() {
  mapSelect.innerHTML = "";
  const slugs = Object.keys(MAPS).sort();
  for (const slug of slugs) {
    const opt = document.createElement("option");
    opt.value = slug;
    opt.textContent = (MAPS[slug].meta && MAPS[slug].meta.name) || slug;
    mapSelect.appendChild(opt);
  }
  mapSelect.disabled = slugs.length === 0;
}

// ---------------------------------------------------------------- map loading

// A live update usually changes a handful of cells (an edit here or in
// another window): repaint just those into the cached raster instead of
// rebuilding it, unless the grid or the terrain palette changed.
function syncTerrainCache(prev, next) {
  const same = prev && next && terrainCache && terrainCache.map === prev &&
    prev.meta.cols === next.meta.cols && prev.meta.rows === next.meta.rows &&
    normalizeRenderMode(prev.meta.renderMode) === normalizeRenderMode(next.meta.renderMode) &&
    prev.terrains.length === next.terrains.length &&
    prev.terrains.every((t, i) => t.id === next.terrains[i].id &&
      t.color === next.terrains[i].color && t.texture === next.terrains[i].texture);
  if (!same) {
    terrainCache = null;
    terrainDirty.clear();
    return;
  }
  const a = prev.terrain, b = next.terrain;
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) terrainDirty.add(i);
  terrainCache.map = next;
}

// Plain map JSON (the generate.py / maps:put format) without render caches.
function serializeMap(m) {
  return {
    meta: { ...m.meta },
    terrains: m.terrains.map(t => Object.fromEntries(
      Object.entries(t).filter(([k]) => !k.startsWith("_")))),
    counts: { ...m.counts },
    terrain: m.terrain.slice(),
    cities: m.cities.map(c => ({ ...c })),
    regionLabels: m.regionLabels.map(label => ({ ...label })),
    roads: m.roads.map(r => ({ ...r, path: r.path.map(c => c.slice()) })),
  };
}

function loadMap(slug) {
  if (!client) return;
  stopMapSubscription?.();
  const switched = selectedSlug !== slug;
  selectedSlug = slug;
  mapSelect.value = slug;
  if (newMapToEdit !== slug) newMapToEdit = null;
  if (switched) {
    map = null;
    terrainCache = null;
    pins = [];
    hover = null;
    focusTerrain = null;
    clearTokens();
    scheduleDraw();
  }
  if (switched || !stopTokenSubscription) subscribeTokens(slug);
  mapInfo.textContent = "Loading map…";
  stopMapSubscription = client.onUpdate(api.get, { slug }, data => {
    if (selectedSlug !== slug) return;
    applyMap(data);
  }, err => { mapInfo.textContent = `Map subscription failed: ${err.message}`; });
}

function applyMap(data) {
  const prev = map;
  const fit = !map || !data || map.meta.cols !== data.meta.cols || map.meta.rows !== data.meta.rows;
  // Renderer adds derived colors to terrain definitions; don't mutate the
  // subscription's cached query result.
  map = data ? structuredClone(data) : null;
  if (map) {
    map.meta.renderMode = normalizeRenderMode(map.meta.renderMode);
    map.terrain = JSON.parse(map.terrain);
    map.regionLabels ??= [];
    // Older maps store each road as a bare cell list or omit `size`.
    map.roads = map.roads.map(r => Array.isArray(r)
      ? { size: DEFAULT_ROAD_SIZE, path: r }
      : { size: DEFAULT_ROAD_SIZE, ...r });
  }
  syncTerrainCache(prev, map);
  if (!map) {
    pins = [];
    hover = null;
    legendEl.innerHTML = "";
    mapInfo.textContent = "Map no longer exists.";
    renderTokenPanel();
    updateHexInfo();
    updateMeasureInfo();
    scheduleDraw();
    return;
  }
  colorOf = {};
  nameOf = {};
  defOf = {};
  for (const t of map.terrains || []) {
    colorOf[t.id] = t.color;
    nameOf[t.id] = t.name;
    defOf[t.id] = t;
  }
  pins = pins.filter(p => inMap(p.col, p.row));
  if (hover && !inMap(hover.col, hover.row)) hover = null;
  if (!defOf[focusTerrain]) focusTerrain = null;
  updateMeasureInfo();
  updateHexInfo();
  buildLegend();
  updateInfo();
  renderTokenPanel();
  for (const el of legendEl.children) {
    el.classList.toggle("active", el.dataset.id === focusTerrain);
  }
  if (fit) fitView();
  else scheduleDraw();
  editorMapApplied();
  if (newMapToEdit === selectedSlug) {
    newMapToEdit = null;
    startNewMapEditing();
    fitView();
  }
}

// The view that shows the whole map centred in the canvas with a 16px
// margin. Depends on the current canvas size, so it is recomputed on every
// call rather than cached (the window may have been resized since).
function fitLayout() {
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const worldW = SQ3 * (map.meta.cols + 0.5);
  const worldH = 1.5 * (map.meta.rows - 1) + 2;
  const pad = 16;
  const s = Math.min((W - pad * 2) / worldW, (H - pad * 2) / worldH);
  const scale = Math.max(0.05, s);
  return {
    scale,
    offX: (W - worldW * scale) / 2,
    offY: (H - worldH * scale) / 2 + scale,
  };
}

function applyLayout(l) {
  view.scale = l.scale;
  view.offX = l.offX;
  view.offY = l.offY;
  scheduleDraw();
}

function fitView() {
  if (!map) return;
  applyLayout(fitLayout());
}

const MAX_SCALE = 80;

function zoomAt(mx, my, f) {
  const target = view.scale * f;
  // Zoom-out floor: the Fit zoom, so the map never shrinks past filling the
  // view. Capped at MAX_SCALE so a tiny map's floor can't exceed the ceiling.
  const fit = map ? fitLayout() : null;
  const floor = fit ? Math.min(MAX_SCALE, fit.scale) : 0.05;
  const ns = Math.min(MAX_SCALE, Math.max(floor, target));
  const af = ns / view.scale;
  if (af === 1) return;
  if (fit && ns === fit.scale && target <= fit.scale) {
    // Clamped at the floor: land exactly where Fit would, centred, rather
    // than wherever zooming around the pointer happens to leave the map.
    applyLayout(fit);
    return;
  }
  view.offX = mx - (mx - view.offX) * af;
  view.offY = my - (my - view.offY) * af;
  view.scale = ns;
  scheduleDraw();
}

function clearPins() {
  pins = [];
  updateMeasureInfo();
  updateHexInfo();
  scheduleDraw();
}

// ---------------------------------------------------------------- events

canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0016));
}, { passive: false });

canvas.addEventListener("pointerdown", (e) => {
  try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* synthetic pointer */ }
  const rect = canvas.getBoundingClientRect();
  const px = e.clientX - rect.left, py = e.clientY - rect.top;
  // Grabbing a token drags the token (except mid-paint, where a stroke must
  // start anywhere); edit tools may claim the press (painting, moving a
  // city); anywhere else pans the map.
  const token = e.button === 0 && !editorPainting() ? tokenAt(px, py) : null;
  if (!token && map && editorPointerDown(e, screenToHex(px, py), px, py)) {
    dragState = { edit: true };
    return;
  }
  dragState = { x: e.clientX, y: e.clientY, offX: view.offX, offY: view.offY, moved: false,
                tokenId: token ? token._id : null, px, py };
  canvas.classList.add(token ? "dragging-token" : "dragging");
});

canvas.addEventListener("pointermove", (e) => {
  const rect = canvas.getBoundingClientRect();
  const px = e.clientX - rect.left, py = e.clientY - rect.top;
  if (dragState && !dragState.edit) {
    const dx = e.clientX - dragState.x;
    const dy = e.clientY - dragState.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragState.moved = true;
    if (dragState.moved && dragState.tokenId) {
      dragState.px = px;
      dragState.py = py;
      scheduleDraw();
    } else if (dragState.moved) {
      view.offX = dragState.offX + dx;
      view.offY = dragState.offY + dy;
      scheduleDraw();
    }
  } else {
    canvas.classList.toggle("over-token", !!tokenAt(px, py));
  }
  const h = screenToHex(px, py);
  if (!hover || hover.col !== h.col || hover.row !== h.row) {
    hover = h;
    if (dragState && dragState.edit) editorPointerMove(h);
    updateHexInfo();
    scheduleDraw();
  }
});

canvas.addEventListener("pointerup", (e) => {
  canvas.classList.remove("dragging", "dragging-token");
  const drag = dragState;
  dragState = null;
  if (!drag) return;
  if (drag.edit) {
    editorPointerUp();
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const px = e.clientX - rect.left, py = e.clientY - rect.top;
  const h = screenToHex(px, py);
  if (drag.tokenId) {
    const token = tokenById(drag.tokenId);
    if (drag.moved) {
      // Travel to the hex under the pointer; a drop off the map (or off the
      // canvas) is discarded and the token stays where it was.
      if (onCanvas(px, py) && inMap(h.col, h.row)) moveToken(drag.tokenId, h.col, h.row);
      scheduleDraw();
      return;
    }
    selectToken(drag.tokenId);
    if (token && measureToggle.checked) addPin({ col: token.col, row: token.row });
    return;
  }
  if (drag.moved || !map) return;
  if (selectedTokenId) selectToken(null);
  if (e.button === 0 && editorClick(h, px, py)) return;
  if (measureToggle.checked && inMap(h.col, h.row)) addPin(h);
});

canvas.addEventListener("pointercancel", () => {
  canvas.classList.remove("dragging", "dragging-token");
  if (dragState && dragState.edit) editorPointerUp();
  dragState = null;
  scheduleDraw();
});

function addPin(h) {
  pins.push(h);
  updateMeasureInfo();
  updateHexInfo();
  scheduleDraw();
}

canvas.addEventListener("dblclick", (e) => {
  if (map) editorDoubleClick(e.offsetX, e.offsetY);
});

// Right-drag pans in edit mode; the browser menu would only get in the way.
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

canvas.addEventListener("pointerleave", () => {
  canvas.classList.remove("over-token");
  hover = null;
  updateHexInfo();
  scheduleDraw();
});

measureToggle.addEventListener("change", () => {
  if (measureToggle.checked) setEditActive(false);  // modes are exclusive
  canvas.classList.toggle("measuring", measureToggle.checked);
  updateMeasureInfo();
});

document.getElementById("zoomIn").addEventListener("click", () => {
  zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.3);
});
document.getElementById("zoomOut").addEventListener("click", () => {
  zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1 / 1.3);
});
document.getElementById("fitBtn").addEventListener("click", fitView);
document.getElementById("clearPins").addEventListener("click", clearPins);
addTokenBtn.addEventListener("click", addToken);
document.getElementById("tokenDelete").addEventListener("click", deleteToken);
buildColorSwatches();
tokenNameEl.addEventListener("change", renameToken);
tokenNameEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    tokenNameEl.blur();
  } else if (e.key === "Escape") {
    const t = tokenById(selectedTokenId);
    if (t) tokenNameEl.value = t.name;
    showTokenError("");
    tokenNameEl.blur();
  }
});

mapSelect.addEventListener("change", () => loadMap(mapSelect.value));

fileInput.addEventListener("change", () => {
  const file = fileInput.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const m = JSON.parse(reader.result);
      if (!m || !m.meta || !m.terrain || !m.meta.cols || !m.meta.rows) {
        throw new Error("not a map file");
      }
      const slug = String(m.meta.slug || file.name.replace(/\.json$/i, ""))
        .toLowerCase();
      if (!client) throw new Error("Convex is not configured");
      await client.mutation(api.put, {
        slug, data: { ...m, terrain: JSON.stringify(m.terrain) },
      });
      loadMap(slug);
    } catch (err) {
      alert("Could not load map: " + err.message);
    }
    fileInput.value = "";
  };
  reader.readAsText(file);
});

// True while focus is in a field that wants the keystrokes itself.
function isTyping(el) {
  const tag = el.tagName;
  if (tag === "SELECT" || tag === "TEXTAREA" || el.isContentEditable) return true;
  return tag === "INPUT" &&
    !["checkbox", "radio", "range", "button", "file"].includes(el.type);
}

window.addEventListener("keydown", (e) => {
  if (document.getElementById("newMapDialog").open) return;
  if (e.key === "Escape" && dragState && dragState.tokenId) {
    // Cancel the drag: the token stays put, and the release that follows
    // finds no drag to finish.
    dragState = null;
    canvas.classList.remove("dragging-token");
    scheduleDraw();
    return;
  }
  if (isTyping(e.target)) return;
  if (editorKeyDown(e)) return;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (e.key === "+" || e.key === "=") {
    zoomAt(W / 2, H / 2, 1.3);
  } else if (e.key === "-" || e.key === "_") {
    zoomAt(W / 2, H / 2, 1 / 1.3);
  } else if (e.key === "0") {
    fitView();
  } else if (e.key === "m" || e.key === "M") {
    measureToggle.checked = !measureToggle.checked;
    measureToggle.dispatchEvent(new Event("change"));
  } else if (e.key === "Escape") {
    clearPins();
    if (selectedTokenId) selectToken(null);
  } else if ((e.key === "Delete" || e.key === "Backspace") && selectedTokenId) {
    e.preventDefault();
    deleteToken();
  }
});

window.addEventListener("resize", scheduleDraw);

// ---------------------------------------------------------------- init
initEditor({
  get map() { return map; },
  get view() { return view; },
  get hover() { return hover; },
  get nameOf() { return nameOf; },
  get selectedSlug() { return selectedSlug; },
  client, api, canvas, ctx, measureToggle, scheduleDraw, worldOf, hexLine,
  hexesWithin, inMap, fmt, addHexPath, setTerrainAt, setRenderModeLocal, updateHexInfo,
  drawRoadPaths, serializeMap,
  clearTokenSelection: () => { if (selectedTokenId) selectToken(null); },
});
mapSelect.disabled = true;
initNewMap(client ? async args => {
  const slug = await client.mutation(api.create, args);
  // The catalog subscription may arrive before or after the mutation result.
  MAPS[slug] = { meta: { name: args.name } };
  rebuildSelector();
  newMapToEdit = slug;
  loadMap(slug);
} : null, cleanError);
fileInput.disabled = !client;
addTokenBtn.disabled = true;
if (!client) {
  mapInfo.textContent = "Set VITE_CONVEX_URL in .env.local to connect to Convex.";
} else {
  mapInfo.textContent = "Connecting to Convex…";
  client.onUpdate(api.list, {}, entries => {
    for (const slug of Object.keys(MAPS)) delete MAPS[slug];
    for (const entry of entries) MAPS[entry.slug] = { meta: { name: entry.name } };
    rebuildSelector();
    const next = MAPS[selectedSlug] ? selectedSlug : mapSelect.value;
    if (next) {
      mapSelect.value = next;
      if (next !== selectedSlug) loadMap(next);
    } else {
      stopMapSubscription?.();
      clearTokens();
      selectedSlug = null;
      applyMap(null);
      mapInfo.textContent = "No maps yet — create a New map, Open a JSON, or run npm run maps:import.";
    }
  }, err => { mapInfo.textContent = `Convex connection failed: ${err.message}`; });
}

// Read-only handles for debugging and browser tests (window.atlas.map ...).
window.atlas = {
  get map() { return map; },
  get view() { return view; },
  canvas, worldOf, scheduleDraw,
};
