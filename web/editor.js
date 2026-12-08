"use strict";

// Overworld Atlas — edit mode. Paint terrain from a palette, found / move /
// rename / delete cities, and lay / name / delete roads.
//
// Every edit is saved to Convex as a small mutation against current server
// state (maps:setTerrain for cells, maps:editFeatures for cities and roads,
// addressed by id), applied optimistically so it shows at once, and reaches
// every other open window through the live map subscription. Undo sends the
// inverse edit.

import { applyFeatureOps, normalizeFeatures, MAX_NAME_LENGTH,
  MIN_LABEL_SIZE, MAX_LABEL_SIZE, DEFAULT_LABEL_SIZE, DEFAULT_ROAD_SIZE } from "../convex/features.ts";
import { labelBounds } from "./region-labels.js";
import {
  buildRoadLayout, distanceToRoadPath, ROAD_TICK, roadHalfWidth, traceRoadPath,
} from "./roads.js";
import { normalizeRenderMode, RENDER_MODE_OPTIONS } from "./render-modes.js";

// The viewer's state and helpers, handed over by app.js in initEditor (this
// module doesn't import app.js: Vite's HMR can instantiate one side of an
// import cycle twice). `app.map` etc. are getters, so they always read live.
let app = null;

const editToggle = document.getElementById("editToggle");
const editPanel = document.getElementById("editPanel");
const renderModeSelect = document.getElementById("renderModeSelect");
const paletteEl = document.getElementById("palette");
const paintOptsEl = document.getElementById("paintOpts");
const brushInput = document.getElementById("brushSize");
const brushVal = document.getElementById("brushVal");
const toolHintEl = document.getElementById("toolHint");
const selectionEl = document.getElementById("selection");
const undoBtn = document.getElementById("undoBtn");
const redoBtn = document.getElementById("redoBtn");
const exportBtn = document.getElementById("exportBtn");
const saveStatusEl = document.getElementById("saveStatus");

const TOOL_HINTS = {
  select: "Click a city, region label or road to select it · drag a city or label to move it · " +
          "drag empty ground to pan · double-click a city to rename it.",
  paint: "Drag to paint · <kbd>Alt</kbd>-click picks up a terrain · " +
         "<kbd>[</kbd> <kbd>]</kbd> brush size · right-drag or " +
         "<kbd>Space</kbd>-drag pans.",
  city: "Click a hex to found a city there · clicking an existing city " +
        "selects it.",
  region: "Click a hex to name a region · drag an existing label to move it · " +
          "names and text sizes save automatically.",
  road: "Click hexes to lay waypoints · double-click or <kbd>Enter</kbd> " +
        "finishes · <kbd>Backspace</kbd> drops the last waypoint · " +
        "<kbd>Esc</kbd> cancels.",
};

const CITY_KINDS = [
  ["town", "Town"],
  ["city", "City"],
  ["major", "Major city"],
  ["capital", "Capital"],
];
const ROAD_SIZES = [
  ["trail", "Trail"],
  ["secondary", "Secondary road"],
  ["main", "Main road"],
  ["trade", "Trade route (highway)"],
];
const UNDO_LIMIT = 200;
const TERRAIN_CHUNK = 4000;  // maps:setTerrain takes at most 8192 cells a call

const edit = {
  active: false,
  tool: "paint",
  terrain: null,     // palette terrain id
  brush: 1,          // brush diameter in hexes (1 = single hex)
  space: false,      // Space held: left-drag pans in every tool
  mapKey: null,      // map (slug + grid) that the history below belongs to
  paletteKey: null,
  selected: null,    // { type: "city" | "road" | "region", id }
  stroke: null,      // Map idx -> terrain before, during a paint drag
  lastPaint: null,   // last brushed cell of the stroke, for gap-free drags
  move: null,        // { type, id, old, col, row } while dragging a city or label
  rename: null,      // { type, id, name } while a name field is being typed in
  road: null,        // { path: [[c, r]...], marks: [path length per waypoint] }
  undo: [],          // [{ forward, inverse }], each { cells } or { ops }
  redo: [],
  pending: 0,        // mutations in flight
  saveError: null,
};

// ---------------------------------------------------------------- lookups

const findCity = id => app.map && app.map.cities.find(c => c.id === id);
const findRoad = id => app.map && app.map.roads.find(r => r.id === id);
const findLabel = id => app.map && app.map.regionLabels.find(r => r.id === id);
const findItem = sel => sel.type === "region" ? findLabel(sel.id) :
  sel.type === "city" ? findCity(sel.id) : findRoad(sel.id);
const labelRecord = l => ({ id: l.id, name: l.name, col: l.col, row: l.row, size: l.size });

function selectedItem() {
  const sel = edit.selected;
  if (!sel) return null;
  return findItem(sel) || null;
}

// Plain records in exactly the shape maps:editFeatures validates.
function cityRecord(c) {
  return { id: c.id, name: c.name, col: c.col, row: c.row, kind: c.kind };
}

function roadRecord(r) {
  const out = {
    id: r.id,
    size: r.size || DEFAULT_ROAD_SIZE,
    path: r.path.map(cell => [cell[0], cell[1]]),
  };
  if (r.name) out.name = r.name;
  return out;
}

function newId(prefix) {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);  // works outside secure contexts, unlike randomUUID
  return prefix + "-" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------- mode & tools

export function setEditActive(on) {
  if (on && (!app.map || !app.client)) on = false;
  editToggle.checked = on;
  if (edit.active === on) return;
  edit.active = on;
  editPanel.hidden = !on;
  if (on && app.measureToggle.checked) {
    app.measureToggle.checked = false;
    app.measureToggle.dispatchEvent(new Event("change"));
  }
  if (!on) {
    finishStroke();
    finishRoad();
    edit.move = null;
    edit.space = false;
    select(null);
  }
  updateCursor();
  updateToolHint();
  syncRenderModeControl();
  app.scheduleDraw();
}

function syncRenderModeControl() {
  if (!renderModeSelect) return;
  const mode = normalizeRenderMode(app && app.map && app.map.meta && app.map.meta.renderMode);
  renderModeSelect.value = mode;
}

function setTool(tool) {
  if (edit.tool === tool) return;
  if (edit.tool === "road") finishRoad();  // keep a half-laid road, don't drop it
  edit.tool = tool;
  for (const b of editPanel.querySelectorAll("[data-tool]")) {
    b.classList.toggle("active", b.dataset.tool === tool);
    b.setAttribute("aria-pressed", String(b.dataset.tool === tool));
  }
  paintOptsEl.hidden = tool !== "paint";
  updateCursor();
  updateToolHint();
  app.scheduleDraw();
}

function setBrush(n) {
  edit.brush = Math.max(1, Math.min(Number(brushInput.max), n | 0));
  brushInput.value = edit.brush;
  brushVal.textContent = edit.brush === 1 ? "1 hex" : `${edit.brush} hexes`;
  app.scheduleDraw();
}

function setPaletteTerrain(id) {
  edit.terrain = id;
  for (const b of paletteEl.children) {
    b.classList.toggle("active", b.dataset.id === id);
  }
}

function updateCursor() {
  for (const t of ["select", "paint", "city", "road", "region"]) {
    app.canvas.classList.toggle("edit-" + t, edit.active && !edit.space && edit.tool === t);
  }
  app.canvas.classList.toggle("edit-pan", edit.active && edit.space);
}

function updateToolHint() {
  if (!edit.active) return;
  let html = TOOL_HINTS[edit.tool];
  if (edit.tool === "road" && edit.road) {
    const n = edit.road.path.length - 1;
    html = `<b>Laying a road: ${n} hex${n === 1 ? "" : "es"}.</b> ` + html;
  }
  toolHintEl.innerHTML = html;  // static strings only
}

function buildPalette() {
  const key = app.map.terrains.map(t => t.id + t.color).join("|");
  if (key === edit.paletteKey) return;
  edit.paletteKey = key;
  paletteEl.replaceChildren();
  for (const t of app.map.terrains) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.id = t.id;
    b.title = t.name;
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = t.color;
    const nm = document.createElement("span");
    nm.textContent = t.name;
    b.append(sw, nm);
    b.addEventListener("click", () => setPaletteTerrain(t.id));
    paletteEl.appendChild(b);
  }
  const ids = app.map.terrains.map(t => t.id);
  if (!ids.includes(edit.terrain)) {
    edit.terrain = ids.includes("plains") ? "plains" : ids[0] || null;
  }
  setPaletteTerrain(edit.terrain);
}

// ---------------------------------------------------------------- saving & history

function optimisticTerrain(store, { slug, cells }) {
  const data = store.getQuery(app.api.get, { slug });
  if (!data) return;
  const cols = data.meta.cols;
  const terrain = JSON.parse(data.terrain);
  const counts = { ...data.counts };
  for (const c of cells) {
    const i = c.row * cols + c.col;
    counts[terrain[i]] = (counts[terrain[i]] || 0) - 1;
    terrain[i] = c.terrain;
    counts[c.terrain] = (counts[c.terrain] || 0) + 1;
  }
  store.setQuery(app.api.get, { slug }, { ...data, terrain: JSON.stringify(terrain), counts });
}

function optimisticFeatures(store, { slug, ops }) {
  const data = store.getQuery(app.api.get, { slug });
  if (!data) return;
  try {
    const { cities, roads, regionLabels } = normalizeFeatures(data.cities, data.roads, data.regionLabels);
    store.setQuery(app.api.get, { slug },
      { ...data, ...applyFeatureOps(cities, roads, ops, data.meta.cols, data.meta.rows, regionLabels) });
  } catch (_) {
    // Invalid here means invalid on the server too; its error is reported.
  }
}

function optimisticRenderMode(store, { slug, renderMode }) {
  const data = store.getQuery(app.api.get, { slug });
  if (!data) return;
  store.setQuery(app.api.get, { slug },
    { ...data, meta: { ...data.meta, renderMode } });
}

function errorText(err) {
  const msg = String((err && err.message) || err);
  const m = /Uncaught Error: ([^\n]*)/.exec(msg);
  return m ? m[1] : msg.split("\n")[0];
}

// Apply an edit ({ cells } or { ops }) to the local map right away, then
// save it. Returns false (and reports why) if the edit is invalid.
function send(change) {
  if (!app.client || !app.map || !app.selectedSlug) return false;
  const slug = app.selectedSlug;
  const { cols, rows } = app.map.meta;
  if (change.ops) {
    try {
      const next = applyFeatureOps(app.map.cities, app.map.roads, change.ops, cols, rows, app.map.regionLabels);
      app.map.cities = next.cities;
      app.map.roads = next.roads;
      app.map.regionLabels = next.regionLabels;
    } catch (err) {
      edit.saveError = errorText(err);
      updateSaveStatus();
      return false;
    }
  }
  if (change.cells) {
    for (const c of change.cells) app.setTerrainAt(c.row * cols + c.col, c.terrain);
  }
  if (change.renderMode !== undefined) {
    app.setRenderModeLocal(change.renderMode);
    syncRenderModeControl();
  }
  const calls = [];
  if (change.cells) {
    for (let i = 0; i < change.cells.length; i += TERRAIN_CHUNK) {
      calls.push(app.client.mutation(app.api.setTerrain,
        { slug, cells: change.cells.slice(i, i + TERRAIN_CHUNK) },
        { optimisticUpdate: optimisticTerrain }));
    }
  }
  if (change.ops) {
    calls.push(app.client.mutation(app.api.editFeatures, { slug, ops: change.ops },
      { optimisticUpdate: optimisticFeatures }));
  }
  if (change.renderMode !== undefined) {
    calls.push(app.client.mutation(app.api.setRenderMode,
      { slug, renderMode: change.renderMode },
      { optimisticUpdate: optimisticRenderMode }));
  }
  edit.saveError = null;
  for (const call of calls) {
    edit.pending++;
    call.catch(err => { edit.saveError = errorText(err); })
      .finally(() => { edit.pending--; updateSaveStatus(); });
  }
  updateSaveStatus();
  app.updateHexInfo();
  app.scheduleDraw();
  return true;
}

// Make an edit and remember how to take it back.
function record(forward, inverse) {
  if (!send(forward)) return false;
  edit.undo.push({ forward, inverse });
  if (edit.undo.length > UNDO_LIMIT) edit.undo.shift();
  edit.redo.length = 0;
  updateHistoryButtons();
  return true;
}

function undo() {
  finishStroke();
  edit.road = null;
  const entry = edit.undo.pop();
  if (!entry) return;
  send(entry.inverse);
  edit.redo.push(entry);
  afterHistoryStep();
}

function redo() {
  finishStroke();
  edit.road = null;
  const entry = edit.redo.pop();
  if (!entry) return;
  send(entry.forward);
  edit.undo.push(entry);
  afterHistoryStep();
}

function afterHistoryStep() {
  if (edit.selected && !selectedItem()) select(null);
  else renderSelection();
  updateHistoryButtons();
  updateToolHint();
  syncRenderModeControl();
}

function updateHistoryButtons() {
  undoBtn.disabled = !edit.undo.length;
  redoBtn.disabled = !edit.redo.length;
}

function updateSaveStatus() {
  saveStatusEl.classList.toggle("warn", !!edit.saveError);
  if (edit.saveError) {
    saveStatusEl.textContent = `Couldn't save: ${edit.saveError}`;
  } else if (edit.pending) {
    saveStatusEl.textContent = "Saving…";
  } else {
    saveStatusEl.textContent = "Edits save automatically and appear live in every open window.";
  }
}

function exportMap() {
  if (!app.map) return;
  finishStroke();
  finishRoad();
  const out = app.serializeMap(app.map);
  out.meta.slug = app.selectedSlug;
  const blob = new Blob([JSON.stringify(out)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = app.selectedSlug + ".json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------------------------------------------------------------- hooks for app.js

export function initEditor(host) {
  app = host;
  editToggle.disabled = !app.client;
  setBrush(1);
  paintOptsEl.hidden = edit.tool !== "paint";
  updateSaveStatus();
}

// True while a left-press should paint rather than grab a token.
export function editorPainting() {
  return edit.active && !edit.space && edit.tool === "paint";
}

export function startNewMapEditing() {
  setTool("paint");
  setEditActive(true);
}

// A token was selected: drop the city/road selection.
export function editorClearSelection() {
  if (edit.selected) select(null);
}

// app.js swapped in a new copy of the map (another map, or a live update).
export function editorMapApplied() {
  const key = app.map ? `${app.selectedSlug}|${app.map.meta.cols}x${app.map.meta.rows}` : null;
  if (key !== edit.mapKey) {
    // A different map (or a regridded one): local edit state no longer applies.
    edit.mapKey = key;
    edit.undo = [];
    edit.redo = [];
    edit.stroke = edit.move = edit.rename = edit.road = edit.selected = null;
    if (!app.map) setEditActive(false);
    else buildPalette();
    updateHistoryButtons();
    renderSelection();
    updateToolHint();
    syncRenderModeControl();
    return;
  }
  if (!app.map) return;
  buildPalette();
  syncRenderModeControl();
  // Same map, newer server state: carry over what is still only local.
  if (edit.stroke) {
    for (const idx of edit.stroke.keys()) {
      edit.stroke.set(idx, app.map.terrain[idx]);
      app.setTerrainAt(idx, edit.terrain);
    }
  }
  if (edit.move) {
    const city = findItem(edit.move);
    if (city) { city.col = edit.move.col; city.row = edit.move.row; } else edit.move = null;
  }
  if (edit.rename) {
    const item = findItem(edit.rename);
    if (item) setLocalName(item, edit.rename.name, edit.rename.type === "road");
  }
  if (edit.selected && !selectedItem()) select(null);
  else if (!selectionEl.contains(document.activeElement)) renderSelection();
}

// Returns true when edit mode claims this press (painting, picking a
// terrain, moving a city); false lets app.js treat it as a pan or click.
export function editorPointerDown(e, h, sx, sy) {
  if (!edit.active || e.button !== 0 || edit.space) return false;
  if (edit.tool === "paint") {
    if (e.altKey) {
      if (app.inMap(h.col, h.row)) {
        setPaletteTerrain(app.map.terrain[h.row * app.map.meta.cols + h.col]);
      }
      return true;
    }
    if (!edit.terrain) return false;
    edit.stroke = new Map();
    edit.lastPaint = null;
    paintAt(h);
    app.scheduleDraw();
    return true;
  }
  if (edit.tool === "select" || edit.tool === "region") {
    // City markers retain priority in Select when a label overlaps one.
    const label = edit.tool === "select" && cityAt(sx, sy) ? null : labelAt(sx, sy);
    if (label) {
      select({ type: "region", id: label.id });
      edit.move = { type: "region", id: label.id, old: labelRecord(label), col: label.col, row: label.row,
        startCol: h.col, startRow: h.row };
      return true;
    }
    if (edit.tool === "region") return false;
    const city = cityAt(sx, sy);
    if (!city) return false;
    select({ type: "city", id: city.id });
    edit.move = { type: "city", id: city.id, old: cityRecord(city), col: city.col, row: city.row };
    return true;
  }
  return false;
}

export function editorPointerMove(h) {
  if (edit.stroke) {
    paintAt(h);
  } else if (edit.move && app.inMap(h.col, h.row)) {
    if (edit.move.type === "region") {
      const mv = edit.move, label = findLabel(mv.id);
      const col = mv.old.col + h.col - mv.startCol, row = mv.old.row + h.row - mv.startRow;
      if (label && app.inMap(col, row)) {
        label.col = mv.col = col;
        label.row = mv.row = row;
        renderSelection();
      }
      return;
    }
    const city = findCity(edit.move.id);
    if (!city) return;
    const taken = app.map.cities.some(c => c !== city && c.col === h.col && c.row === h.row);
    if (!taken && (city.col !== h.col || city.row !== h.row)) {
      city.col = edit.move.col = h.col;
      city.row = edit.move.row = h.row;
      renderSelection();
    }
  }
}

export function editorPointerUp() {
  finishStroke();
  const mv = edit.move;
  edit.move = null;
  if (mv && (mv.col !== mv.old.col || mv.row !== mv.old.row)) {
    if (mv.type === "region") {
      record({ ops: [{ op: "upsertRegionLabel", label: { ...mv.old, col: mv.col, row: mv.row } }] },
             { ops: [{ op: "upsertRegionLabel", label: mv.old }] });
      return;
    }
    record({ ops: [{ op: "upsertCity", city: { ...mv.old, col: mv.col, row: mv.row } }] },
           { ops: [{ op: "upsertCity", city: mv.old }] });
  }
}

// A click that no tool claimed on press. Returns true if it was handled.
export function editorClick(h, sx, sy) {
  if (!edit.active || edit.space) return false;
  if (edit.tool === "region") {
    if (app.inMap(h.col, h.row)) {
      const label = { id: newId("l"), name: "New Region", col: h.col, row: h.row, size: DEFAULT_LABEL_SIZE };
      if (record({ ops: [{ op: "upsertRegionLabel", label }] },
                 { ops: [{ op: "deleteRegionLabel", id: label.id }] })) {
        select({ type: "region", id: label.id });
        focusNameInput();
      }
    }
    return true;
  }
  if (edit.tool === "select") {
    const road = roadAt(sx, sy);
    select(road ? { type: "road", id: road.id } : null);
    return true;
  }
  if (edit.tool === "city") {
    const city = cityAt(sx, sy) ||
      app.map.cities.find(c => c.col === h.col && c.row === h.row);
    if (city) {
      select({ type: "city", id: city.id });
    } else if (app.inMap(h.col, h.row)) {
      addCity(h);
    }
    return true;
  }
  if (edit.tool === "road") {
    addRoadPoint(h);
    return true;
  }
  return edit.tool === "paint";
}

export function editorDoubleClick(sx, sy) {
  if (!edit.active) return;
  if (edit.tool === "region" || edit.tool === "select") {
    const label = edit.tool === "select" && cityAt(sx, sy) ? null : labelAt(sx, sy);
    if (label) {
      select({ type: "region", id: label.id });
      focusNameInput();
      return;
    }
  }
  if (edit.tool === "road") {
    finishRoad();
  } else if (edit.tool === "select" || edit.tool === "city") {
    const city = cityAt(sx, sy);
    if (city) {
      select({ type: "city", id: city.id });
      focusNameInput();
    }
  }
}

// Keyboard shortcuts. Returns true when the key was consumed.
export function editorKeyDown(e) {
  const k = e.key;
  const mod = e.ctrlKey || e.metaKey;
  if (!mod && !e.altKey && (k === "e" || k === "E")) {
    setEditActive(!edit.active);
    return true;
  }
  if (!edit.active) return false;
  if (mod && (k === "z" || k === "Z")) {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    return true;
  }
  if (mod && (k === "y" || k === "Y")) {
    e.preventDefault();
    redo();
    return true;
  }
  if (mod || e.altKey) return false;
  switch (k) {
    case "v": case "V": setTool("select"); return true;
    case "b": case "B": setTool("paint"); return true;
    case "c": case "C": setTool("city"); return true;
    case "r": case "R": setTool("road"); return true;
    case "l": case "L": setTool("region"); return true;
    case "[": setBrush(edit.brush - 1); return true;
    case "]": setBrush(edit.brush + 1); return true;
    case "Enter":
      if (edit.road) { finishRoad(); return true; }
      return false;
    case "Escape":
      if (edit.road) { cancelRoad(); return true; }
      if (edit.selected) { select(null); return true; }
      return false;
    case "Backspace":
    case "Delete":
      if (edit.road) popRoadPoint();
      else if (edit.selected) deleteSelected();
      else return false;  // e.g. a selected token: app.js handles it
      e.preventDefault();
      return true;
    case " ":
      e.preventDefault();  // also keeps a focused button from being pressed
      if (!edit.space) { edit.space = true; updateCursor(); }
      return true;
  }
  return false;
}

window.addEventListener("keyup", (e) => {
  if (e.key === " " && edit.space) {
    e.preventDefault();
    edit.space = false;
    updateCursor();
  }
});
window.addEventListener("blur", () => {
  if (edit.space) { edit.space = false; updateCursor(); }
});

// ---------------------------------------------------------------- painting

// Painting shows immediately on the local map; the whole stroke is saved
// as one edit (and one undo step) when the pointer is released.
function paintAt(h) {
  const from = edit.lastPaint || h;
  const r = edit.brush - 1;
  for (const [c, row] of app.hexLine(from.col, from.row, h.col, h.row)) {
    for (const [bc, br] of app.hexesWithin(c, row, r)) {
      const idx = br * app.map.meta.cols + bc;
      const before = app.map.terrain[idx];
      if (before === edit.terrain) continue;
      if (!edit.stroke.has(idx)) edit.stroke.set(idx, before);
      app.setTerrainAt(idx, edit.terrain);
    }
  }
  edit.lastPaint = { col: h.col, row: h.row };
  app.updateHexInfo();
}

function finishStroke() {
  const stroke = edit.stroke;
  edit.stroke = null;
  edit.lastPaint = null;
  if (!stroke || !app.map) return;
  const cols = app.map.meta.cols;
  const forward = [], inverse = [];
  for (const [idx, before] of stroke) {
    const now = app.map.terrain[idx];
    if (now === before) continue;
    const col = idx % cols, row = (idx / cols) | 0;
    forward.push({ col, row, terrain: now });
    inverse.push({ col, row, terrain: before });
  }
  if (forward.length) record({ cells: forward }, { cells: inverse });
}

// ---------------------------------------------------------------- cities

function labelAt(sx, sy) {
  app.ctx.save();
  try {
    return [...app.map.regionLabels].reverse().find(label => {
      const b = labelBounds(app.ctx, label, app.worldOf, app.view);
      return Math.abs(sx - b.x) <= b.width / 2 && Math.abs(sy - b.y) <= b.height / 2;
    });
  } finally {
    app.ctx.restore();
  }
}

function uniqueCityName(base) {
  const names = new Set(app.map.cities.map(c => c.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) {
    if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
  }
}

function addCity(h) {
  const city = {
    id: newId("c"), name: uniqueCityName("New Town"), col: h.col, row: h.row, kind: "town",
  };
  if (!record({ ops: [{ op: "upsertCity", city }] },
              { ops: [{ op: "deleteCity", id: city.id }] })) return;
  select({ type: "city", id: city.id });
  focusNameInput();
}

// Nearest city whose marker is under the pointer (screen px).
function cityAt(sx, sy) {
  const s = app.view.scale;
  let best = null, bestD = Math.max(9, s * 0.8);
  for (const c of app.map.cities) {
    const w = app.worldOf(c.col, c.row);
    const d = Math.hypot(w.x * s + app.view.offX - sx, w.y * s + app.view.offY - sy);
    if (d <= bestD) { best = c; bestD = d; }
  }
  return best;
}

// ---------------------------------------------------------------- roads

function addRoadPoint(h) {
  if (!app.inMap(h.col, h.row)) return;
  if (!edit.road) {
    select(null);
    edit.road = { path: [[h.col, h.row]], marks: [1] };
  } else {
    const path = edit.road.path;
    const last = path[path.length - 1];
    if (last[0] === h.col && last[1] === h.row) return;
    for (const cell of app.hexLine(last[0], last[1], h.col, h.row).slice(1)) {
      path.push(cell);
    }
    edit.road.marks.push(path.length);
  }
  updateToolHint();
  app.scheduleDraw();
}

function popRoadPoint() {
  const r = edit.road;
  r.marks.pop();
  if (!r.marks.length) edit.road = null;
  else r.path.length = r.marks[r.marks.length - 1];
  updateToolHint();
  app.scheduleDraw();
}

function cancelRoad() {
  edit.road = null;
  updateToolHint();
  app.scheduleDraw();
}

// Save the road being laid (needs two cells or more), then select it so it
// can be named right away.
function finishRoad() {
  const r = edit.road;
  edit.road = null;
  if (r && r.path.length >= 2 && app.map) {
    const road = { id: newId("r"), size: DEFAULT_ROAD_SIZE, path: r.path };
    if (record({ ops: [{ op: "upsertRoad", road }] },
               { ops: [{ op: "deleteRoad", id: road.id }] }) && edit.active) {
      select({ type: "road", id: road.id });
    }
  }
  updateToolHint();
  app.scheduleDraw();
}

// Nearest road centre-line under the pointer (screen px), using each road's
// own band + hatch half-width so wider roads are easy to grab and narrower
// trails don't steal clicks from neighbouring roads.
function roadAt(sx, sy) {
  const s = app.view.scale;
  const cols = app.map.meta.cols;
  const layout = buildRoadLayout(
    app.map.roads, app.map.cities, cols, app.worldOf, app.view, hw => hw + ROAD_TICK * s);
  let best = null, bestOut = Infinity, bestD = Infinity;
  for (const road of app.map.roads) {
    const hw = roadHalfWidth(road.size) * s;
    const hit = Math.max(6, hw + ROAD_TICK * s);
    const d = distanceToRoadPath(sx, sy, road.path, layout, cols);
    if (d > hit) continue;
    const out = Math.max(0, d - hw);
    if (out < bestOut || (out === bestOut && d <= bestD)) {
      best = road;
      bestOut = out;
      bestD = d;
    }
  }
  return best;
}

// ---------------------------------------------------------------- selection panel

function select(sel) {
  edit.selected = sel;
  if (sel) app.clearTokenSelection();  // one selection at a time
  renderSelection();
  app.scheduleDraw();
}

function deleteSelected() {
  const sel = edit.selected, item = selectedItem();
  if (!item) return;
  if (sel.type === "region") {
    record({ ops: [{ op: "deleteRegionLabel", id: item.id }] },
           { ops: [{ op: "upsertRegionLabel", label: labelRecord(item) }] });
  } else if (sel.type === "city") {
    record({ ops: [{ op: "deleteCity", id: item.id }] },
           { ops: [{ op: "upsertCity", city: cityRecord(item) }] });
  } else {
    record({ ops: [{ op: "deleteRoad", id: item.id }] },
           { ops: [{ op: "upsertRoad", road: roadRecord(item) }] });
  }
  select(null);
}

function focusNameInput() {
  const input = selectionEl.querySelector("input.name");
  if (input) { input.focus(); input.select(); }
}

function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
}

function setLocalName(item, name, optional) {
  if (name) item.name = name;
  else if (optional) delete item.name;
}

// Name field: renames the local copy live while typing and saves (one undo
// step) on commit. Enter commits, Esc reverts. Cities need a name; roads
// don't. The item is looked up by id at each event, since live updates
// replace the map objects underneath.
function nameField(sel, { optional, placeholder }) {
  const find = () => findItem(sel);
  const input = el("input", {
    type: "text", className: "name", value: find().name || "",
    placeholder, maxLength: MAX_NAME_LENGTH, spellcheck: false,
  });
  let startName = find().name || "";
  const preview = (name) => {
    const item = find();
    if (item) setLocalName(item, name, optional);
    app.scheduleDraw();
    app.updateHexInfo();
  };
  input.addEventListener("focus", () => { startName = (find() || {}).name || ""; });
  input.addEventListener("input", () => {
    edit.rename = { ...sel, name: input.value.trim() };
    preview(edit.rename.name);
  });
  // Commit on blur rather than change: blur fires however focus leaves
  // (Enter, a click elsewhere, the panel re-rendering), change doesn't always.
  input.addEventListener("blur", () => {
    edit.rename = null;
    const item = find();
    const name = input.value.trim();
    if (!item) return;
    if (!name && !optional) {  // a city can't go nameless: put the old one back
      input.value = startName;
      preview(startName);
      return;
    }
    input.value = name;
    if (name === startName) return;
    let saved;
    if (sel.type === "region") {
      const old = { ...labelRecord(item), name: startName };
      saved = record({ ops: [{ op: "upsertRegionLabel", label: { ...old, name } }] },
                     { ops: [{ op: "upsertRegionLabel", label: old }] });
    } else if (sel.type === "city") {
      const old = { ...cityRecord(item), name: startName };
      saved = record({ ops: [{ op: "upsertCity", city: { ...old, name } }] },
                     { ops: [{ op: "upsertCity", city: old }] });
    } else {
      const old = roadRecord({ ...item, name: startName });
      saved = record({ ops: [{ op: "upsertRoad", road: roadRecord({ ...old, name }) }] },
                     { ops: [{ op: "upsertRoad", road: old }] });
    }
    if (saved) {
      startName = name;
    } else {  // rejected (the status line says why): drop the preview
      input.value = startName;
      preview(startName);
    }
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      input.blur();
    } else if (e.key === "Escape") {
      edit.rename = null;
      input.value = startName;
      preview(startName);
      input.blur();
    }
  });
  return input;
}

function renderSelection() {
  // Blur a focused name field before removing it, so a half-typed rename
  // is saved before it disappears.
  if (selectionEl.contains(document.activeElement)) document.activeElement.blur();
  selectionEl.replaceChildren();
  const sel = edit.selected, item = selectedItem();
  if (!item) {
    selectionEl.append(el("p", { className: "muted" }, "Nothing selected."));
    return;
  }
  const del = el("button", { type: "button", className: "danger" }, "Delete");
  del.title = "Delete (Del)";
  del.addEventListener("click", deleteSelected);

  if (sel.type === "region") {
    const size = el("input", { type: "number", min: MIN_LABEL_SIZE, max: MAX_LABEL_SIZE,
      step: 1, value: item.size });
    size.addEventListener("change", () => {
      const label = findLabel(sel.id);
      if (!label) return;
      if (!record({ ops: [{ op: "upsertRegionLabel", label: { ...labelRecord(label), size: Number(size.value) } }] },
                  { ops: [{ op: "upsertRegionLabel", label: labelRecord(label) }] })) size.value = label.size;
    });
    const adjust = delta => {
      const label = findLabel(sel.id);
      if (!label) return;
      size.value = Math.max(MIN_LABEL_SIZE, Math.min(MAX_LABEL_SIZE, label.size + delta));
      size.dispatchEvent(new Event("change"));
    };
    const smaller = el("button", { type: "button", title: "Decrease text size" }, "−");
    const larger = el("button", { type: "button", title: "Increase text size" }, "+");
    smaller.setAttribute("aria-label", "Decrease text size");
    larger.setAttribute("aria-label", "Increase text size");
    smaller.addEventListener("click", () => adjust(-1));
    larger.addEventListener("click", () => adjust(1));
    selectionEl.append(
      el("div", { className: "selhead" }, "Region label"),
      el("label", { className: "field" }, "Name", nameField(sel, { optional: false, placeholder: "Region name" })),
      el("label", { className: "field" }, "Text size (px)", size),
      el("div", { className: "editActions" }, smaller, larger),
      el("p", { className: "muted" }, `(${item.col}, ${item.row}) · Drag label to move · Enter saves name; Esc reverts.`),
      del);
  } else if (sel.type === "city") {
    const kind = el("select", { title: "City size" });
    for (const [v, label] of CITY_KINDS) {
      kind.append(el("option", { value: v, selected: item.kind === v }, label));
    }
    kind.addEventListener("change", () => {
      const city = findCity(sel.id);
      if (!city) return;
      record({ ops: [{ op: "upsertCity", city: { ...cityRecord(city), kind: kind.value } }] },
             { ops: [{ op: "upsertCity", city: cityRecord(city) }] });
    });
    const id = app.map.terrain[item.row * app.map.meta.cols + item.col];
    selectionEl.append(
      el("div", { className: "selhead" }, "City"),
      el("label", { className: "field" }, "Name",
         nameField(sel, { optional: false, placeholder: "City name" })),
      el("label", { className: "field" }, "Size", kind),
      el("p", { className: "muted" }, `(${item.col}, ${item.row}) · ${app.nameOf[id] || id}`),
      del);
  } else {
    const currentSize = item.size || DEFAULT_ROAD_SIZE;
    const size = el("select", { title: "Road size" });
    for (const [v, label] of ROAD_SIZES) {
      size.append(el("option", { value: v, selected: currentSize === v }, label));
    }
    size.addEventListener("change", () => {
      const road = findRoad(sel.id);
      if (!road) return;
      record({ ops: [{ op: "upsertRoad", road: { ...roadRecord(road), size: size.value } }] },
             { ops: [{ op: "upsertRoad", road: roadRecord(road) }] });
    });
    const n = item.path.length - 1;
    selectionEl.append(
      el("div", { className: "selhead" }, "Road"),
      el("label", { className: "field" }, "Name",
         nameField(sel, { optional: true, placeholder: "Unnamed (optional)" })),
      el("label", { className: "field" }, "Size", size),
      el("p", { className: "muted" },
         `${app.fmt(n)} hex${n === 1 ? "" : "es"} · ${app.fmt(n * app.map.meta.hexMiles)} mi`),
      del);
  }
}

// ---------------------------------------------------------------- overlay

function screenOf(col, row) {
  const w = app.worldOf(col, row);
  return [w.x * app.view.scale + app.view.offX, w.y * app.view.scale + app.view.offY];
}

function strokeRoad(path, allRoads) {
  const cols = app.map.meta.cols;
  const s = app.view.scale;
  const layout = buildRoadLayout(
    allRoads || [path], app.map.cities, cols, app.worldOf, app.view, hw => hw + ROAD_TICK * s);
  traceRoadPath(app.ctx, path, layout, cols);
  app.ctx.stroke();
}

export function drawEditorOverlay() {
  if (!edit.active || !app.map) return;
  const s = app.view.scale;
  app.ctx.lineCap = "round";
  app.ctx.lineJoin = "round";

  const item = selectedItem();
  if (item && edit.selected.type === "road") {
    app.ctx.strokeStyle = "rgba(255, 215, 94, 0.35)";
    app.ctx.lineWidth = Math.max(6, (roadHalfWidth(item.size) * 2 + 0.14) * s);
    strokeRoad(item.path, app.map.roads);
    app.ctx.strokeStyle = "#ffd75e";
    app.ctx.lineWidth = 1.5;
    app.ctx.setLineDash([6, 4]);
    strokeRoad(item.path, app.map.roads);
    app.ctx.setLineDash([]);
  } else if (item && edit.selected.type === "region") {
    app.ctx.save();
    const b = labelBounds(app.ctx, item, app.worldOf, app.view);
    app.ctx.strokeStyle = "#ffd75e";
    app.ctx.lineWidth = 2;
    app.ctx.strokeRect(b.x - b.width / 2, b.y - b.height / 2, b.width, b.height);
    app.ctx.restore();
  } else if (item) {
    const [x, y] = screenOf(item.col, item.row);
    app.ctx.beginPath();
    app.ctx.arc(x, y, Math.max(8, 0.55 * s), 0, Math.PI * 2);
    app.ctx.strokeStyle = "#ffd75e";
    app.ctx.lineWidth = 2;
    app.ctx.stroke();
  }

  if (edit.road) {
    // the road so far plus a preview leg out to the hovered hex
    let path = edit.road.path;
    const last = path[path.length - 1];
    if (app.hover && app.inMap(app.hover.col, app.hover.row) &&
        (app.hover.col !== last[0] || app.hover.row !== last[1])) {
      path = path.concat(app.hexLine(last[0], last[1], app.hover.col, app.hover.row).slice(1));
    }
    app.drawRoadPaths([{ path, size: DEFAULT_ROAD_SIZE }]);
    app.ctx.strokeStyle = "#ffd75e";
    app.ctx.lineWidth = 1.5;
    app.ctx.setLineDash([5, 4]);
    strokeRoad(path);
    app.ctx.setLineDash([]);
    app.ctx.fillStyle = "#ffd75e";
    for (const m of edit.road.marks) {
      const [x, y] = screenOf(...edit.road.path[m - 1]);
      app.ctx.beginPath();
      app.ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      app.ctx.fill();
    }
  }

  if (edit.tool === "paint" && !edit.space && app.hover && edit.brush > 1) {
    const brush = new Path2D();
    for (const [c, r] of app.hexesWithin(app.hover.col, app.hover.row, edit.brush - 1)) {
      const [x, y] = screenOf(c, r);
      app.addHexPath(brush, x, y, s);
    }
    app.ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
    app.ctx.lineWidth = 1;
    app.ctx.stroke(brush);
  }
}

// ---------------------------------------------------------------- wiring

if (renderModeSelect) {
  for (const opt of RENDER_MODE_OPTIONS) {
    const o = document.createElement("option");
    o.value = opt.id;
    o.textContent = opt.label;
    renderModeSelect.appendChild(o);
  }
  renderModeSelect.addEventListener("change", () => {
    if (!app || !app.map) return;
    const prev = normalizeRenderMode(app.map.meta.renderMode);
    const next = normalizeRenderMode(renderModeSelect.value);
    if (next === prev) return;
    if (!record({ renderMode: next }, { renderMode: prev })) {
      syncRenderModeControl();
    }
  });
}

editToggle.addEventListener("change", () => setEditActive(editToggle.checked));
for (const b of editPanel.querySelectorAll("[data-tool]")) {
  b.addEventListener("click", () => setTool(b.dataset.tool));
}
brushInput.addEventListener("input", () => setBrush(Number(brushInput.value)));
undoBtn.addEventListener("click", undo);
redoBtn.addEventListener("click", redo);
exportBtn.addEventListener("click", exportMap);
