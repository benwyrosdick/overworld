"use strict";

// Overworld Atlas — hex map viewer: pan, zoom, hover info, route measurement.
// Maps come from maps/bundle.js (window.OVERWORLD_MAPS), built by generate.py.

const SQ3 = Math.sqrt(3);
const MAPS = window.OVERWORLD_MAPS || {};

const canvas = document.getElementById("map");
const ctx = canvas.getContext("2d");
const mapSelect = document.getElementById("mapSelect");
const mapInfo = document.getElementById("mapInfo");
const legendEl = document.getElementById("legend");
const hexInfoEl = document.getElementById("hexInfo");
const measureInfoEl = document.getElementById("measureInfo");
const measureToggle = document.getElementById("measureToggle");
const fileInput = document.getElementById("fileInput");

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

// ---------------------------------------------------------------- coordinates

// World units: one hex has radius 1. Odd rows shifted right half a column.
function worldOf(col, row) {
  return { x: SQ3 * (col + 0.5 * (row & 1)), y: 1.5 * row };
}

// Screen px -> hex coords (odd-r offset), via pointy-top axial + cube rounding.
function screenToHex(sx, sy) {
  const wx = (sx - view.offX) / view.scale;
  const wy = (sy - view.offY) / view.scale;
  const fq = (SQ3 / 3) * wx - wy / 3;
  const fr = (2 / 3) * wy;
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

let atlas = null;        // offscreen raster of the whole map (see buildAtlas)
const ATLAS_SCALE = 8;   // atlas pixels per world unit

// ---------------------------------------------------------------- drawing

function scheduleDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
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

  // Zoomed out past atlas resolution: blit the pre-rendered raster.
  if (atlas && view.scale <= ATLAS_SCALE) {
    const bs = view.scale;
    ctx.drawImage(atlas,
      view.offX - SQ3 * 0.5 * bs, view.offY - bs,
      atlas.width * bs / ATLAS_SCALE, atlas.height * bs / ATLAS_SCALE);
    drawRoads();
    drawCities();
    drawHover();
    drawPins();
    return;
  }

  const s = view.scale, cols = map.meta.cols, rows = map.meta.rows;
  const terrain = map.terrain;

  // Visible world rect, then cull to row/column ranges with a margin.
  const wx0 = -view.offX / s, wy0 = -view.offY / s;
  const wx1 = (W - view.offX) / s, wy1 = (H - view.offY) / s;
  const r0 = Math.max(0, Math.floor(wy0 / 1.5) - 1);
  const r1 = Math.min(rows - 1, Math.ceil(wy1 / 1.5) + 1);

  // Batch hexes by terrain into Path2D objects, one fill per terrain.
  const paths = new Map();
  for (let r = r0; r <= r1; r++) {
    const half = 0.5 * (r & 1);
    const cy = 1.5 * r * s + view.offY;
    const c0 = Math.max(0, Math.floor(wx0 / SQ3 - half) - 1);
    const c1 = Math.min(cols - 1, Math.ceil(wx1 / SQ3 - half) + 1);
    for (let c = c0; c <= c1; c++) {
      const id = terrain[r * cols + c];
      let p = paths.get(id);
      if (!p) { p = new Path2D(); paths.set(id, p); }
      addHexPath(p, SQ3 * (c + half) * s + view.offX, cy, s);
    }
  }

  const showBorders = s >= 2.5;
  for (const [id, p] of paths) {
    ctx.globalAlpha = focusTerrain && id !== focusTerrain ? 0.15 : 1;
    ctx.fillStyle = fillStyleFor(ctx, id);
    ctx.fill(p);
    if (showBorders) {
      ctx.strokeStyle = "rgba(8, 12, 20, 0.35)";
      ctx.lineWidth = 1;
      ctx.stroke(p);
    }
  }
  ctx.globalAlpha = 1;

  drawRoads();
  drawCities();
  drawHover();
  drawPins();
}

function addHexPath(p, cx, cy, s) {
  p.moveTo(cx + CORNER_X[0] * s, cy + CORNER_Y[0] * s);
  for (let k = 1; k < 6; k++) {
    p.lineTo(cx + CORNER_X[k] * s, cy + CORNER_Y[k] * s);
  }
  p.closePath();
}

// Pre-render the whole map once into an offscreen canvas so zoomed-out
// views cost a single drawImage instead of tens of thousands of paths.
function buildAtlas() {
  atlas = null;
  if (!map) return;
  const A = ATLAS_SCALE;
  const cols = map.meta.cols, rows = map.meta.rows;
  const cv = document.createElement("canvas");
  cv.width = Math.ceil(SQ3 * (cols + 0.5) * A);
  cv.height = Math.ceil((1.5 * (rows - 1) + 2) * A);
  const c = cv.getContext("2d");
  c.fillStyle = "#0a0f18";
  c.fillRect(0, 0, cv.width, cv.height);
  const ox = SQ3 * 0.5 * A;  // world x = -SQ3/2 lands on atlas x = 0
  const paths = new Map();
  for (let r = 0; r < rows; r++) {
    const half = 0.5 * (r & 1);
    const cy = 1.5 * r * A + A;
    for (let col = 0; col < cols; col++) {
      const id = map.terrain[r * cols + col];
      let p = paths.get(id);
      if (!p) { p = new Path2D(); paths.set(id, p); }
      addHexPath(p, SQ3 * (col + half) * A + ox, cy, A);
    }
  }
  for (const [id, p] of paths) {
    c.globalAlpha = focusTerrain && id !== focusTerrain ? 0.15 : 1;
    c.fillStyle = fillStyleFor(c, id);
    c.fill(p);
    c.strokeStyle = "rgba(8, 12, 20, 0.35)";
    c.lineWidth = 1;
    c.stroke(p);
  }
  c.globalAlpha = 1;
  atlas = cv;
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

function motifColor(hexColor) {
  const n = parseInt(hexColor.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) +
               0.587 * ((n >> 8) & 255) +
               0.114 * (n & 255)) / 255;
  return shade(hexColor, lum > 0.45 ? -0.3 : 0.32);
}

// One repeating 8px tile per texture kind: stipple dots, hatch chevrons,
// wave lines, or sparse dashes, drawn over the terrain's base color.
function makePattern(c, def) {
  const T = 8;
  const cv = document.createElement("canvas");
  cv.width = T;
  cv.height = T;
  const g = cv.getContext("2d");
  g.fillStyle = def.color;
  g.fillRect(0, 0, T, T);
  const motif = motifColor(def.color);
  g.fillStyle = motif;
  g.strokeStyle = motif;
  g.lineWidth = 1;
  switch (def.texture) {
    case "stipple":
      g.fillRect(1, 1, 1.5, 1.5);
      g.fillRect(5, 4, 1.5, 1.5);
      g.fillRect(3, 6, 1, 1);
      break;
    case "hatch":
      g.beginPath();
      g.moveTo(1, 6);
      g.lineTo(4, 3);
      g.lineTo(7, 6);
      g.stroke();
      break;
    case "wave":
      g.fillRect(0, 2, T, 1);
      g.fillRect(0, 6, T, 1);
      break;
    case "dash":
      g.fillRect(1, 2, 3, 1);
      g.fillRect(5, 6, 3, 1);
      break;
  }
  return c.createPattern(cv, "repeat");
}

function fillStyleFor(c, id) {
  const def = defOf[id];
  if (!def) return "#e05577";
  if (!def.texture || def.texture === "none") return def.color;
  const key = c === ctx ? "patMain" : "patAtlas";
  if (!def[key]) def[key] = makePattern(c, def);
  return def[key];
}

// ---------------------------------------------------------------- cities & roads

function drawRoads() {
  if (!map || !map.roads || !map.roads.length) return;
  const s = view.scale;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const path of map.roads) {
    if (path.length < 2) continue;
    const pts = [];
    for (const cell of path) {
      const w = worldOf(cell[0], cell[1]);
      pts.push([w.x * s + view.offX, w.y * s + view.offY]);
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    ctx.strokeStyle = "rgba(40, 32, 20, 0.35)";
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.strokeStyle = "rgba(238, 226, 196, 0.9)";
    ctx.lineWidth = 1.3;
    ctx.stroke();
  }
}

function drawCities() {
  if (!map || !map.cities) return;
  const s = view.scale;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.font = "11px system-ui, sans-serif";
  for (const city of map.cities) {
    const w = worldOf(city.col, city.row);
    const X = w.x * s + view.offX;
    const Y = w.y * s + view.offY;
    if (X < -60 || Y < -20 || X > W + 60 || Y > H + 20) continue;
    const rad = city.kind === "capital" ? 3.6 :
                city.kind === "major" ? 2.7 : 2.1;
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
    ctx.strokeText(city.name, X + rad + 4, Y);
    ctx.fillStyle = "#2a2d33";
    ctx.fillText(city.name, X + rad + 4, Y);
  }
}

// ---------------------------------------------------------------- UI updates

function updateInfo() {
  if (!map) {
    mapInfo.textContent = "no maps loaded — run python3 generate.py";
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
    li.addEventListener("click", () => {
      focusTerrain = focusTerrain === t.id ? null : t.id;
      for (const el of legendEl.children) {
        el.classList.toggle("active", el.dataset.id === focusTerrain);
      }
      buildAtlas();
      scheduleDraw();
    });
    legendEl.appendChild(li);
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

function loadMap(slug) {
  map = MAPS[slug] || null;
  if (!map) return;
  colorOf = {};
  nameOf = {};
  defOf = {};
  for (const t of map.terrains || []) {
    colorOf[t.id] = t.color;
    nameOf[t.id] = t.name;
    defOf[t.id] = t;
  }
  pins = [];
  focusTerrain = null;
  hover = null;
  buildAtlas();
  updateMeasureInfo();
  updateHexInfo();
  buildLegend();
  updateInfo();
  fitView();
}

function fitView() {
  if (!map) return;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const cols = map.meta.cols, rows = map.meta.rows;
  const worldW = SQ3 * (cols + 0.5);
  const worldH = 1.5 * (rows - 1) + 2;
  const pad = 16;
  const s = Math.min((W - pad * 2) / worldW, (H - pad * 2) / worldH);
  view.scale = Math.max(0.05, s);
  view.offX = (W - worldW * view.scale) / 2;
  view.offY = (H - worldH * view.scale) / 2 + view.scale;
  scheduleDraw();
}

function zoomAt(mx, my, f) {
  const ns = Math.min(80, Math.max(0.05, view.scale * f));
  const af = ns / view.scale;
  if (af === 1) return;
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
  dragState = { x: e.clientX, y: e.clientY, offX: view.offX, offY: view.offY, moved: false };
  canvas.classList.add("dragging");
});

canvas.addEventListener("pointermove", (e) => {
  const rect = canvas.getBoundingClientRect();
  if (dragState) {
    const dx = e.clientX - dragState.x;
    const dy = e.clientY - dragState.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragState.moved = true;
    if (dragState.moved) {
      view.offX = dragState.offX + dx;
      view.offY = dragState.offY + dy;
      scheduleDraw();
    }
  }
  const h = screenToHex(e.clientX - rect.left, e.clientY - rect.top);
  if (!hover || hover.col !== h.col || hover.row !== h.row) {
    hover = h;
    updateHexInfo();
    scheduleDraw();
  }
});

canvas.addEventListener("pointerup", (e) => {
  canvas.classList.remove("dragging");
  const wasClick = dragState && !dragState.moved;
  dragState = null;
  if (!wasClick) return;
  const rect = canvas.getBoundingClientRect();
  const h = screenToHex(e.clientX - rect.left, e.clientY - rect.top);
  if (measureToggle.checked && inMap(h.col, h.row)) {
    pins.push(h);
    updateMeasureInfo();
    updateHexInfo();
    scheduleDraw();
  }
});

canvas.addEventListener("pointerleave", () => {
  hover = null;
  updateHexInfo();
  scheduleDraw();
});

measureToggle.addEventListener("change", () => {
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

mapSelect.addEventListener("change", () => loadMap(mapSelect.value));

fileInput.addEventListener("change", () => {
  const file = fileInput.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const m = JSON.parse(reader.result);
      if (!m || !m.meta || !m.terrain || !m.meta.cols || !m.meta.rows) {
        throw new Error("not a map file");
      }
      const slug = String(m.meta.slug || file.name.replace(/\.json$/i, ""))
        .toLowerCase();
      MAPS[slug] = m;
      rebuildSelector();
      mapSelect.value = slug;
      loadMap(slug);
    } catch (err) {
      alert("Could not load map: " + err.message);
    }
    fileInput.value = "";
  };
  reader.readAsText(file);
});

window.addEventListener("keydown", (e) => {
  const tag = e.target.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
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
  }
});

window.addEventListener("resize", scheduleDraw);

// ---------------------------------------------------------------- init
rebuildSelector();
if (Object.keys(MAPS).length) {
  loadMap(mapSelect.value);
} else {
  updateInfo();
}
