import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCityCellSet, buildRoadGraph, distanceToRoadPath, roadBendGeometry,
  traceRoadPath,
} from "../web/roads.js";

const SQ3 = Math.sqrt(3);
const worldOf = (col, row) => ({ x: SQ3 * (col + 0.5 * (row & 1)), y: 1.5 * row });
const approx = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

test("60° hex bend produces a radius 1.5s circular arc tangent to both shared borders", () => {
  const s = 40;
  // odd-r hexes (row 1 is shifted right +0.5): SW (2,2) -> C (2,1) -> E (3,1) is a 60° right turn
  const A = worldOf(2, 2), C = worldOf(2, 1), B = worldOf(3, 1);
  const geom = roadBendGeometry(C.x * s, C.y * s, A.x * s, A.y * s, B.x * s, B.y * s, 0.225 * s);
  assert.equal(geom.kind, "arc");
  approx(geom.radius, 1.5 * s);
  approx(geom.theta, Math.PI / 3);
  approx(geom.t1x, geom.max);
  approx(geom.t1y, geom.may);
  approx(geom.t2x, geom.mbx);
  approx(geom.t2y, geom.mby);
  // Arc endpoints at a1 and a2 match the two hex edge midpoints exactly.
  approx(geom.ox + Math.cos(geom.a1) * geom.radius, geom.max);
  approx(geom.oy + Math.sin(geom.a1) * geom.radius, geom.may);
  approx(geom.ox + Math.cos(geom.a2) * geom.radius, geom.mbx);
  approx(geom.oy + Math.sin(geom.a2) * geom.radius, geom.mby);
});

test("120° sharp hex bend produces a radius 0.5s circular arc around the shared corner", () => {
  const s = 40;
  // SW (2,2) -> C (2,1) -> SE (3,2): adjacent edges of C, 120° deflection
  const A = worldOf(2, 2), C = worldOf(2, 1), B = worldOf(3, 2);
  const geom = roadBendGeometry(C.x * s, C.y * s, A.x * s, A.y * s, B.x * s, B.y * s, 0.225 * s);
  assert.equal(geom.kind, "arc");
  approx(geom.radius, 0.5 * s);
  approx(geom.theta, (2 * Math.PI) / 3);
  approx(geom.ox + Math.cos(geom.a2) * geom.radius, geom.mbx);
  approx(geom.oy + Math.sin(geom.a2) * geom.radius, geom.mby);
});

test("straight hex step returns kind straight between opposite edge midpoints", () => {
  const s = 20;
  const A = worldOf(1, 1), C = worldOf(2, 1), B = worldOf(3, 1);
  const geom = roadBendGeometry(C.x * s, C.y * s, A.x * s, A.y * s, B.x * s, B.y * s);
  assert.equal(geom.kind, "straight");
  approx(geom.len, SQ3 * s);
});

test("junctions with 3+ road edges and city hexes fall back to hex centres in trace and hit-test", () => {
  const cols = 10;
  const view = { scale: 50, offX: 0, offY: 0 };
  // Road 1 bends 60° at (2,1): SW (2,2) -> C (2,1) -> E (3,1)
  const r1 = [[2, 2], [2, 1], [3, 1]];
  // Road 2 branches off (2,1) toward NW (2,0), giving (2,1) 3 road edges
  const r2 = [[2, 1], [2, 0]];

  const recordOps = (paths, cities = []) => {
    const ops = [];
    const ctx = {
      beginPath() { ops.push("begin"); },
      moveTo(x, y) { ops.push(["moveTo", x, y]); },
      lineTo(x, y) { ops.push(["lineTo", x, y]); },
      arc(x, y, r) { ops.push(["arc", x, y, r]); },
    };
    const graph = buildRoadGraph(paths, cols);
    const cityCells = buildCityCellSet(cities, cols);
    traceRoadPath(ctx, r1, graph, cityCells, cols, worldOf, view);
    return { ops, graph, cityCells };
  };

  // Single road with 2 edges on (2,1): curves with an arc.
  const solo = recordOps([r1]);
  assert.ok(solo.ops.some(op => Array.isArray(op) && op[0] === "arc"));

  // Midpoint of the 60° arc is 0px from the curved road, while the hex centre is (SQ3 - 1.5) * s away.
  const C = worldOf(2, 1);
  const cx = C.x * view.scale, cy = C.y * view.scale;
  const dCenterSolo = distanceToRoadPath(cx, cy, r1, solo.graph, solo.cityCells, cols, worldOf, view);
  approx(dCenterSolo, (SQ3 - 1.5) * view.scale, 1e-4);

  // Two roads meeting at (2,1) (3 edges): no arc, passes through the hex centre.
  const joined = recordOps([r1, r2]);
  assert.equal(joined.graph.get(1 * cols + 2).neighbors.length, 3);
  assert.ok(!joined.ops.some(op => Array.isArray(op) && op[0] === "arc"));
  const dCenterJoined = distanceToRoadPath(cx, cy, r1, joined.graph, joined.cityCells, cols, worldOf, view);
  approx(dCenterJoined, 0, 1e-6);

  // City on (2,1) with 2 edges: also passes through the hex centre.
  const withCity = recordOps([r1], [{ col: 2, row: 1 }]);
  assert.ok(!withCity.ops.some(op => Array.isArray(op) && op[0] === "arc"));
  const dCenterCity = distanceToRoadPath(cx, cy, r1, withCity.graph, withCity.cityCells, cols, worldOf, view);
  approx(dCenterCity, 0, 1e-6);
});

test("buildRoadGraph deduplicates shared road stretches across multiple roads", () => {
  const cols = 10;
  const graph = buildRoadGraph([
    [[1, 1], [2, 1], [3, 1]],
    [[1, 1], [2, 1], [3, 1]],
  ], cols);
  assert.equal(graph.get(1 * cols + 2).neighbors.length, 2);
});
