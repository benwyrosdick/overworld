import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RENDER_MODE, GRAPHITE_GRADES, GRAPHITE_PAPER, RENDER_MODE_OPTIONS,
  RENDER_MODES, drawColoredPencilRoads, drawColoredPencilTerrainRange,
  drawMarioWorldCities, drawMarioWorldRoads, drawMarioWorldTerrainRange,
  drawPencilRoads, drawPencilTerrainRange, hexChord, normalizeRenderMode,
  smwTerrainColors,
} from "../web/render-modes.js";
import { buildRoadLayout } from "../web/roads.js";

const SQ3 = Math.sqrt(3);
const approx = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test("render mode registry includes regular, colored_pencil, pencil, and mario_world with regular default", () => {
  assert.equal(DEFAULT_RENDER_MODE, "regular");
  assert.deepEqual([...RENDER_MODES], ["regular", "colored_pencil", "pencil", "mario_world"]);
  assert.deepEqual(RENDER_MODE_OPTIONS.map(o => o.id), ["regular", "colored_pencil", "pencil", "mario_world"]);
  assert.deepEqual(
    RENDER_MODE_OPTIONS.map(o => o.label),
    ["Regular", "Colored pencil", "Pencil", "Super Mario World"],
  );
  assert.equal(normalizeRenderMode(undefined), "regular");
  assert.equal(normalizeRenderMode("unknown_mode"), "regular");
  assert.equal(normalizeRenderMode("regular"), "regular");
  assert.equal(normalizeRenderMode("colored_pencil"), "colored_pencil");
  assert.equal(normalizeRenderMode("pencil"), "pencil");
  assert.equal(normalizeRenderMode("mario_world"), "mario_world");
});

test("hexChord computes exact intersections for pointy-top hexes and rejects misses", () => {
  const s = 40;
  // Horizontal chord through centre spans [-√3/2·s, +√3/2·s]
  const horiz = hexChord(0, 1, 0, 0, 1, s);
  assert.ok(horiz);
  approx(horiz[0], -(SQ3 / 2) * s);
  approx(horiz[1], (SQ3 / 2) * s);

  // Vertical chord through centre spans [-s, +s] (pointy top to pointy bottom)
  const vert = hexChord(0, 0, 1, -1, 0, s);
  assert.ok(vert);
  approx(vert[0], -s);
  approx(vert[1], s);

  // Diagonal line passing outside the hex returns null
  const ang = -0.56;
  const dx = Math.cos(ang), dy = Math.sin(ang);
  const nx = -dy, ny = dx;
  assert.equal(hexChord(s * 1.1, dx, dy, nx, ny, s), null);
  const midDiag = hexChord(0, dx, dy, nx, ny, s);
  assert.ok(midDiag && midDiag[1] > midDiag[0]);
});

test("drawColoredPencilTerrainRange renders fills, pencil strokes, edges, and glyphs cleanly", () => {
  // Minimal Path2D shim for Node test environments
  const PrevPath2D = globalThis.Path2D;
  globalThis.Path2D = class MockPath2D {
    constructor() { this.ops = 0; }
    moveTo() { this.ops++; }
    lineTo() { this.ops++; }
    quadraticCurveTo() { this.ops++; }
    arc() { this.ops++; }
    closePath() { this.ops++; }
  };
  try {
    let fills = 0, strokes = 0;
    const ctx = {
      globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1, lineCap: "", lineJoin: "",
      save() {}, restore() {},
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {},
      fill() { fills++; },
      stroke() { strokes++; },
      createPattern() { return null; },
    };
    const CORNER_X = [], CORNER_Y = [];
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 6 + k * Math.PI / 3;
      CORNER_X.push(Math.cos(a));
      CORNER_Y.push(Math.sin(a));
    }
    const terrains = [
      { id: "forest", name: "Forest", color: "#41763f", texture: "trees" },
      { id: "ocean", name: "Ocean", color: "#2a6f96", texture: "waves" },
      { id: "mountains", name: "Mountains", color: "#8d867c", texture: "ridges" },
    ];
    const map = {
      meta: { cols: 3, rows: 2, renderMode: "colored_pencil" },
      terrains,
      terrain: ["forest", "ocean", "mountains", "forest", "mountains", "ocean"],
    };
    const defOf = Object.fromEntries(terrains.map(t => [t.id, t]));
    const env = {
      map, defOf, focusTerrain: null, CORNER_X, CORNER_Y,
      SHADE_AMTS: [-0.08, -0.035, 0, 0.045, 0.09],
      GLYPH_COUNTS: { trees: 4, waves: 3, ridges: 3 },
      addHexPath(p) { p.moveTo(0, 0); p.closePath(); },
      mottleLevel: () => 2,
      hexRng: () => { let v = 0.25; return () => { v = (v + 0.37) % 1; return v; }; },
      glyphKindOf: d => d.texture,
    };

    drawColoredPencilTerrainRange(ctx, 28, 10, 10, 0, 1, 0, 2, env);
    assert.ok(fills > 0, "should fill base washes and glyph fills");
    assert.ok(strokes > 0, "should stroke pencil hatches, borders, and glyphs");

    // Legend isolation mode also runs cleanly without throwing.
    fills = 0; strokes = 0;
    drawColoredPencilTerrainRange(ctx, 28, 10, 10, 0, 1, 0, 2, { ...env, focusTerrain: "forest" });
    assert.ok(fills > 0);
    assert.ok(strokes > 0);

    // Colored pencil roads render base washes, longitudinal strokes, sketchy borders & ticks.
    const worldOf = (col, row) => ({ x: SQ3 * (col + 0.5 * (row & 1)), y: 1.5 * row });
    const view = { scale: 28, offX: 10, offY: 10 };
    const layout = buildRoadLayout(
      [
        { size: "trade", path: [[0, 0], [1, 0], [2, 0]] },
        { size: "trail", path: [[1, 0], [1, 1], [2, 1]] },
      ],
      [], 3, worldOf, view, hw => hw + 0.045 * view.scale,
    );
    fills = 0; strokes = 0;
    drawColoredPencilRoads(ctx, layout, view, {
      terrain: map.terrain, defOf, SHADE_AMTS: env.SHADE_AMTS,
      mottleLevel: env.mottleLevel, hexRng: env.hexRng,
      tick: 0.045 * view.scale, step: 0.18 * view.scale,
    });
    assert.ok(fills > 0 && strokes > 0);
  } finally {
    globalThis.Path2D = PrevPath2D;
  }
});

test("Super Mario World renderer draws terrain cliffs, roads/bridges, and level-node cities cleanly", () => {
  const PrevPath2D = globalThis.Path2D;
  globalThis.Path2D = class MockPath2D {
    constructor() { this.ops = 0; }
    moveTo() { this.ops++; }
    lineTo() { this.ops++; }
    quadraticCurveTo() { this.ops++; }
    arc() { this.ops++; }
    closePath() { this.ops++; }
  };
  try {
    let fills = 0, strokes = 0, texts = 0;
    const ctx = {
      globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1, lineCap: "", lineJoin: "",
      font: "", textAlign: "", textBaseline: "",
      save() {}, restore() {}, clip() {},
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
      arc() {}, ellipse() {}, rect() {},
      fill() { fills++; },
      stroke() { strokes++; },
      fillRect() { fills++; },
      strokeRect() { strokes++; },
      fillText() { texts++; },
      strokeText() { texts++; },
    };
    const CORNER_X = [], CORNER_Y = [];
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 6 + k * Math.PI / 3;
      CORNER_X.push(Math.cos(a));
      CORNER_Y.push(Math.sin(a));
    }
    const terrains = [
      { id: "plains", name: "Plains", color: "#a6b968", texture: "grass" },
      { id: "forest", name: "Forest", color: "#41763f", texture: "trees" },
      { id: "hills", name: "Hills", color: "#a68e66", texture: "bumps" },
      { id: "mountains", name: "Mountains", color: "#8d867c", texture: "ridges" },
      { id: "ocean", name: "Ocean", color: "#2a6f96", texture: "waves" },
    ];
    // Top row land, bottom row ocean so south-facing 3D cliffs + sea foam are exercised.
    const map = {
      meta: { cols: 4, rows: 2, renderMode: "mario_world" },
      terrains,
      terrain: ["plains", "forest", "hills", "mountains", "ocean", "ocean", "ocean", "ocean"],
    };
    const defOf = Object.fromEntries(terrains.map(t => [t.id, t]));
    assert.equal(smwTerrainColors(defOf.ocean, d => d.texture).water, true);
    assert.equal(smwTerrainColors(defOf.plains, d => d.texture).water, false);

    drawMarioWorldTerrainRange(ctx, 28, 20, 20, 0, 1, 0, 3, {
      map, defOf, focusTerrain: null, CORNER_X, CORNER_Y,
      GLYPH_COUNTS: { grass: 3, trees: 4, bumps: 2, ridges: 3, waves: 3 },
      addHexPath(p) { p.moveTo(0, 0); p.closePath(); },
      mottleLevel: () => 2,
      hexRng: () => { let v = 0.15; return () => { v = (v + 0.31) % 1; return v; }; },
      glyphKindOf: d => d.texture,
    });
    assert.ok(fills > 0 && strokes > 0);

    const worldOf = (col, row) => ({ x: SQ3 * (col + 0.5 * (row & 1)), y: 1.5 * row });
    const view = { scale: 28, offX: 20, offY: 20 };
    const cities = [
      { col: 0, row: 0, name: "Yoshi's House", kind: "town" },
      { col: 1, row: 0, name: "Donut Secret", kind: "city" },
      { col: 2, row: 0, name: "Forest Fort", kind: "major" },
      { col: 3, row: 0, name: "Bowser Keep", kind: "capital" },
    ];
    // Road crosses both land and water (testing bridge plank path).
    const layout = buildRoadLayout(
      [{ size: "main", path: [[0, 0], [1, 0], [1, 1], [2, 1]] }],
      cities, 4, worldOf, view, hw => hw + 0.045 * view.scale,
    );
    const bandQuad = () => { fills++; };
    fills = 0; strokes = 0;
    drawMarioWorldRoads(ctx, layout, view.scale, map.terrain, defOf, d => d.texture, bandQuad);
    assert.ok(fills > 0 && strokes > 0);

    fills = 0; strokes = 0; texts = 0;
    drawMarioWorldCities(ctx, cities, worldOf, view, 800, 600, () => 1.5);
    assert.ok(fills > 0 && strokes > 0);
    assert.equal(texts, cities.length * 2);
  } finally {
    globalThis.Path2D = PrevPath2D;
  }
});

test("Pencil renderer draws cool paper, distinct 2H/HB/2B/4B graphite strokes, borders, glyphs, and roads", () => {
  const PrevPath2D = globalThis.Path2D;
  globalThis.Path2D = class MockPath2D {
    constructor() { this.ops = 0; }
    moveTo() { this.ops++; }
    lineTo() { this.ops++; }
    quadraticCurveTo() { this.ops++; }
    arc() { this.ops++; }
    closePath() { this.ops++; }
  };
  try {
    const parseHex = hex => {
      const n = parseInt(hex.slice(1), 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    };
    const luma = hex => {
      const [r, g, b] = parseHex(hex);
      return 0.299 * r + 0.587 * g + 0.114 * b;
    };

    // Cool paper is not warm cream (#f4edd9): blue channel >= red channel.
    const [pr, , pb] = parseHex(GRAPHITE_PAPER);
    assert.ok(pb >= pr, `GRAPHITE_PAPER (${GRAPHITE_PAPER}) should be cool, not warm`);

    // 2H -> HB -> 2B -> 4B get strictly darker and strictly broader.
    const grades = ["2H", "HB", "2B", "4B"];
    for (let i = 0; i < grades.length - 1; i++) {
      const a = GRAPHITE_GRADES[grades[i]];
      const b = GRAPHITE_GRADES[grades[i + 1]];
      assert.ok(luma(a.color) > luma(b.color), `${grades[i]} should be lighter than ${grades[i + 1]}`);
      assert.ok(a.minW < b.minW, `${grades[i]} minW should be finer than ${grades[i + 1]}`);
      assert.ok(a.widths[1] < b.widths[1], `${grades[i]} width should be finer than ${grades[i + 1]}`);
    }

    const strokeLog = [];
    const fillColors = new Set();
    let fills = 0, strokes = 0;
    const ctx = {
      globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1, lineCap: "", lineJoin: "",
      save() {}, restore() {},
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {},
      fill() { fills++; if (typeof this.fillStyle === "string") fillColors.add(this.fillStyle); },
      stroke(p) {
        strokes++;
        strokeLog.push({ color: this.strokeStyle, width: this.lineWidth, ops: p ? p.ops : 1 });
      },
      createPattern() { return null; },
    };

    const CORNER_X = [], CORNER_Y = [];
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 6 + k * Math.PI / 3;
      CORNER_X.push(Math.cos(a));
      CORNER_Y.push(Math.sin(a));
    }
    const terrains = [
      { id: "plains", name: "Plains", color: "#a6b968", texture: "grass" },
      { id: "forest", name: "Forest", color: "#41763f", texture: "trees" },
      { id: "ocean", name: "Ocean", color: "#2a6f96", texture: "waves" },
      { id: "mountains", name: "Mountains", color: "#8d867c", texture: "ridges" },
    ];
    const map = {
      meta: { cols: 4, rows: 2, renderMode: "pencil" },
      terrains,
      terrain: ["plains", "forest", "mountains", "ocean", "ocean", "forest", "mountains", "plains"],
    };
    const defOf = Object.fromEntries(terrains.map(t => [t.id, t]));
    const env = {
      map, defOf, focusTerrain: null, CORNER_X, CORNER_Y,
      SHADE_AMTS: [-0.08, -0.035, 0, 0.045, 0.09],
      GLYPH_COUNTS: { grass: 3, trees: 4, waves: 3, ridges: 3 },
      addHexPath(p) { p.moveTo(0, 0); p.closePath(); },
      mottleLevel: () => 2,
      hexRng: () => { let v = 0.25; return () => { v = (v + 0.37) % 1; return v; }; },
      glyphKindOf: d => d.texture,
    };

    // Default zoom (s = 8) must draw all four graphite grades with visible strokes.
    drawPencilTerrainRange(ctx, 8, 10, 10, 0, 1, 0, 3, env);
    assert.ok(fills > 0 && strokes > 0);
    for (const grade of grades) {
      const col = GRAPHITE_GRADES[grade].color;
      assert.ok(
        strokeLog.some(e => e.color === col && e.ops > 0),
        `expected non-empty ${grade} strokes at default zoom`,
      );
    }
    // Every fill and stroke color is near-neutral (no chromatic pigment).
    for (const col of [...fillColors, ...strokeLog.map(e => e.color)]) {
      const [r, g, b] = parseHex(col);
      assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 16, `expected monochrome graphite/paper, got ${col}`);
    }

    // Legend focus runs cleanly.
    fills = 0; strokes = 0;
    drawPencilTerrainRange(ctx, 28, 10, 10, 0, 1, 0, 3, { ...env, focusTerrain: "forest" });
    assert.ok(fills > 0 && strokes > 0);

    // Pencil roads render graphite strokes and borders for trail/main/trade.
    const worldOf = (col, row) => ({ x: SQ3 * (col + 0.5 * (row & 1)), y: 1.5 * row });
    const view = { scale: 28, offX: 10, offY: 10 };
    const layout = buildRoadLayout(
      [
        { size: "trade", path: [[0, 0], [1, 0], [2, 0]] },
        { size: "main", path: [[1, 0], [1, 1], [2, 1]] },
        { size: "trail", path: [[2, 0], [3, 0]] },
      ],
      [], 4, worldOf, view, hw => hw + 0.045 * view.scale,
    );
    fills = 0; strokes = 0; strokeLog.length = 0;
    drawPencilRoads(ctx, layout, view, {
      terrain: map.terrain, defOf, SHADE_AMTS: env.SHADE_AMTS,
      mottleLevel: env.mottleLevel, hexRng: env.hexRng,
      tick: 0.045 * view.scale, step: 0.18 * view.scale,
    });
    assert.ok(fills > 0 && strokes > 0);
    for (const grade of grades) {
      const col = GRAPHITE_GRADES[grade].color;
      assert.ok(
        strokeLog.some(e => e.color === col && e.ops > 0),
        `expected non-empty ${grade} road strokes`,
      );
    }
  } finally {
    globalThis.Path2D = PrevPath2D;
  }
});
