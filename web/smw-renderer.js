// Super Mario World (SNES) overworld rendering style:
// Vibrant 16-bit palette, raised 3D island cliff coastlines with sea foam,
// Forest of Illusion eyed trees, Yoshi's Island tall pill-hills, Chocolate
// Island faceted stone crags, outlined cream paths (and wooden bridges over
// water), and 4-tier settlement icons (yellow dot -> red dot -> fort -> castle).

const SQ3 = Math.sqrt(3);

export const SMW_PALETTE = {
  ocean_deep:  { base: "#2058c4", hi: "#58a4ff", lo: "#143c94", outline: "#0c2058", water: true },
  ocean:       { base: "#3480e4", hi: "#84ccff", lo: "#2060b8", outline: "#103070", water: true },
  sea_shallow: { base: "#4ea8f0", hi: "#b4ecff", lo: "#3084d0", outline: "#185088", water: true },
  coast:       { base: "#6cc8f4", hi: "#e0f8ff", lo: "#44a0d4", outline: "#206898", water: true },
  plains:      { base: "#64cc38", hi: "#9cf458", lo: "#3c9820", outline: "#182810", water: false },
  forest:      { base: "#5cc230", hi: "#90ea4c", lo: "#348c1c", outline: "#142410", water: false },
  jungle:      { base: "#44a828", hi: "#78e044", lo: "#207018", outline: "#102010", water: false },
  taiga:       { base: "#409c70", hi: "#7ce0a8", lo: "#206848", outline: "#102c20", water: false },
  swamp:       { base: "#4c7864", hi: "#84c09c", lo: "#2c4c40", outline: "#182820", water: false },
  savanna:     { base: "#d8bc40", hi: "#f8e478", lo: "#a88820", outline: "#483008", water: false },
  desert:      { base: "#f0c858", hi: "#fff09c", lo: "#c89030", outline: "#503010", water: false },
  hills:       { base: "#68cc38", hi: "#a0f058", lo: "#409820", outline: "#182810", water: false },
  mountains:   { base: "#d8c8a0", hi: "#ece0c0", lo: "#b09e78", outline: "#302820", water: false },
  tundra:      { base: "#d8eef8", hi: "#ffffff", lo: "#98c4e0", outline: "#284868", water: false },
};

function parseRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r, g, b) {
  const clamp = v => Math.max(0, Math.min(255, v | 0));
  return "#" + ((1 << 24) | (clamp(r) << 16) | (clamp(g) << 8) | clamp(b))
    .toString(16).slice(1);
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

export function smwTerrainColors(def, glyphKindOf) {
  if (!def) {
    return { base: "#d86080", hi: "#ff98b0", lo: "#983050", outline: "#381020", water: false, shades: null };
  }
  if (!def._smw) {
    const preset = SMW_PALETTE[def.id];
    const base = preset ? preset.base : def.color;
    const hi = preset ? preset.hi : shadeHex(base, 0.35);
    const lo = preset ? preset.lo : shadeHex(base, -0.32);
    const outline = preset ? preset.outline : shadeHex(base, -0.68);
    const water = preset ? preset.water : (glyphKindOf ? glyphKindOf(def) === "waves" : false);
    // Keep SMW ground fills bright and punchy with subtle 2-tone SNES depth.
    const shades = [-0.045, -0.02, 0, 0.025, 0.05].map(a => shadeHex(base, a));
    def._smw = { base, hi, lo, outline, water, shades };
  }
  return def._smw;
}

// Neighbor offsets for odd-r pointy-top hexes, matching edges k -> (k+1)%6.
// Edge 5->0: E, 0->1: SE, 1->2: SW, 2->3: W, 3->4: NW, 4->5: NE.
function hexNeighbors(col, row) {
  const odd = row & 1;
  return [
    [col + 1, row, 5, 0, false],             // E
    [col + (odd ? 1 : 0), row + 1, 0, 1, true],  // SE (south-facing!)
    [col + (odd ? 0 : -1), row + 1, 1, 2, true], // SW (south-facing!)
    [col - 1, row, 2, 3, false],             // W
    [col + (odd ? 0 : -1), row - 1, 3, 4, false], // NW
    [col + (odd ? 1 : 0), row - 1, 4, 5, false],  // NE
  ];
}

export function drawMarioWorldTerrainRange(ctx, s, offX, offY, r0, r1, c0, c1, env) {
  const {
    map, defOf, focusTerrain, CORNER_X, CORNER_Y,
    GLYPH_COUNTS, addHexPath, mottleLevel, hexRng, glyphKindOf,
  } = env;
  const cols = map.meta.cols, rows = map.meta.rows, terrain = map.terrain;

  const isWaterId = id => smwTerrainColors(defOf[id], glyphKindOf).water;

  // Separate water and land batches so 3D cliffs & foam layer cleanly between them.
  const waterPaths = new Map();
  const landPaths = new Map();
  const addTile = (store, id, lvl, cx, cy) => {
    const key = id + "|" + lvl;
    let p = store.get(key);
    if (!p) { p = new Path2D(); store.set(key, p); }
    addHexPath(p, cx, cy, s);
  };

  for (let r = r0; r <= r1; r++) {
    const half = 0.5 * (r & 1);
    const cy = 1.5 * r * s + offY;
    for (let c = c0; c <= c1; c++) {
      const id = terrain[r * cols + c];
      const cx = SQ3 * (c + half) * s + offX;
      const lvl = mottleLevel(c, r);
      addTile(isWaterId(id) ? waterPaths : landPaths, id, lvl, cx, cy);
    }
  }

  // 1. Water tiles first.
  for (const [key, p] of waterPaths) {
    const bar = key.lastIndexOf("|");
    const id = key.slice(0, bar);
    const lvl = Number(key.slice(bar + 1));
    ctx.globalAlpha = focusTerrain && id !== focusTerrain ? 0.15 : 1;
    ctx.fillStyle = smwTerrainColors(defOf[id], glyphKindOf).shades[lvl];
    ctx.fill(p);
  }
  ctx.globalAlpha = 1;

  // 2. Collect coastline foam, 3D south-facing island cliffs, and terrain seams.
  const cliffH = 0.25 * s;
  const foamOuter = new Path2D();
  const foamInner = new Path2D();
  const cliffLight = new Path2D();
  const cliffShadow = new Path2D();
  const cliffStriations = new Path2D();
  const cliffOutline = new Path2D();
  const coastRim = new Path2D();
  const landSeams = new Map();
  const waterSeams = new Path2D();

  if (!focusTerrain) {
    for (let r = r0; r <= r1; r++) {
      const odd = r & 1;
      const cy = 1.5 * r * s + offY;
      for (let c = c0; c <= c1; c++) {
        const id = terrain[r * cols + c];
        const cx = SQ3 * (c + 0.5 * odd) * s + offX;
        const land = !isWaterId(id);

        if (land) {
          for (const [nc, nr, k1, k2, south] of hexNeighbors(c, r)) {
            if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
            const nid = terrain[nr * cols + nc];
            if (nid === id) continue;
            const x1 = cx + CORNER_X[k1] * s, y1 = cy + CORNER_Y[k1] * s;
            const x2 = cx + CORNER_X[k2] * s, y2 = cy + CORNER_Y[k2] * s;

            if (isWaterId(nid)) {
              // Coastline! Top rim gets crisp dark ink; water side gets bubbly foam.
              coastRim.moveTo(x1, y1);
              coastRim.lineTo(x2, y2);

              if (south) {
                // Raised 3D tan cliff face dropping south into the ocean.
                // SW edge (k1=1,k2=2) catches top-left sun; SE edge (k1=0,k2=1) is shaded.
                const target = k1 === 1 ? cliffLight : cliffShadow;
                target.moveTo(x1, y1);
                target.lineTo(x2, y2);
                target.lineTo(x2, y2 + cliffH);
                target.lineTo(x1, y1 + cliffH);
                target.closePath();

                cliffOutline.moveTo(x1, y1 + cliffH);
                cliffOutline.lineTo(x2, y2 + cliffH);
                cliffOutline.moveTo(x1, y1);
                cliffOutline.lineTo(x1, y1 + cliffH);
                cliffOutline.moveTo(x2, y2);
                cliffOutline.lineTo(x2, y2 + cliffH);

                if (s >= 14) {
                  for (const t of [0.33, 0.67]) {
                    const sx = x1 + (x2 - x1) * t;
                    const sy = y1 + (y2 - y1) * t;
                    cliffStriations.moveTo(sx, sy + cliffH * 0.18);
                    cliffStriations.lineTo(sx, sy + cliffH * 0.84);
                  }
                }

                // Sea foam laps at the base of the cliff.
                foamOuter.moveTo(x1, y1 + cliffH + 0.05 * s);
                foamOuter.lineTo(x2, y2 + cliffH + 0.05 * s);
                foamInner.moveTo(x1, y1 + cliffH + 0.03 * s);
                foamInner.lineTo(x2, y2 + cliffH + 0.03 * s);
              } else {
                // Outward normal from hex centre into water for foam offset.
                const mx = (x1 + x2) * 0.5 - cx, my = (y1 + y2) * 0.5 - cy;
                const ml = Math.hypot(mx, my) || 1;
                const ox = mx / ml, oy = my / ml;
                foamOuter.moveTo(x1 + ox * 0.07 * s, y1 + oy * 0.07 * s);
                foamOuter.lineTo(x2 + ox * 0.07 * s, y2 + oy * 0.07 * s);
                foamInner.moveTo(x1 + ox * 0.04 * s, y1 + oy * 0.04 * s);
                foamInner.lineTo(x2 + ox * 0.04 * s, y2 + oy * 0.04 * s);
              }
            } else if (k1 === 5 || k1 === 0 || k1 === 1) {
              // Land-to-land border (E, SE, SW checked once per pair).
              const key = id < nid ? id + "|" + nid : nid + "|" + id;
              let p = landSeams.get(key);
              if (!p) { p = new Path2D(); landSeams.set(key, p); }
              p.moveTo(x1, y1);
              p.lineTo(x2, y2);
            }
          }
        } else {
          // Subtle step edge between different water depths (E, SE, SW).
          const seC = odd ? 1 : 0, swC = odd ? 0 : -1;
          const checks = [];
          if (c + 1 < cols) checks.push([c + 1, r, 5, 0]);
          if (r + 1 < rows) {
            if (c + seC >= 0 && c + seC < cols) checks.push([c + seC, r + 1, 0, 1]);
            if (c + swC >= 0 && c + swC < cols) checks.push([c + swC, r + 1, 1, 2]);
          }
          for (const [nc, nr, k1, k2] of checks) {
            const nid = terrain[nr * cols + nc];
            if (nid !== id && isWaterId(nid)) {
              waterSeams.moveTo(cx + CORNER_X[k1] * s, cy + CORNER_Y[k1] * s);
              waterSeams.lineTo(cx + CORNER_X[k2] * s, cy + CORNER_Y[k2] * s);
            }
          }
        }
      }
    }

    // Subtle water-depth contour line
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(184, 232, 255, 0.35)";
    ctx.lineWidth = Math.max(0.8, Math.min(2, s * 0.09));
    ctx.stroke(waterSeams);

    // Sea foam behind cliffs & land
    ctx.strokeStyle = "#a8e8ff";
    ctx.lineWidth = Math.max(2.0, s * 0.20);
    ctx.stroke(foamOuter);
    ctx.strokeStyle = "#f8fcff";
    ctx.lineWidth = Math.max(1.0, s * 0.095);
    ctx.stroke(foamInner);

    // 3D south-facing earth cliffs
    ctx.fillStyle = "#d89448";
    ctx.fill(cliffLight);
    ctx.fillStyle = "#aa682c";
    ctx.fill(cliffShadow);
    if (s >= 14) {
      ctx.strokeStyle = "rgba(72, 36, 12, 0.45)";
      ctx.lineWidth = Math.max(0.8, s * 0.045);
      ctx.stroke(cliffStriations);
    }
    ctx.strokeStyle = "#1c1c28";
    ctx.lineWidth = Math.max(1.1, Math.min(2.6, s * 0.12));
    ctx.stroke(cliffOutline);
    ctx.restore();
  }

  // 3. Land tiles on top of cliffs so the island surface sits cleanly raised.
  for (const [key, p] of landPaths) {
    const bar = key.lastIndexOf("|");
    const id = key.slice(0, bar);
    const lvl = Number(key.slice(bar + 1));
    ctx.globalAlpha = focusTerrain && id !== focusTerrain ? 0.15 : 1;
    ctx.fillStyle = smwTerrainColors(defOf[id], glyphKindOf).shades[lvl];
    ctx.fill(p);
  }
  ctx.globalAlpha = 1;

  // 4. Land-to-land borders + bold dark 16-bit coastline rim.
  if (!focusTerrain) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(1.0, Math.min(2.2, s * 0.11));
    for (const [key, p] of landSeams) {
      const bar = key.indexOf("|");
      const aId = key.slice(0, bar), bId = key.slice(bar + 1);
      const isPeak = aId === "mountains" || bId === "mountains";
      ctx.strokeStyle = isPeak ? "#301808" : "rgba(24, 36, 16, 0.48)";
      ctx.stroke(p);
    }
    ctx.strokeStyle = "#1c1c28";
    ctx.lineWidth = Math.max(1.2, Math.min(2.8, s * 0.135));
    ctx.stroke(coastRim);
    ctx.restore();
  }

  // 5. 16-bit SNES overworld sprite glyphs!
  drawSmwGlyphLayer(ctx, s, offX, offY, r0, r1, c0, c1, env);
}

function drawSmwGlyphLayer(c, s, offX, offY, r0, r1, c0, c1, env) {
  const { map, defOf, focusTerrain, GLYPH_COUNTS, hexRng, glyphKindOf } = env;
  const cols = map.meta.cols, terrain = map.terrain;
  c.save();
  c.lineCap = "round";
  c.lineJoin = "round";
  // Collect and Y-sort sprites per row band so tall hills, trees, and peaks
  // overlap naturally top-to-bottom across neighboring hexes.
  for (let r = r0; r <= r1; r++) {
    const half = 0.5 * (r & 1);
    const cy = 1.5 * r * s + offY;
    const rowItems = [];
    for (let col = c0; col <= c1; col++) {
      const id = terrain[r * cols + col];
      const def = defOf[id];
      const kind = def ? glyphKindOf(def) : null;
      if (!def || !GLYPH_COUNTS[kind]) continue;
      if (focusTerrain && id !== focusTerrain) continue;
      const pal = smwTerrainColors(def, glyphKindOf);
      const baseCount = GLYPH_COUNTS[kind];
      const n = kind === "ridges" ? 3
        : kind === "bumps" ? 2
        : kind === "trees" ? 3
        : kind === "jungle" ? 4
        : baseCount;
      const rng = hexRng(col, r);
      const cx = SQ3 * (col + half) * s + offX;
      const spread = kind === "trees" || kind === "jungle" ? 0.44
        : kind === "ridges" ? 0.48
        : kind === "bumps" ? 0.42
        : 0.46;
      for (let i = 0; i < n; i++) {
        const ang = rng() * Math.PI * 2;
        const rad = spread * s * Math.sqrt(rng());
        rowItems.push({
          kind, pal,
          x: cx + Math.cos(ang) * rad,
          y: cy + Math.sin(ang) * rad,
          sz: s * (0.44 + 0.18 * rng()),
          seed: rng(),
        });
      }
    }
    rowItems.sort((a, b) => a.y - b.y);
    for (const it of rowItems) {
      drawSmwGlyph(c, it.kind, it.x, it.y, it.sz, it.pal, it.seed);
    }
  }
  c.restore();
}

function drawSmwGlyph(c, kind, x, y, sz, pal, seed) {
  const ol = Math.max(0.9, Math.min(2.2, sz * 0.105));
  c.lineWidth = ol;

  switch (kind) {
    case "trees":
    case "jungle": {
      // Forest of Illusion plump round mushroom-ball tree with chunky stump & SMW eyes!
      const rx = sz * (kind === "jungle" ? 0.56 : 0.58);
      const ry = rx * 0.88;
      const trunkW = Math.max(1.8, rx * 0.42);
      const trunkH = ry * 0.48;

      // Chunky brown trunk stump at bottom center
      if (sz > 5) {
        c.fillStyle = "#985c24";
        c.strokeStyle = "#181818";
        c.fillRect(x - trunkW * 0.5, y + ry * 0.52, trunkW, trunkH);
        c.strokeRect(x - trunkW * 0.5, y + ry * 0.52, trunkW, trunkH);
      }

      // Main round green dome with crisp black outline
      const darkFill = kind === "jungle" ? "#186418" : "#247c20";
      const midFill = kind === "jungle" ? "#2e9624" : "#40aa2c";
      const hiFill = kind === "jungle" ? "#68d43c" : "#7ce448";

      c.fillStyle = midFill;
      c.strokeStyle = "#181818";
      c.beginPath();
      c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      c.fill();

      // Cel-shaded shadow crescent along bottom & bright highlight rim along top
      if (sz > 5.5) {
        c.save();
        c.clip();
        c.fillStyle = darkFill;
        c.beginPath();
        c.ellipse(x + rx * 0.08, y + ry * 0.62, rx * 1.02, ry * 0.65, 0, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = hiFill;
        c.beginPath();
        c.ellipse(x - rx * 0.12, y - ry * 0.58, rx * 0.72, ry * 0.36, -0.1, 0, Math.PI * 2);
        c.fill();
        c.restore();
      }

      c.beginPath();
      c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      c.stroke();

      // Signature Forest of Illusion pair of vertical black eyes
      if (sz > 8) {
        const ew = Math.max(1.1, rx * 0.14);
        const eh = Math.max(2.0, ry * 0.34);
        const ex = rx * 0.24;
        const ey = y - ry * 0.12;
        c.fillStyle = "#181818";
        c.fillRect(x - ex - ew * 0.5, ey, ew, eh);
        c.fillRect(x + ex - ew * 0.5, ey, ew, eh);
      }
      break;
    }

    case "conifers": {
      // Chunky 2-tiered SNES pine tree with crisp dark outline
      const h = sz * 0.86, w = sz * 0.50;
      if (sz > 6) {
        c.fillStyle = "#844c20";
        c.strokeStyle = "#181408";
        c.fillRect(x - w * 0.18, y + h * 0.28, w * 0.36, h * 0.28);
        c.strokeRect(x - w * 0.18, y + h * 0.28, w * 0.36, h * 0.28);
      }
      c.strokeStyle = "#102418";
      c.fillStyle = "#1c6848";
      c.beginPath();
      c.moveTo(x, y - h * 0.35);
      c.lineTo(x - w, y + h * 0.35);
      c.lineTo(x + w, y + h * 0.35);
      c.closePath();
      c.fill();
      c.stroke();
      c.fillStyle = "#349c6c";
      c.beginPath();
      c.moveTo(x, y - h * 0.85);
      c.lineTo(x - w * 0.78, y - h * 0.05);
      c.lineTo(x + w * 0.78, y - h * 0.05);
      c.closePath();
      c.fill();
      c.stroke();
      if (sz > 7) {
        c.fillStyle = "#78e0a4";
        c.beginPath();
        c.moveTo(x - w * 0.05, y - h * 0.72);
        c.lineTo(x - w * 0.56, y - h * 0.12);
        c.lineTo(x - w * 0.12, y - h * 0.12);
        c.closePath();
        c.fill();
      }
      break;
    }

    case "bumps": {
      // Iconic Yoshi's Island / Donut Plains tall rounded green pill-hills with vertical eyes!
      const tall = seed > 0.45;
      const w = sz * (tall ? 0.34 : 0.42);
      const h = sz * (tall ? 1.28 : 0.78);
      const baseY = y + sz * 0.36;
      const archY = baseY - (h - w);

      c.beginPath();
      c.moveTo(x - w, baseY);
      c.lineTo(x - w, archY);
      c.arc(x, archY, w, Math.PI, 0);
      c.lineTo(x + w, baseY);
      c.closePath();
      c.fillStyle = "#48b428";
      c.fill();

      if (sz > 5.5) {
        c.save();
        c.clip();
        // Bright sunlit left highlight band
        c.fillStyle = "#88ec48";
        c.fillRect(x - w, archY - w, w * 0.62, h + w);
        // Darker green right shadow edge
        c.fillStyle = "#287c18";
        c.fillRect(x + w * 0.46, archY - w, w * 0.6, h + w);
        c.restore();
      }
      c.strokeStyle = "#181818";
      c.stroke();

      // Classic SMW hill vertical black eyes near the dome!
      if (sz > 7.5) {
        const ew = Math.max(1.1, w * 0.17);
        const eh = Math.max(2.2, w * 0.46);
        const ex = w * 0.28;
        const ey = archY - w * 0.26;
        c.fillStyle = "#181818";
        c.fillRect(x - ex - ew * 0.5, ey, ew, eh);
        c.fillRect(x + ex - ew * 0.5, ey, ew, eh);
      }
      break;
    }

    case "ridges": {
      // Chocolate Island chunky 3-facet grey-brown pyramidal rock crags!
      const w = sz * (0.54 + seed * 0.16);
      const h = sz * (0.66 + seed * 0.22);
      const by = y + h * 0.38;
      const topX = x - w * 0.04, topY = by - h;
      const leftX = x - w, rightX = x + w;
      const midL = x - w * 0.18, midR = x + w * 0.32;

      // Full crag silhouette — sunlit left facet
      c.beginPath();
      c.moveTo(leftX, by);
      c.lineTo(topX, topY);
      c.lineTo(rightX, by);
      c.quadraticCurveTo(x, by + h * 0.10, leftX, by);
      c.closePath();
      c.fillStyle = "#c8bc9e";
      c.fill();

      // Medium grey-brown center facet
      c.beginPath();
      c.moveTo(midL, by + h * 0.04);
      c.lineTo(topX, topY);
      c.lineTo(midR, by + h * 0.04);
      c.closePath();
      c.fillStyle = "#8c8068";
      c.fill();

      // Deep dark slate-brown right shadow facet
      c.beginPath();
      c.moveTo(midR, by + h * 0.04);
      c.lineTo(topX, topY);
      c.lineTo(rightX, by);
      c.closePath();
      c.fillStyle = "#524838";
      c.fill();

      // Crisp 16-bit black outline + faceted ridge lines
      c.strokeStyle = "#181818";
      c.beginPath();
      c.moveTo(leftX, by);
      c.lineTo(topX, topY);
      c.lineTo(rightX, by);
      c.quadraticCurveTo(x, by + h * 0.10, leftX, by);
      c.closePath();
      c.stroke();

      if (sz > 7) {
        c.lineWidth = Math.max(0.7, ol * 0.65);
        c.beginPath();
        c.moveTo(topX, topY + ol * 0.5);
        c.lineTo(midL, by + h * 0.02);
        c.moveTo(topX, topY + ol * 0.5);
        c.lineTo(midR, by + h * 0.02);
        c.stroke();
      }
      break;
    }

    case "waves": {
      // Sparkling 16-bit cyan & white horizontal wave crests
      c.strokeStyle = pal.hi;
      c.lineWidth = Math.max(1.1, sz * 0.13);
      c.beginPath();
      c.moveTo(x - sz * 0.44, y);
      c.quadraticCurveTo(x - sz * 0.22, y - sz * 0.22, x, y);
      c.quadraticCurveTo(x + sz * 0.22, y - sz * 0.22, x + sz * 0.44, y);
      c.stroke();
      if (sz > 8 && seed < 0.5) {
        c.strokeStyle = "#ffffff";
        c.lineWidth = Math.max(0.8, sz * 0.08);
        c.beginPath();
        c.moveTo(x - sz * 0.24, y - sz * 0.10);
        c.lineTo(x - sz * 0.06, y - sz * 0.10);
        c.stroke();
      }
      break;
    }

    case "grass": {
      // Yoshi's Island grass tuft + occasional cute 4-petal SMW pixel flower!
      if (seed < 0.28 && sz > 7) {
        const fr = sz * 0.13;
        const petal = seed < 0.14 ? "#f84848" : "#ffffff";
        c.fillStyle = "#182810";
        c.beginPath();
        c.arc(x, y, fr * 2.1, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = petal;
        c.beginPath();
        c.arc(x - fr, y, fr * 0.9, 0, Math.PI * 2);
        c.arc(x + fr, y, fr * 0.9, 0, Math.PI * 2);
        c.arc(x, y - fr, fr * 0.9, 0, Math.PI * 2);
        c.arc(x, y + fr, fr * 0.9, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = "#f8e030";
        c.beginPath();
        c.arc(x, y, fr * 0.72, 0, Math.PI * 2);
        c.fill();
      } else {
        c.strokeStyle = "#287818";
        c.lineWidth = Math.max(1.1, sz * 0.12);
        c.beginPath();
        c.moveTo(x - sz * 0.20, y + sz * 0.20);
        c.lineTo(x - sz * 0.28, y - sz * 0.12);
        c.moveTo(x, y + sz * 0.22);
        c.lineTo(x, y - sz * 0.22);
        c.moveTo(x + sz * 0.20, y + sz * 0.20);
        c.lineTo(x + sz * 0.28, y - sz * 0.12);
        c.stroke();
        if (sz > 8) {
          c.strokeStyle = "#a8f860";
          c.lineWidth = Math.max(0.8, sz * 0.07);
          c.beginPath();
          c.moveTo(x, y + sz * 0.10);
          c.lineTo(x, y - sz * 0.20);
          c.stroke();
        }
      }
      break;
    }

    case "tufts": {
      // Sunlit golden Butter Bridge grass puffs
      const r = sz * 0.20;
      c.fillStyle = "#684c10";
      c.beginPath();
      c.arc(x, y, r + ol * 0.6, Math.PI, 0);
      c.fill();
      c.fillStyle = "#a88820";
      c.beginPath();
      c.arc(x, y, r, Math.PI, 0);
      c.fill();
      c.fillStyle = "#f8e478";
      c.beginPath();
      c.arc(x - r * 0.2, y - r * 0.15, r * 0.55, Math.PI, 0);
      c.fill();
      break;
    }

    case "dunes": {
      // Sunny cel-shaded SMW sand dune swell
      c.strokeStyle = "#8c5818";
      c.lineWidth = Math.max(1.2, sz * 0.12);
      c.beginPath();
      c.arc(x, y + sz * 0.30, sz * 0.42, Math.PI * 1.15, Math.PI * 1.85);
      c.stroke();
      c.strokeStyle = "#fff8b8";
      c.lineWidth = Math.max(0.9, sz * 0.08);
      c.beginPath();
      c.arc(x - sz * 0.04, y + sz * 0.24, sz * 0.36, Math.PI * 1.2, Math.PI * 1.65);
      c.stroke();
      break;
    }

    case "reeds": {
      // Soda-Lake lily pad + cattail reed
      const r = sz * 0.24;
      c.fillStyle = "#183820";
      c.beginPath();
      c.arc(x, y + r * 0.4, r + ol * 0.6, 0.35, Math.PI * 2 - 0.15);
      c.lineTo(x, y + r * 0.4);
      c.closePath();
      c.fill();
      c.fillStyle = "#48b058";
      c.beginPath();
      c.arc(x, y + r * 0.4, r, 0.35, Math.PI * 2 - 0.15);
      c.lineTo(x, y + r * 0.4);
      c.closePath();
      c.fill();
      c.strokeStyle = "#204028";
      c.lineWidth = Math.max(1, sz * 0.09);
      c.beginPath();
      c.moveTo(x - r * 0.4, y + r * 0.3);
      c.lineTo(x - r * 0.4, y - sz * 0.36);
      c.stroke();
      break;
    }

    case "frost": {
      // Crisp Star-World snow mound + sparkle
      const r = sz * 0.26;
      c.strokeStyle = "#386898";
      c.fillStyle = "#ffffff";
      c.beginPath();
      c.arc(x, y + r * 0.5, r, Math.PI, 0);
      c.closePath();
      c.fill();
      c.stroke();
      if (sz > 8 && seed < 0.45) {
        c.strokeStyle = "#ffffff";
        c.lineWidth = Math.max(0.8, sz * 0.07);
        const sp = sz * 0.14;
        c.beginPath();
        c.moveTo(x + r, y - sp); c.lineTo(x + r, y + sp);
        c.moveTo(x + r - sp, y); c.lineTo(x + r + sp, y);
        c.stroke();
      }
      break;
    }

    default: {
      c.fillStyle = pal.lo;
      c.beginPath();
      c.arc(x, y, Math.max(1, sz * 0.14), 0, Math.PI * 2);
      c.fill();
    }
  }
}

// Render roads in Super Mario World style: crisp dark 16-bit outline framing
// bright golden-cream overworld paths on land, and warm wooden plank bridges
// whenever a road crosses water!
export function drawMarioWorldRoads(ctx, layout, s, terrain, defOf, glyphKindOf, bandQuad) {
  const isWaterIdx = idx => smwTerrainColors(defOf[terrain[idx]], glyphKindOf).water;
  const outlinePad = Math.max(1.2, s * 0.055);
  const OUTLINE = "#301c0c";
  const LAND_FILL = "#f4d884";
  const LAND_HI = "#fff4c0";
  const BRIDGE_FILL = "#c8803c";
  const BRIDGE_SEAM = "#5c3010";

  const fillArcBand = (ox, oy, r, aStart, aEnd, ccw, hw, fill) => {
    const inner = Math.max(0.5, r - hw);
    ctx.beginPath();
    ctx.arc(ox, oy, r + hw, aStart, aEnd, ccw);
    ctx.arc(ox, oy, inner, aEnd, aStart, !ccw);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };

  // Pass 1: Crisp dark 16-bit road outline underneath every segment, branch, fillet, and hub.
  for (const st of layout.straights) {
    bandQuad(st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.hw + outlinePad, OUTLINE);
  }
  for (const br of layout.branches) {
    if (br.len <= 1e-3) continue;
    bandQuad(br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.hw + outlinePad, OUTLINE);
  }
  for (const f of layout.fillets) {
    fillArcBand(f.ox, f.oy, f.radius, f.a1, f.a2, f.ccw, f.hw + outlinePad, OUTLINE);
  }
  for (const hub of layout.hubs) {
    ctx.beginPath();
    ctx.arc(hub.cx, hub.cy, hub.hw + outlinePad, 0, Math.PI * 2);
    ctx.fillStyle = OUTLINE;
    ctx.fill();
    for (const sp of hub.spokes) {
      if (sp.len <= 1e-3) continue;
      bandQuad(hub.cx, hub.cy, sp.ex, sp.ey, sp.nx, sp.ny, sp.hw + outlinePad, OUTLINE);
    }
  }

  // Pass 2: Bright sandy-gold path fill (or warm wooden bridge fill over water).
  const fillFor = idx => (isWaterIdx(idx) ? BRIDGE_FILL : LAND_FILL);
  const planks = new Path2D();
  const pebbles = new Path2D();
  const plankStep = 0.22 * s;
  const dotStep = 0.42 * s;

  const addStraightDetail = (ax, ay, bx, by, nx, ny, len, hw, bridge) => {
    const step = bridge ? plankStep : dotStep;
    const count = Math.round(len / step);
    for (let k = 0; k < count; k++) {
      const f = (k + 0.5) / count;
      const px = ax + (bx - ax) * f, py = ay + (by - ay) * f;
      if (bridge) {
        planks.moveTo(px - nx * hw, py - ny * hw);
        planks.lineTo(px + nx * hw, py + ny * hw);
      } else if (s >= 10) {
        pebbles.moveTo(px + nx * hw * 0.05, py + ny * hw * 0.05);
        pebbles.arc(px, py, Math.max(0.8, hw * 0.24), 0, Math.PI * 2);
      }
    }
  };

  for (const st of layout.straights) {
    const bridge = isWaterIdx(st.idx);
    bandQuad(st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.hw, fillFor(st.idx));
    addStraightDetail(st.ax, st.ay, st.bx, st.by, st.nx, st.ny, st.len, st.hw, bridge);
  }
  for (const br of layout.branches) {
    if (br.len <= 1e-3) continue;
    const bridge = isWaterIdx(br.idx);
    bandQuad(br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.hw, fillFor(br.idx));
    addStraightDetail(br.kx, br.ky, br.ex, br.ey, br.nx, br.ny, br.len, br.hw, bridge);
  }
  for (const f of layout.fillets) {
    const uW = isWaterIdx(f.uIdx), vW = isWaterIdx(f.vIdx);
    if (uW === vW) {
      fillArcBand(f.ox, f.oy, f.radius, f.a1, f.a2, f.ccw, f.hw, uW ? BRIDGE_FILL : LAND_FILL);
    } else {
      fillArcBand(f.ox, f.oy, f.radius, f.a1, f.aMid, f.ccw, f.hw, uW ? BRIDGE_FILL : LAND_FILL);
      fillArcBand(f.ox, f.oy, f.radius, f.aMid, f.a2, f.ccw, f.hw, vW ? BRIDGE_FILL : LAND_FILL);
    }
    const arcLen = f.radius * f.theta;
    if (uW || vW) {
      const count = Math.round(arcLen / plankStep);
      for (let k = 0; k < count; k++) {
        const frac = (k + 0.5) / count;
        if (!(frac < 0.5 ? uW : vW)) continue;
        const ang = f.a1 + f.sweep * frac;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        planks.moveTo(f.ox + ca * (f.radius - f.hw), f.oy + sa * (f.radius - f.hw));
        planks.lineTo(f.ox + ca * (f.radius + f.hw), f.oy + sa * (f.radius + f.hw));
      }
    }
    if ((!uW || !vW) && s >= 10) {
      const count = Math.round(arcLen / dotStep);
      for (let k = 0; k < count; k++) {
        const frac = (k + 0.5) / count;
        if (frac < 0.5 ? uW : vW) continue;
        const ang = f.a1 + f.sweep * frac;
        const px = f.ox + Math.cos(ang) * f.radius;
        const py = f.oy + Math.sin(ang) * f.radius;
        pebbles.moveTo(px + Math.max(0.8, f.hw * 0.24), py);
        pebbles.arc(px, py, Math.max(0.8, f.hw * 0.24), 0, Math.PI * 2);
      }
    }
  }
  for (const hub of layout.hubs) {
    const bridge = isWaterIdx(hub.idx);
    const fill = fillFor(hub.idx);
    ctx.beginPath();
    ctx.arc(hub.cx, hub.cy, hub.hw, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    for (const sp of hub.spokes) {
      if (sp.len <= 1e-3) continue;
      bandQuad(hub.cx, hub.cy, sp.ex, sp.ey, sp.nx, sp.ny, sp.hw, fill);
      addStraightDetail(hub.cx, hub.cy, sp.ex, sp.ey, sp.nx, sp.ny, sp.len, sp.hw, bridge);
    }
  }

  // Pass 3: Bridge plank seams and subtle sunny path highlights.
  ctx.save();
  ctx.strokeStyle = BRIDGE_SEAM;
  ctx.lineWidth = Math.max(0.7, s * 0.032);
  ctx.stroke(planks);
  if (s >= 10) {
    ctx.fillStyle = LAND_HI;
    ctx.globalAlpha = 0.65;
    ctx.fill(pebbles);
  }
  ctx.restore();
}

// Render cities as iconic Super Mario World overworld progression:
//   - town: yellow map dot
//   - city: red map dot
//   - major: squat wide grey SMW stone fort
//   - capital: tall dark-grey Koopa Castle tower with mossy green bush base
export function drawMarioWorldCities(ctx, cities, worldOf, view, W, H, textZoomFactor) {
  const s = view.scale;
  const px = Math.round(11 * textZoomFactor(view));
  const gap = Math.max(5, px * 0.42);
  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${px}px system-ui, sans-serif`;
  ctx.lineJoin = "round";

  for (const city of cities) {
    const w = worldOf(city.col, city.row);
    const X = w.x * s + view.offX;
    const Y = w.y * s + view.offY;
    if (X < -80 || Y < -40 || X > W + 80 || Y > H + 40) continue;

    let labelOffset = 6;
    if (city.kind === "capital") {
      // Tall dark-slate SMW Koopa Castle tower with overhanging battlements & green bush base
      const r = Math.max(7, Math.min(16, s * 0.42));
      labelOffset = r * 1.15;
      const ol = Math.max(1.4, r * 0.18);
      ctx.lineWidth = ol;
      ctx.strokeStyle = "#181818";

      const tw = r * 1.38;
      const th = r * 1.85;
      const baseY = Y + r * 0.58;
      const topY = baseY - th;

      // Cylindrical dark-grey stone tower shaft (sunlit left, mid, dark shadow right)
      ctx.fillStyle = "#7a8292";
      ctx.fillRect(X - tw * 0.5, topY + r * 0.45, tw, th - r * 0.45);
      ctx.fillStyle = "#a2aab8";
      ctx.fillRect(X - tw * 0.5, topY + r * 0.45, tw * 0.34, th - r * 0.45);
      ctx.fillStyle = "#4d5564";
      ctx.fillRect(X + tw * 0.18, topY + r * 0.45, tw * 0.32, th - r * 0.45);
      ctx.strokeRect(X - tw * 0.5, topY + r * 0.45, tw, th - r * 0.45);

      // Overhanging battlement parapet crown
      const cw = tw * 1.24;
      const ch = r * 0.48;
      ctx.fillStyle = "#9098a8";
      ctx.fillRect(X - cw * 0.5, topY + r * 0.16, cw, ch);
      ctx.fillStyle = "#bcc4d0";
      ctx.fillRect(X - cw * 0.5, topY + r * 0.16, cw * 0.35, ch);
      ctx.fillStyle = "#5c6474";
      ctx.fillRect(X + cw * 0.18, topY + r * 0.16, cw * 0.32, ch);
      ctx.strokeRect(X - cw * 0.5, topY + r * 0.16, cw, ch);

      // 3 crisp crenellation merlons along the crown
      const mw = cw / 5;
      const mh = r * 0.28;
      for (const i of [0, 2, 4]) {
        ctx.fillStyle = i === 0 ? "#c8d0dc" : i === 4 ? "#646c7c" : "#98a0b0";
        ctx.fillRect(X - cw * 0.5 + i * mw, topY - mh + r * 0.16, mw, mh);
        ctx.strokeRect(X - cw * 0.5 + i * mw, topY - mh + r * 0.16, mw, mh);
      }

      // Dark arrow-slit windows + arched doorway
      ctx.fillStyle = "#181820";
      const winW = Math.max(1.4, tw * 0.13);
      const winH = Math.max(2.2, th * 0.16);
      ctx.fillRect(X - tw * 0.24, topY + r * 0.78, winW, winH);
      ctx.fillRect(X + tw * 0.12, topY + r * 0.78, winW, winH);
      ctx.beginPath();
      ctx.arc(X, baseY - r * 0.34, tw * 0.20, Math.PI, 0);
      ctx.lineTo(X + tw * 0.20, baseY);
      ctx.lineTo(X - tw * 0.20, baseY);
      ctx.closePath();
      ctx.fill();

      // Lush green bush puffs hugging the left & right castle base (classic SMW detail!)
      const br = r * 0.34;
      for (const side of [-1, 1]) {
        const bx = X + side * tw * 0.48;
        const by = baseY - br * 0.25;
        ctx.fillStyle = "#38a828";
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#74e444";
        ctx.beginPath();
        ctx.arc(bx - br * 0.22, by - br * 0.26, br * 0.45, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else if (city.kind === "major") {
      // Squat wide light-grey SMW Fort (Vanilla / Forest / Chocolate Fortress)
      const r = Math.max(6.2, Math.min(14, s * 0.38));
      labelOffset = r * 1.25;
      const ol = Math.max(1.3, r * 0.18);
      ctx.lineWidth = ol;
      ctx.strokeStyle = "#181818";

      const fw = r * 1.90;
      const fh = r * 1.10;
      const baseY = Y + r * 0.48;
      const topY = baseY - fh;

      // Main fort wall (bright light stone + right shadow)
      ctx.fillStyle = "#d4d8e0";
      ctx.fillRect(X - fw * 0.5, topY, fw, fh);
      ctx.fillStyle = "#98a0b0";
      ctx.fillRect(X + fw * 0.18, topY, fw * 0.32, fh);
      ctx.strokeRect(X - fw * 0.5, topY, fw, fh);

      // Two slightly taller flanking turrets + center battlement merlon
      const tw = fw * 0.28;
      const th = r * 0.38;
      for (const [bx, col] of [[-fw * 0.5, "#e4e8f0"], [-tw * 0.5, "#d4d8e0"], [fw * 0.5 - tw, "#a4acb8"]]) {
        ctx.fillStyle = col;
        ctx.fillRect(X + bx, topY - th, tw, th);
        ctx.strokeRect(X + bx, topY - th, tw, th);
      }

      // Upper turret arrow slits + central arched black doorway
      ctx.fillStyle = "#181820";
      const sw = Math.max(1.3, r * 0.15);
      const sh = Math.max(2.0, r * 0.26);
      ctx.fillRect(X - fw * 0.36, topY + fh * 0.20, sw, sh);
      ctx.fillRect(X + fw * 0.28, topY + fh * 0.20, sw, sh);

      ctx.beginPath();
      ctx.arc(X, baseY - fh * 0.30, fw * 0.15, Math.PI, 0);
      ctx.lineTo(X + fw * 0.15, baseY);
      ctx.lineTo(X - fw * 0.15, baseY);
      ctx.closePath();
      ctx.fill();
    } else {
      // Classic flat 16-bit SMW map dots: Yellow (town) -> Red (city)
      const isRed = city.kind === "city";
      const rx = isRed
        ? Math.max(5.5, Math.min(12.5, s * 0.34))
        : Math.max(4.8, Math.min(11.0, s * 0.29));
      const ry = rx * 0.72; // crisp SNES horizontal oval dot
      labelOffset = rx;

      ctx.fillStyle = isRed ? "#e82820" : "#f8d820";
      ctx.strokeStyle = "#181818";
      ctx.lineWidth = Math.max(1.5, rx * 0.26);
      ctx.beginPath();
      ctx.ellipse(X, Y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle flat 16-bit bottom rim shade & top pixel sheen
      ctx.save();
      ctx.clip();
      ctx.fillStyle = isRed ? "#a81010" : "#d49810";
      ctx.beginPath();
      ctx.ellipse(X, Y + ry * 0.72, rx * 1.05, ry * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isRed ? "#ff7870" : "#fff898";
      ctx.beginPath();
      ctx.ellipse(X - rx * 0.22, Y - ry * 0.32, rx * 0.34, ry * 0.20, -0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      ctx.ellipse(X, Y, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Crisp SNES HUD-style label: bright white text with thick black outline
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = "#181820";
    ctx.strokeText(city.name, X + labelOffset + gap, Y);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(city.name, X + labelOffset + gap, Y);
  }
  ctx.restore();
}
