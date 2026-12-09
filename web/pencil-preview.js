// Throwaway harness: renders a synthetic map in Colored Pencil mode for visual checks.
import { drawColoredPencilTerrainRange, drawColoredPencilRoads } from "./render-modes.js";
import { buildRoadLayout, ROAD_TICK } from "./roads.js";

const SQ3 = Math.sqrt(3);
const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d");

// --- env helpers mirrored from web/app.js ---
const CORNER_X = [], CORNER_Y = [];
for (let k = 0; k < 6; k++) {
  const a = Math.PI / 6 + k * Math.PI / 3;
  CORNER_X.push(Math.cos(a));
  CORNER_Y.push(Math.sin(a));
}

const SHADE_AMTS = [-0.08, -0.035, 0.0, 0.045, 0.09];
const GLYPH_COUNTS = {
  trees: 4, jungle: 5, conifers: 3, ridges: 3, bumps: 2,
  waves: 3, grass: 3, tufts: 2, dunes: 3, frost: 2, reeds: 3,
};
const KIND_BY_ID = {
  ocean_deep: "waves", ocean: "waves", sea_shallow: "waves",
  coast: "waves", swamp: "reeds", jungle: "jungle", forest: "trees",
  plains: "grass", savanna: "tufts", desert: "dunes", taiga: "conifers",
  tundra: "frost", hills: "bumps", mountains: "ridges",
};

function ih2(x, y) {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function vnoise2(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const h00 = ih2(ix, iy), h10 = ih2(ix + 1, iy);
  const h01 = ih2(ix, iy + 1), h11 = ih2(ix + 1, iy + 1);
  const a = h00 + (h10 - h00) * sx;
  const b = h01 + (h11 - h01) * sy;
  return a + (b - a) * sy;
}

function mottleLevel(col, row) {
  const n = vnoise2(col * 0.16, row * 0.16) * 0.6 +
            vnoise2(col * 0.42 + 91.7, row * 0.42 + 17.3) * 0.4;
  return Math.min(SHADE_AMTS.length - 1, (n * SHADE_AMTS.length) | 0);
}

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

function glyphKindOf(def) {
  if (def._kind === undefined) {
    def._kind = GLYPH_COUNTS[def.texture] ? def.texture
      : (KIND_BY_ID[def.id] || "dots");
  }
  return def._kind;
}

function addHexPath(p, cx, cy, s) {
  p.moveTo(cx + CORNER_X[0] * s, cy + CORNER_Y[0] * s);
  for (let k = 1; k < 6; k++) {
    p.lineTo(cx + CORNER_X[k] * s, cy + CORNER_Y[k] * s);
  }
  p.closePath();
}

// --- synthetic map ---
const defs = [
  { id: "ocean", name: "Ocean", color: "#2a6f96", texture: "waves" },
  { id: "forest", name: "Forest", color: "#41763f", texture: "trees" },
  { id: "plains", name: "Plains", color: "#9ab058", texture: "grass" },
  { id: "mountains", name: "Mountains", color: "#8d867c", texture: "ridges" },
  { id: "desert", name: "Desert", color: "#d3b878", texture: "dunes" },
];
const defOf = Object.fromEntries(defs.map(d => [d.id, d]));

const cols = 34, rows = 22;
const s = 30;
const terrain = new Array(cols * rows);
for (let r = 0; r < rows; r++) {
  for (let c = 0; c < cols; c++) {
    const n = vnoise2(c * 0.11 + 5, r * 0.11 + 5);
    const n2 = vnoise2(c * 0.08 + 61, r * 0.08 + 29);
    let id;
    if (n < 0.36) id = "ocean";
    else if (n2 < 0.32) id = "desert";
    else if (n > 0.66) id = "mountains";
    else if (n2 > 0.58) id = "forest";
    else id = "plains";
    terrain[r * cols + c] = id;
  }
}

const worldOf = (col, row) => ({ x: SQ3 * (col + 0.5 * (row & 1)), y: 1.5 * row });
const view = { scale: s, offX: 60, offY: 50 };
const roads = [
  { size: "trade", path: [[2, 4], [6, 5], [10, 6], [14, 5], [18, 6], [22, 7], [27, 8]] },
  { size: "main", path: [[3, 15], [7, 13], [11, 12], [15, 13], [19, 15], [24, 16], [29, 15]] },
  { size: "trail", path: [[12, 2], [12, 5], [13, 8], [13, 12]] },
];
const layout = buildRoadLayout(roads, [], cols, worldOf, view, hw => hw + ROAD_TICK * s);

const map = { meta: { cols, rows, renderMode: "colored_pencil" }, terrains: defs, terrain };
const env = {
  map, defOf, focusTerrain: null, CORNER_X, CORNER_Y, SHADE_AMTS,
  GLYPH_COUNTS, addHexPath, mottleLevel, hexRng, glyphKindOf,
};

ctx.fillStyle = "#f4edd9";
ctx.fillRect(0, 0, canvas.width, canvas.height);
drawColoredPencilTerrainRange(ctx, s, view.offX, view.offY, 0, rows - 1, 0, cols - 1, env);
drawColoredPencilRoads(ctx, layout, view, {
  terrain, defOf, SHADE_AMTS, mottleLevel, hexRng,
  tick: ROAD_TICK * s, step: 0.18 * s,
});

document.title = "ready";