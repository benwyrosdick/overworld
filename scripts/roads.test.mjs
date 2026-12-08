import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRoadGraph, buildRoadLayout, cornerFillet, distanceToRoadPath,
  ROAD_HALF_WIDTHS, ROAD_TICK, roadHalfWidth, traceRoadPath,
} from "../web/roads.js";

const SQ3 = Math.sqrt(3);
const worldOf = (col, row) => ({ x: SQ3 * (col + 0.5 * (row & 1)), y: 1.5 * row });
const approx = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test("alternating north-south zigzag produces a dead-straight vertical line with zero interior fillets", () => {
  const cols = 10;
  const view = { scale: 40, offX: 0, offY: 0 };
  // odd-r alternating SW / SE steps: (2,1) -> (2,2) -> (2,3) -> (2,4) -> (2,5) -> (2,6)
  const nsRoad = [[2, 1], [2, 2], [2, 3], [2, 4], [2, 5], [2, 6]];
  const layout = buildRoadLayout([nsRoad], [], cols, worldOf, view, 0.225 * view.scale);

  // Only the two endpoint hub transitions (leaving (2,1) and entering (2,6)) bend;
  // all interior shared borders along the N-S corridor are collinear (0 fillets).
  assert.equal(layout.fillets.length, 2);
  // Every pass-through straight chord along the N-S corridor is vertical at the same x.
  assert.equal(layout.straights.length, 4);
  const expectedX = SQ3 * 2.25 * view.scale;
  for (const st of layout.straights) {
    approx(st.ax, expectedX);
    approx(st.bx, expectedX);
  }
});

test("alternating ENE-WSW zigzag also aligns collinearly across edge midpoints", () => {
  const cols = 12;
  const view = { scale: 30, offX: 0, offY: 0 };
  // Alternating E and SE: (1,1) -> (2,1) -> (3,2) -> (4,2) -> (4,3) -> (5,3)
  const eseRoad = [[1, 1], [2, 1], [3, 2], [4, 2], [4, 3], [5, 3]];
  const layout = buildRoadLayout([eseRoad], [], cols, worldOf, view, 0.225 * view.scale);
  assert.equal(layout.fillets.length, 2); // only the two endpoint hub transitions
  // All interior straight chords share the exact same +30° heading.
  for (const st of layout.straights) {
    const ang = Math.atan2(st.by - st.ay, st.bx - st.ax);
    approx(ang, Math.PI / 6);
  }
});

test("30° corner fillet between straight and bend hexes is tangent to both segments", () => {
  const s = 40;
  const f = cornerFillet(0, 0, SQ3 * s, 0, SQ3 * s + 1.5 * s * Math.cos(Math.PI / 6), 1.5 * s * Math.sin(Math.PI / 6), 0.225 * s);
  assert.ok(f);
  approx(f.theta, Math.PI / 6);
  approx(f.trim, 0.75 * s);
  approx(f.radius, (0.75 * s) / Math.tan(Math.PI / 12));
  approx(f.ox + Math.cos(f.a1) * f.radius, f.t1x);
  approx(f.oy + Math.sin(f.a1) * f.radius, f.t1y);
  approx(f.ox + Math.cos(f.a2) * f.radius, f.t2x);
  approx(f.oy + Math.sin(f.a2) * f.radius, f.t2y);
});

test("junctions with 3+ road edges and city hexes stay anchored at hex centres", () => {
  const cols = 10;
  const view = { scale: 50, offX: 0, offY: 0 };
  // Road 1 bends at (2,1): SW (2,2) -> C (2,1) -> E (3,1)
  const r1 = [[2, 2], [2, 1], [3, 1]];
  // Road 2 branches off (2,1) toward NW (2,0), giving (2,1) 3 road edges
  const r2 = [[2, 1], [2, 0]];
  const C = worldOf(2, 1);
  const cx = C.x * view.scale, cy = C.y * view.scale;

  const inspect = (paths, cities = []) => {
    const layout = buildRoadLayout(paths, cities, cols, worldOf, view, 0.225 * view.scale);
    const ops = [];
    const ctx = {
      beginPath() { ops.push("begin"); },
      moveTo(x, y) { ops.push(["moveTo", x, y]); },
      lineTo(x, y) { ops.push(["lineTo", x, y]); },
      arc(x, y, r) { ops.push(["arc", x, y, r]); },
    };
    traceRoadPath(ctx, r1, layout, cols);
    const dCenter = distanceToRoadPath(cx, cy, r1, layout, cols);
    return { layout, ops, dCenter };
  };

  // Single road with 2 edges on (2,1): (2,1) is a pass-through hex, not a hub.
  const solo = inspect([r1]);
  assert.equal(solo.layout.isHub.get(1 * cols + 2), false);
  assert.ok(solo.ops.some(op => Array.isArray(op) && op[0] === "arc"));
  assert.ok(solo.dCenter > 10, `expected curved road away from centre, got ${solo.dCenter}`);

  // Two roads meeting at (2,1) (3 edges): (2,1) becomes a hub passing through its hex centre.
  const joined = inspect([r1, r2]);
  assert.equal(joined.layout.isHub.get(1 * cols + 2), true);
  approx(joined.dCenter, 0, 1e-6);

  // City on (2,1) with 2 edges: also hubs at its hex centre.
  const withCity = inspect([r1], [{ col: 2, row: 1 }]);
  assert.equal(withCity.layout.isHub.get(1 * cols + 2), true);
  approx(withCity.dCenter, 0, 1e-6);
});

test("buildRoadGraph deduplicates shared road stretches across multiple roads", () => {
  const cols = 10;
  const graph = buildRoadGraph([
    [[1, 1], [2, 1], [3, 1]],
    [[1, 1], [2, 1], [3, 1]],
  ], cols);
  assert.equal(graph.get(1 * cols + 2).neighbors.length, 2);
});

test("roadHalfWidth maps each size narrowest to widest and defaults to main", () => {
  assert.equal(roadHalfWidth("trail"), 0.08);
  assert.equal(roadHalfWidth("secondary"), 0.13);
  assert.equal(roadHalfWidth("main"), 0.18);
  assert.equal(roadHalfWidth("trade"), 0.30);
  assert.equal(roadHalfWidth(undefined), ROAD_HALF_WIDTHS.main);
  assert.equal(roadHalfWidth("unknown"), ROAD_HALF_WIDTHS.main);
  assert.ok(roadHalfWidth("trail") < roadHalfWidth("secondary"));
  assert.ok(roadHalfWidth("secondary") < roadHalfWidth("main"));
  assert.ok(roadHalfWidth("main") < roadHalfWidth("trade"));
});

test("mixed-size junction follows the two widest exits while narrower branches join its midpoint", () => {
  const cols = 10;
  const view = { scale: 40, offX: 0, offY: 0 };
  const s = view.scale;
  // Main road bends 60° through (3,3): SW (3,4) -> (3,3) -> E (4,3); trail joins from NW (3,2).
  const main = { size: "main", path: [[2, 5], [3, 4], [3, 3], [4, 3], [5, 3]] };
  const trail = { size: "trail", path: [[3, 1], [3, 2], [3, 3]] };
  const layout = buildRoadLayout([main, trail], [], cols, worldOf, view, hw => hw + ROAD_TICK * s);

  const jIdx = 3 * cols + 3;
  assert.equal(layout.isHub.get(jIdx), false, "two widest exits should not break into a hub");
  const th = layout.through.get(jIdx);
  assert.ok(th);
  approx(th.hw, 0.18 * s);
  assert.equal(th.branches.length, 1);
  approx(th.branches[0].hw, 0.08 * s);

  // Main road trace curves smoothly past (3,3) without visiting the hex centre.
  const C = worldOf(3, 3);
  const cx = C.x * s, cy = C.y * s;
  const dMainCenter = distanceToRoadPath(cx, cy, main.path, layout, cols);
  assert.ok(dMainCenter > 10, `expected main road to curve away from centre, got ${dMainCenter}`);
  approx(distanceToRoadPath(th.kx, th.ky, main.path, layout, cols), 0, 1e-6);

  // Trail terminates right at the dominant chord midpoint K.
  approx(distanceToRoadPath(th.kx, th.ky, trail.path, layout, cols), 0, 1e-6);

  // Trail pass-through hex (3,2) keeps Trail width on its straight chord.
  const trailStraight = layout.straights.find(st => st.col === 3 && st.row === 2);
  assert.ok(trailStraight);
  approx(trailStraight.hw, 0.08 * s);

  // If a city sits on the mixed-size junction, it stays anchored as a hub at the hex centre.
  const cityLayout = buildRoadLayout([main, trail], [{ col: 3, row: 3 }], cols, worldOf, view, hw => hw + ROAD_TICK * s);
  assert.equal(cityLayout.isHub.get(jIdx), true);
  approx(distanceToRoadPath(cx, cy, main.path, cityLayout, cols), 0, 1e-6);
});

test("junctions without a unique widest pair fall back to a hub sized to the widest spoke", () => {
  const cols = 10;
  const view = { scale: 40, offX: 0, offY: 0 };
  const s = view.scale;
  // One trade road terminates at (2,2) where two secondary roads branch out (1 widest, not 2).
  const trade = { size: "trade", path: [[1, 2], [2, 2]] };
  const secA = { size: "secondary", path: [[2, 2], [3, 2]] };
  const secB = { size: "secondary", path: [[2, 2], [2, 1]] };
  const layout = buildRoadLayout([trade, secA, secB], [], cols, worldOf, view, hw => hw + ROAD_TICK * s);

  const junctionIdx = 2 * cols + 2;
  const hub = layout.hubs.find(h => h.idx === junctionIdx);
  assert.ok(hub, "1-widest junction should be a hub");
  approx(hub.hw, 0.30 * s);

  const spokeWidths = hub.spokes.map(sp => sp.hw).sort((a, b) => a - b);
  assert.equal(spokeWidths.length, 3);
  approx(spokeWidths[0], 0.13 * s);
  approx(spokeWidths[1], 0.13 * s);
  approx(spokeWidths[2], 0.30 * s);
});

test("end-to-end size transition becomes a hub sized to the wider road", () => {
  const cols = 10;
  const view = { scale: 40, offX: 0, offY: 0 };
  const s = view.scale;
  const main = { size: "main", path: [[1, 2], [2, 2]] };
  const secondary = { size: "secondary", path: [[2, 2], [3, 2]] };
  const layout = buildRoadLayout([main, secondary], [], cols, worldOf, view, hw => hw + ROAD_TICK * s);

  const meetIdx = 2 * cols + 2;
  assert.equal(layout.isHub.get(meetIdx), true);
  const hub = layout.hubs.find(h => h.idx === meetIdx);
  assert.ok(hub);
  approx(hub.hw, 0.18 * s);
  const spokeWidths = hub.spokes.map(sp => sp.hw).sort((a, b) => a - b);
  approx(spokeWidths[0], 0.13 * s);
  approx(spokeWidths[1], 0.18 * s);
});

test("shared edge between two roads uses the wider half-width", () => {
  const cols = 10;
  const view = { scale: 30, offX: 0, offY: 0 };
  const layout = buildRoadLayout([
    { size: "trail", path: [[1, 1], [2, 1], [3, 1]] },
    { size: "trade", path: [[1, 1], [2, 1], [3, 1]] },
  ], [], cols, worldOf, view, hw => hw + ROAD_TICK * view.scale);
  const st = layout.straights.find(x => x.col === 2 && x.row === 1);
  assert.ok(st);
  approx(st.hw, 0.30 * view.scale);
});
