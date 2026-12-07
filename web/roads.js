// Hex road geometry: midpoint-to-midpoint routing with smooth circular fillets
// at shared hex borders. Straight hex axes AND alternating zigzags (such as
// north-south roads on pointy-top hexes) align collinearly across edge
// midpoints with zero wiggle. When a non-city junction has 3+ road edges and
// exactly two share the widest road size, the curve follows that widest pair
// while narrower branches join its midpoint; other junctions, endpoints,
// cities, and size transitions meet at the hex centre.

// Band half-widths as a multiple of `view.scale`, narrowest to widest.
// `main` matches the original single-width road band.
export const ROAD_HALF_WIDTHS = {
  trail: 0.08,
  secondary: 0.13,
  main: 0.18,
  trade: 0.30,
};
export const DEFAULT_ROAD_HALF_WIDTH = ROAD_HALF_WIDTHS.main;
export const ROAD_TICK = 0.045;

export function roadHalfWidth(size) {
  return ROAD_HALF_WIDTHS[size] ?? DEFAULT_ROAD_HALF_WIDTH;
}

export function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

// Collect unique connected neighbor cells for every hex touched by `roads`
// (each entry is either a bare cell list or a `{ path, size }` road object).
// Keyed by row * cols + col so lookup is allocation-free during rendering.
// Each edge keeps the widest half-width factor of any road traversing it.
export function buildRoadGraph(roads, cols) {
  const graph = new Map();
  const link = (c1, r1, c2, r2, hw) => {
    const idx = r1 * cols + c1;
    let node = graph.get(idx);
    if (!node) {
      node = { col: c1, row: r1, neighborIdx: new Set(), neighbors: [], edgeHw: new Map() };
      graph.set(idx, node);
    }
    const nIdx = r2 * cols + c2;
    if (!node.neighborIdx.has(nIdx)) {
      node.neighborIdx.add(nIdx);
      node.neighbors.push([c2, r2]);
    }
    if (hw > (node.edgeHw.get(nIdx) || 0)) node.edgeHw.set(nIdx, hw);
  };
  for (const item of roads) {
    const path = Array.isArray(item) ? item : item && item.path;
    const hw = Array.isArray(item) ? DEFAULT_ROAD_HALF_WIDTH : roadHalfWidth(item && item.size);
    if (!path || path.length < 2) continue;
    for (let i = 0; i < path.length - 1; i++) {
      const [c1, r1] = path[i], [c2, r2] = path[i + 1];
      if (c1 === c2 && r1 === r2) continue;
      link(c1, r1, c2, r2, hw);
      link(c2, r2, c1, r1, hw);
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

export function edgeKey(aIdx, bIdx) {
  return aIdx < bIdx ? `${aIdx}:${bIdx}` : `${bIdx}:${aIdx}`;
}

// Circular fillet at corner M between incoming segment A -> M and outgoing
// segment M -> B, trimmed by at most half of the shorter segment so adjacent
// fillets never overlap. Returns null when collinear (straight) or degenerate.
export function cornerFillet(ax, ay, mx, my, bx, by, minRadius = 0) {
  const v1x = mx - ax, v1y = my - ay;
  const v2x = bx - mx, v2y = by - my;
  const len1 = Math.hypot(v1x, v1y);
  const len2 = Math.hypot(v2x, v2y);
  if (len1 < 1e-6 || len2 < 1e-6) return null;

  const u1x = v1x / len1, u1y = v1y / len1;
  const u2x = v2x / len2, u2y = v2y / len2;
  const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
  if (dot > 0.999 || dot < -0.999) return null;

  const theta = Math.acos(dot);
  const trim = Math.min(len1, len2) / 2;
  const radius = trim / Math.tan(theta / 2);
  if (radius <= minRadius) return null;

  const cross = u1x * u2y - u1y * u2x;
  const sign = cross >= 0 ? 1 : -1;
  const t1x = mx - u1x * trim, t1y = my - u1y * trim;
  const t2x = mx + u2x * trim, t2y = my + u2y * trim;
  const inx = -sign * u1y, iny = sign * u1x;
  const ox = t1x + inx * radius;
  const oy = t1y + iny * radius;
  const a1 = Math.atan2(t1y - oy, t1x - ox);
  const sweep = sign * theta;
  const a2 = a1 + sweep;

  return {
    ox, oy, radius, trim, theta, sweep, sign, ccw: sign < 0,
    a1, aMid: a1 + sweep / 2, a2,
    t1x, t1y, t2x, t2y,
  };
}

// Compute the complete screen-space road layout for a set of roads/paths:
//   - hubs: endpoints (1 edge), cities, size transitions, and equal-top-width junctions
//   - straights: trimmed straight chords through pass-through / dominant-junction hexes
//   - branches: narrower road spokes joining a dominant-junction chord at its midpoint K
//   - fillets: circular arcs bridging bent shared hex borders (split at aMid)
//   - edgeFillets: Map<edgeKey, filletRecord> for tracing and hit-testing
//   - through: Map<cellIdx, { n0, n1, hw, kx, ky, straight, branches }>
// `minRadius` may be a number or a function `(edgeHwPx) => number`.
export function buildRoadLayout(roads, cities, cols, worldOf, view, minRadius = 0) {
  const s = view.scale;
  const graph = buildRoadGraph(roads, cols);
  const cityCells = buildCityCellSet(cities, cols);

  const pos = new Map();
  const isHub = new Map();
  const through = new Map(); // cellIdx -> { n0, n1, hw, kx, ky, straight, branches }

  for (const [idx, node] of graph) {
    const w = worldOf(node.col, node.row);
    pos.set(idx, [w.x * s + view.offX, w.y * s + view.offY]);
  }

  const midpoint = (idxA, idxB) => {
    const [ax, ay] = pos.get(idxA), [bx, by] = pos.get(idxB);
    return [(ax + bx) / 2, (ay + by) / 2];
  };

  for (const [idx, node] of graph) {
    if (cityCells.has(idx) || node.neighbors.length < 2) {
      isHub.set(idx, true);
      continue;
    }
    let maxHw = 0;
    for (const [nc, nr] of node.neighbors) {
      const hw = node.edgeHw.get(nr * cols + nc);
      if (hw > maxHw) maxHw = hw;
    }
    const widest = [];
    for (const [nc, nr] of node.neighbors) {
      const nIdx = nr * cols + nc;
      if (node.edgeHw.get(nIdx) === maxHw) widest.push(nIdx);
    }
    // Follow the widest pair whenever exactly two exits share the maximum width
    // (covers both normal 2-edge pass-through hexes and mixed-size junctions).
    if (widest.length === 2) {
      const [n0, n1] = widest;
      const [m0x, m0y] = midpoint(idx, n0);
      const [m1x, m1y] = midpoint(idx, n1);
      isHub.set(idx, false);
      through.set(idx, {
        n0, n1,
        hw: maxHw * s,
        kx: (m0x + m1x) / 2,
        ky: (m0y + m1y) / 2,
        straight: null,
        branches: [],
      });
    } else {
      isHub.set(idx, true);
    }
  }

  // For a shared edge (uIdx, vIdx), return the far endpoint of uIdx's base
  // segment that enters edge midpoint M.
  const farEnd = (uIdx, vIdx) => {
    if (isHub.get(uIdx)) return pos.get(uIdx);
    const th = through.get(uIdx);
    if (vIdx === th.n0) return midpoint(uIdx, th.n1);
    if (vIdx === th.n1) return midpoint(uIdx, th.n0);
    return [th.kx, th.ky];
  };

  const isBranchEdge = (uIdx, vIdx) => {
    const th = through.get(uIdx);
    return Boolean(th && vIdx !== th.n0 && vIdx !== th.n1);
  };

  const fillets = [];
  const edgeFillets = new Map();
  for (const [uIdx, node] of graph) {
    for (const [nc, nr] of node.neighbors) {
      const vIdx = nr * cols + nc;
      if (uIdx >= vIdx) continue;
      const [ax, ay] = farEnd(uIdx, vIdx);
      const [mx, my] = midpoint(uIdx, vIdx);
      const [bx, by] = farEnd(vIdx, uIdx);
      const hw = node.edgeHw.get(vIdx) * s;
      const edgeMinR = typeof minRadius === "function" ? minRadius(hw) : minRadius;
      const f = cornerFillet(ax, ay, mx, my, bx, by, edgeMinR);
      if (f) {
        const vNode = graph.get(vIdx);
        const rec = {
          ...f,
          hw,
          uIdx, uCol: node.col, uRow: node.row, uIsBranch: isBranchEdge(uIdx, vIdx),
          vIdx, vCol: vNode.col, vRow: vNode.row, vIsBranch: isBranchEdge(vIdx, uIdx),
        };
        fillets.push(rec);
        edgeFillets.set(edgeKey(uIdx, vIdx), rec);
      }
    }
  }

  const trimAt = (aIdx, bIdx) => {
    const f = edgeFillets.get(edgeKey(aIdx, bIdx));
    return f ? f.trim : 0;
  };

  const hubs = [];
  const straights = [];
  const branches = [];

  for (const [idx, node] of graph) {
    const [cx, cy] = pos.get(idx);
    if (!isHub.get(idx)) {
      const th = through.get(idx);
      const [m0x, m0y] = midpoint(idx, th.n0);
      const [m1x, m1y] = midpoint(idx, th.n1);
      const dx = m1x - m0x, dy = m1y - m0y;
      const fullLen = Math.hypot(dx, dy);
      if (fullLen >= 1e-6) {
        const ux = dx / fullLen, uy = dy / fullLen;
        const t0 = trimAt(idx, th.n0);
        const t1 = trimAt(idx, th.n1);
        const len = fullLen - t0 - t1;
        if (len > 1e-3) {
          const st = {
            idx, col: node.col, row: node.row,
            hw: th.hw,
            ax: m0x + ux * t0, ay: m0y + uy * t0,
            bx: m1x - ux * t1, by: m1y - uy * t1,
            nx: -uy, ny: ux, len,
          };
          th.straight = st;
          straights.push(st);
        }
      }

      // Narrower branches entering this hex join the dominant chord at K.
      for (const [nc, nr] of node.neighbors) {
        const nIdx = nr * cols + nc;
        if (nIdx === th.n0 || nIdx === th.n1) continue;
        const [mx, my] = midpoint(idx, nIdx);
        const bdx = mx - th.kx, bdy = my - th.ky;
        const bFullLen = Math.hypot(bdx, bdy);
        if (bFullLen < 1e-6) continue;
        const bux = bdx / bFullLen, buy = bdy / bFullLen;
        const fillet = edgeFillets.get(edgeKey(idx, nIdx)) || null;
        const trim = fillet ? fillet.trim : 0;
        const len = Math.max(0, bFullLen - trim);
        const br = {
          idx, col: node.col, row: node.row, nIdx,
          kx: th.kx, ky: th.ky,
          mx, my,
          ex: th.kx + bux * len, ey: th.ky + buy * len,
          nx: -buy, ny: bux,
          hw: node.edgeHw.get(nIdx) * s,
          len, fullLen: bFullLen, fillet,
        };
        th.branches.push(br);
        branches.push(br);
      }
      continue;
    }

    const spokes = [];
    let hubHw = 0;
    for (const [nc, nr] of node.neighbors) {
      const nIdx = nr * cols + nc;
      const [mx, my] = midpoint(idx, nIdx);
      const dx = mx - cx, dy = my - cy;
      const fullLen = Math.hypot(dx, dy);
      if (fullLen < 1e-6) continue;
      const ux = dx / fullLen, uy = dy / fullLen;
      const trim = trimAt(idx, nIdx);
      const len = Math.max(0, fullLen - trim);
      const hw = node.edgeHw.get(nIdx) * s;
      if (hw > hubHw) hubHw = hw;
      spokes.push({
        mx, my, hw,
        ex: cx + ux * len, ey: cy + uy * len,
        nx: -uy, ny: ux, len, fullLen,
      });
    }
    hubs.push({ idx, col: node.col, row: node.row, cx, cy, hw: hubHw, spokes });
  }

  return { graph, isHub, through, pos, hubs, straights, branches, fillets, edgeFillets };
}

// Endpoint screen anchor for tracing/hit-testing a single road path: hub cells
// anchor at their hex centre; pass-through and dominant-junction cells anchor
// at the midpoint K of their dominant chord.
function pathEndPoint(idx, layout) {
  if (layout.isHub.get(idx)) return layout.pos.get(idx);
  const th = layout.through.get(idx);
  return th ? [th.kx, th.ky] : layout.pos.get(idx);
}

// Mid-cell anchor when a path enters `bIdx` from `aIdx` and continues to `cIdx`:
// hubs route through their hex centre; dominant-junction hexes route through K
// whenever either step uses a narrower branch rather than the dominant pair.
function interiorAnchor(aIdx, bIdx, cIdx, layout) {
  if (layout.isHub.get(bIdx)) return layout.pos.get(bIdx);
  const th = layout.through.get(bIdx);
  if (th && th.branches.length > 0) {
    const alongDominant = (aIdx === th.n0 && cIdx === th.n1) || (aIdx === th.n1 && cIdx === th.n0);
    if (!alongDominant) return [th.kx, th.ky];
  }
  return null;
}

// Trace a single road's screen-space centerline onto `ctx`, matching the exact
// straight/curved geometry of `buildRoadLayout`.
export function traceRoadPath(ctx, path, layout, cols) {
  if (!path || !path.length) return;
  const idxOf = cell => cell[1] * cols + cell[0];
  const p0 = pathEndPoint(idxOf(path[0]), layout);
  if (!p0) return;

  ctx.beginPath();
  ctx.moveTo(p0[0], p0[1]);
  for (let i = 0; i < path.length - 1; i++) {
    const aIdx = idxOf(path[i]), bIdx = idxOf(path[i + 1]);
    if (aIdx === bIdx) continue;
    const f = layout.edgeFillets.get(edgeKey(aIdx, bIdx));
    if (f) {
      const forward = f.uIdx === aIdx;
      const sx = forward ? f.t1x : f.t2x, sy = forward ? f.t1y : f.t2y;
      const sa = forward ? f.a1 : f.a2, ea = forward ? f.a2 : f.a1;
      const ccw = forward ? f.ccw : !f.ccw;
      ctx.lineTo(sx, sy);
      ctx.arc(f.ox, f.oy, f.radius, sa, ea, ccw);
    } else {
      const pa = layout.pos.get(aIdx), pb = layout.pos.get(bIdx);
      ctx.lineTo((pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2);
    }
    if (i === path.length - 2) {
      const end = pathEndPoint(bIdx, layout);
      ctx.lineTo(end[0], end[1]);
    } else {
      const anchor = interiorAnchor(aIdx, bIdx, idxOf(path[i + 2]), layout);
      if (anchor) ctx.lineTo(anchor[0], anchor[1]);
    }
  }
}

export function arcDist(px, py, f) {
  const ang = Math.atan2(py - f.oy, px - f.ox);
  let delta = ((ang - f.a1) * f.sign) % (Math.PI * 2);
  if (delta < 0) delta += Math.PI * 2;
  if (delta <= f.theta) {
    return Math.abs(Math.hypot(px - f.ox, py - f.oy) - f.radius);
  }
  return Math.min(
    Math.hypot(px - f.t1x, py - f.t1y),
    Math.hypot(px - f.t2x, py - f.t2y),
  );
}

// Minimum screen-space distance from (sx, sy) to a road's rendered centerline.
export function distanceToRoadPath(sx, sy, path, layout, cols) {
  if (!path || !path.length) return Infinity;
  const idxOf = cell => cell[1] * cols + cell[0];
  const p0 = pathEndPoint(idxOf(path[0]), layout);
  if (!p0) return Infinity;
  if (path.length === 1) return Math.hypot(sx - p0[0], sy - p0[1]);

  let best = Infinity;
  let curX = p0[0], curY = p0[1];
  for (let i = 0; i < path.length - 1; i++) {
    const aIdx = idxOf(path[i]), bIdx = idxOf(path[i + 1]);
    if (aIdx === bIdx) continue;
    const f = layout.edgeFillets.get(edgeKey(aIdx, bIdx));
    if (f) {
      const forward = f.uIdx === aIdx;
      const sx0 = forward ? f.t1x : f.t2x, sy0 = forward ? f.t1y : f.t2y;
      const ex0 = forward ? f.t2x : f.t1x, ey0 = forward ? f.t2y : f.t1y;
      best = Math.min(best, segDist(sx, sy, curX, curY, sx0, sy0), arcDist(sx, sy, f));
      curX = ex0; curY = ey0;
    } else {
      const pa = layout.pos.get(aIdx), pb = layout.pos.get(bIdx);
      const mx = (pa[0] + pb[0]) / 2, my = (pa[1] + pb[1]) / 2;
      best = Math.min(best, segDist(sx, sy, curX, curY, mx, my));
      curX = mx; curY = my;
    }
    if (i === path.length - 2) {
      const end = pathEndPoint(bIdx, layout);
      best = Math.min(best, segDist(sx, sy, curX, curY, end[0], end[1]));
      curX = end[0]; curY = end[1];
    } else {
      const anchor = interiorAnchor(aIdx, bIdx, idxOf(path[i + 2]), layout);
      if (anchor) {
        best = Math.min(best, segDist(sx, sy, curX, curY, anchor[0], anchor[1]));
        curX = anchor[0]; curY = anchor[1];
      }
    }
  }
  return best;
}
