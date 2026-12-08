import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RENDER_MODE, RENDER_MODE_OPTIONS, RENDER_MODES,
  drawColoredPencilTerrainRange, hexChord, normalizeRenderMode,
} from "../web/render-modes.js";

const SQ3 = Math.sqrt(3);
const approx = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test("render mode registry includes regular and colored_pencil with regular default", () => {
  assert.equal(DEFAULT_RENDER_MODE, "regular");
  assert.deepEqual([...RENDER_MODES], ["regular", "colored_pencil"]);
  assert.deepEqual(RENDER_MODE_OPTIONS.map(o => o.id), ["regular", "colored_pencil"]);
  assert.equal(normalizeRenderMode(undefined), "regular");
  assert.equal(normalizeRenderMode("unknown_mode"), "regular");
  assert.equal(normalizeRenderMode("regular"), "regular");
  assert.equal(normalizeRenderMode("colored_pencil"), "colored_pencil");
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
  } finally {
    globalThis.Path2D = PrevPath2D;
  }
});
