// Hex road geometry: smooth circular-arc bends for hexes with two road edges,
// falling back to hub-and-spokes at endpoints, cities, and multi-road junctions.

export function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

// Collect unique connected neighbor cells for every hex touched by `paths`.
// Keyed by row * cols + col so lookup is allocation-free during rendering.
export function buildRoadGraph(paths, cols) {
  const graph = new Map();
  const link = (c1, r1, c2, r2) => {
    const idx = r1 * cols + c1;
    let node = graph.get(idx);
    if (!node) {
      node = { col: c1, row: r1, neighborIdx: new Set(), neighbors: [] };
      graph.set(idx, node);
    }
    const nIdx = r2 * cols + c2;
    if (!node.neighborIdx.has(nIdx)) {
      node.neighborIdx.add(nIdx);
      node.neighbors.push([c2, r2]);
    }
  };
  for (const path of paths) {
    if (!path || path.length < 2) continue;
    for (let i = 0; i < path.length - 1; i++) {
      const [c1, r1] = path[i], [c2, r2] = path[i + 1];
      if (c1 === c2 && r1 === r2) continue;
      link(c1, r1, c2, r2);
      link(c2, r2, c1, r1);
    }
  }
  return graph;
}

export function buildCityCellSet(cities, cols) {
  const set = new Set();
  if (!cities) return set;
  for (const city of cities) set.add(city.row * cols + city.col);
  return set;
}

// Geometry for a two-edge hex centered at (cx, cy) connecting to neighbor
// centers (ax, ay) and (bx, by). Enters at edge midpoint ma = (C+A)/2 and
// exits at mb = (C+B)/2. Returns:
//   - { kind: "straight", max, may, mbx, mby, nx, ny, len }
//   - { kind: "arc", ox, oy, radius, a1, a2, theta, sweep, ccw,
//       t1x, t1y, t2x, t2y, max, may, mbx, mby, n1x, n1y, n2x, n2y, dA, dB, t }
//   - null if degenerate or radius <= minRadius (caller should use hub-and-spokes).
export function roadBendGeometry(cx, cy, ax, ay, bx, by, minRadius = 0) {
  const max = (cx + ax) / 2, may = (cy + ay) / 2;
  const mbx = (cx + bx) / 2, mby = (cy + by) / 2;
  const v1x = cx - max, v1y = cy - may;
  const v2x = mbx - cx, v2y = mby - cy;
  const dA = Math.hypot(v1x, v1y);
  const dB = Math.hypot(v2x, v2y);
  if (dA < 1e-6 || dB < 1e-6) return null;

  const u1x = v1x / dA, u1y = v1y / dA;
  const u2x = v2x / dB, u2y = v2y / dB;
  const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));

  if (dot > 0.999) {
    const dx = mbx - max, dy = mby - may;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return null;
    return { kind: "straight", max, may, mbx, mby, nx: -dy / len, ny: dx / len, len };
  }
  if (dot < -0.999) return null;

  const theta = Math.acos(dot);
  const t = Math.min(dA, dB);
  const radius = t / Math.tan(theta / 2);
  if (radius <= minRadius) return null;

  const cross = u1x * u2y - u1y * u2x;
  const sign = cross >= 0 ? 1 : -1;
  const t1x = cx - u1x * t, t1y = cy - u1y * t;
  const t2x = cx + u2x * t, t2y = cy + u2y * t;
  const inx = -sign * u1y, iny = sign * u1x;
  const ox = t1x + inx * radius;
  const oy = t1y + iny * radius;
  const a1 = Math.atan2(t1y - oy, t1x - ox);
  const sweep = sign * theta;
  const a2 = a1 + sweep;

  return {
    kind: "arc",
    ox, oy, radius, a1, a2, theta, sweep, sign, ccw: sign < 0,
    t1x, t1y, t2x, t2y,
    max, may, mbx, mby,
    n1x: -u1y, n1y: u1x,
    n2x: -u2y, n2y: u2x,
    dA, dB, t,
  };
}

// Trace a single road's screen-space centerline onto `ctx`, curving interior
// two-edge non-city hexes identically to the rendered road band.
export function traceRoadPath(ctx, path, graph, cityCells, cols, worldOf, view) {
  if (!path || !path.length) return;
  const s = view.scale;
  const minRadius = 0.225 * s;
  const pts = path.map(cell => {
    const w = worldOf(cell[0], cell[1]);
    return [w.x * s + view.offX, w.y * s + view.offY];
  });
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const [c, r] = path[i];
    const idx = r * cols + c;
    const node = graph.get(idx);
    const smooth = !cityCells.has(idx) && node && node.neighbors.length === 2;
    if (smooth) {
      const geom = roadBendGeometry(
        pts[i][0], pts[i][1],
        pts[i - 1][0], pts[i - 1][1],
        pts[i + 1][0], pts[i + 1][1],
        minRadius,
      );
      if (geom && geom.kind === "arc") {
        ctx.lineTo(geom.t1x, geom.t1y);
        ctx.arc(geom.ox, geom.oy, geom.radius, geom.a1, geom.a2, geom.ccw);
        continue;
      }
    }
    ctx.lineTo(pts[i][0], pts[i][1]);
  }
  if (pts.length > 1) {
    const last = pts[pts.length - 1];
    ctx.lineTo(last[0], last[1]);
  }
}

function arcDist(px, py, geom) {
  const ang = Math.atan2(py - geom.oy, px - geom.ox);
  let delta = ((ang - geom.a1) * geom.sign) % (Math.PI * 2);
  if (delta < 0) delta += Math.PI * 2;
  if (delta <= geom.theta) {
    return Math.abs(Math.hypot(px - geom.ox, py - geom.oy) - geom.radius);
  }
  return Math.min(
    Math.hypot(px - geom.t1x, py - geom.t1y),
    Math.hypot(px - geom.t2x, py - geom.t2y),
  );
}

// Minimum screen-space distance from (sx, sy) to a road's rendered centerline.
export function distanceToRoadPath(sx, sy, path, graph, cityCells, cols, worldOf, view) {
  if (!path || !path.length) return Infinity;
  const s = view.scale;
  const minRadius = 0.225 * s;
  const pts = path.map(cell => {
    const w = worldOf(cell[0], cell[1]);
    return [w.x * s + view.offX, w.y * s + view.offY];
  });
  if (pts.length === 1) return Math.hypot(sx - pts[0][0], sy - pts[0][1]);

  let best = Infinity;
  // Start and end half-segments
  const m0x = (pts[0][0] + pts[1][0]) / 2, m0y = (pts[0][1] + pts[1][1]) / 2;
  best = Math.min(best, segDist(sx, sy, pts[0][0], pts[0][1], m0x, m0y));
  const last = pts.length - 1;
  const mlx = (pts[last - 1][0] + pts[last][0]) / 2, mly = (pts[last - 1][1] + pts[last][1]) / 2;
  best = Math.min(best, segDist(sx, sy, mlx, mly, pts[last][0], pts[last][1]));

  for (let i = 1; i < last; i++) {
    const [c, r] = path[i];
    const idx = r * cols + c;
    const node = graph.get(idx);
    const smooth = !cityCells.has(idx) && node && node.neighbors.length === 2;
    const geom = smooth ? roadBendGeometry(
      pts[i][0], pts[i][1],
      pts[i - 1][0], pts[i - 1][1],
      pts[i + 1][0], pts[i + 1][1],
      minRadius,
    ) : null;
    if (geom && geom.kind === "arc") {
      best = Math.min(best, arcDist(sx, sy, geom));
      if (geom.dA > geom.t + 1e-3) {
        best = Math.min(best, segDist(sx, sy, geom.max, geom.may, geom.t1x, geom.t1y));
      }
      if (geom.dB > geom.t + 1e-3) {
        best = Math.min(best, segDist(sx, sy, geom.t2x, geom.t2y, geom.mbx, geom.mby));
      }
    } else if (geom && geom.kind === "straight") {
      best = Math.min(best, segDist(sx, sy, geom.max, geom.may, geom.mbx, geom.mby));
    } else {
      const mAx = (pts[i - 1][0] + pts[i][0]) / 2, mAy = (pts[i - 1][1] + pts[i][1]) / 2;
      const mBx = (pts[i][0] + pts[i + 1][0]) / 2, mBy = (pts[i][1] + pts[i + 1][1]) / 2;
      best = Math.min(best,
        segDist(sx, sy, mAx, mAy, pts[i][0], pts[i][1]),
        segDist(sx, sy, pts[i][0], pts[i][1], mBx, mBy),
      );
    }
  }
  return best;
}
