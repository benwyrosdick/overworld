import test from "node:test";
import assert from "node:assert/strict";
import { applyFeatureOps, DEFAULT_ROAD_SIZE, normalizeFeatures, ROAD_SIZES } from "../convex/features.ts";

class Element extends EventTarget {
  children = [];
  dataset = {};
  style = {};
  classList = { toggle() {} };
  constructor(tag = "div") {
    super();
    this.tagName = tag.toUpperCase();
  }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.append(child); }
  replaceChildren(...children) { this.children = children; }
  setAttribute() {}
  contains(node) { return this === node || this.children.some(c => c instanceof Element && c.contains(node)); }
  querySelectorAll() { return []; }
  querySelector(selector) {
    return this.descendants().find(c => selector === "input.name" && c.className === "name");
  }
  descendants() { return this.children.flatMap(c => c instanceof Element ? [c, ...c.descendants()] : []); }
  focus() { document.activeElement?.blur(); document.activeElement = this; this.dispatchEvent(new Event("focus")); }
  blur() { if (document.activeElement === this) { document.activeElement = null; this.dispatchEvent(new Event("blur")); } }
  select() {}
}

test("normalizeFeatures defaults missing road sizes to main and preserves valid sizes", () => {
  const normalized = normalizeFeatures([], [
    [[0, 0], [1, 0]],
    { id: "r-legacy", name: "Old Way", path: [[2, 0], [3, 0]] },
    { id: "r-trail", size: "trail", path: [[0, 1], [1, 1]] },
    { id: "r-trade", size: "trade", name: "Imperial Highway", path: [[0, 2], [1, 2]] },
  ]);
  assert.deepEqual(normalized.roads.map(r => r.size), ["main", "main", "trail", "trade"]);
  assert.equal(normalized.roads[0].id, "r0");
  assert.equal(normalized.roads[1].name, "Old Way");
});

test("applyFeatureOps validates and persists road sizes", () => {
  let state = normalizeFeatures([], []);
  state = applyFeatureOps(state.cities, state.roads, [
    { op: "upsertRoad", road: { id: "r1", path: [[0, 0], [1, 0]] } },
  ], 10, 10, state.regionLabels);
  assert.equal(state.roads[0].size, DEFAULT_ROAD_SIZE);

  for (const size of ROAD_SIZES) {
    state = applyFeatureOps(state.cities, state.roads, [
      { op: "upsertRoad", road: { id: "r1", size, name: "King's Road", path: [[0, 0], [1, 0]] } },
    ], 10, 10, state.regionLabels);
    assert.equal(state.roads[0].size, size);
    assert.equal(state.roads[0].name, "King's Road");
  }

  assert.throws(() => applyFeatureOps(state.cities, state.roads, [
    { op: "upsertRoad", road: { id: "r1", size: "autobahn", path: [[0, 0], [1, 0]] } },
  ], 10, 10, state.regionLabels), /Unknown road size/);
});

test("road editor shows Size control, saves/reloads/undoes sizes, and sizes hit targets per road", async () => {
  const elements = new Map();
  globalThis.document = {
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement(tag) { return new Element(tag); },
  };
  globalThis.window = new EventTarget();
  const editor = await import("../web/editor.js");

  const SQ3 = Math.sqrt(3);
  const worldOf = (col, row) => ({ x: SQ3 * (col + 0.5 * (row & 1)), y: 1.5 * row });
  const previewCalls = [];
  const data = {
    meta: { cols: 20, rows: 20, hexMiles: 10 },
    cities: [],
    roads: [
      { id: "r-trail", name: "Forest Path", size: "trail", path: [[2, 2], [3, 2], [4, 2]] },
      { id: "r-trade", name: "King's Highway", size: "trade", path: [[2, 3], [3, 3], [4, 3]] },
    ],
    regionLabels: [],
    terrains: [{ id: "plains", name: "Plains", color: "#fff" }],
    terrain: Array(400).fill("plains"),
    counts: { plains: 400 },
  };
  let stored = structuredClone(data);
  const host = {
    map: structuredClone(data),
    selectedSlug: "test",
    api: {},
    client: {
      mutation(_api, { ops }, { optimisticUpdate }) {
        const cache = { ...stored, terrain: JSON.stringify(stored.terrain) };
        optimisticUpdate({
          getQuery: () => cache,
          setQuery(_query, _args, value) {
            assert.deepEqual(value.roads, host.map.roads);
          },
        }, { slug: "test", ops });
        Object.assign(stored, applyFeatureOps(stored.cities, stored.roads, ops, 20, 20, stored.regionLabels));
        return Promise.resolve();
      },
    },
    canvas: new Element("canvas"),
    measureToggle: new Element("input"),
    scheduleDraw() {},
    updateHexInfo() {},
    clearTokenSelection() {},
    worldOf,
    view: { scale: 40, offX: 0, offY: 0 },
    inMap: (col, row) => col >= 0 && row >= 0 && col < 20 && row < 20,
    hexLine: (c1, r1, c2, r2) => [[c1, r1], [c2, r2]],
    fmt: n => String(n),
    drawRoadPaths(roads) { previewCalls.push(roads); },
    ctx: {
      save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {},
      stroke() {}, fill() {}, setLineDash() {}, strokeRect() {},
      measureText: text => ({ width: text.length * 10 }),
    },
  };

  editor.initEditor(host);
  editor.editorMapApplied();
  editor.setEditActive(true);
  const key = (k, opts = {}) => editor.editorKeyDown({ key: k, preventDefault() {}, ...opts });

  // Switch to Select and click the Trade route near its outer band edge (0.28 * s from centerline).
  key("v");
  const tradeCenter = worldOf(3, 3);
  const tradeX = tradeCenter.x * host.view.scale;
  const tradeY = tradeCenter.y * host.view.scale;
  assert.equal(editor.editorClick({ col: 3, row: 3 }, tradeX, tradeY + 0.28 * host.view.scale), true);

  const selectEl = elements.get("selection").descendants().find(e => e.tagName === "SELECT");
  assert.ok(selectEl, "Size select should be rendered for selected road");
  assert.deepEqual(
    selectEl.children.map(o => [o.value, o.children[0]]),
    [
      ["trail", "Trail"],
      ["secondary", "Secondary road"],
      ["main", "Main road"],
      ["trade", "Trade route (highway)"],
    ],
  );
  assert.equal(selectEl.children.find(o => o.selected).value, "trade");

  // Change size to secondary -> saves immediately and survives reload.
  selectEl.value = "secondary";
  selectEl.dispatchEvent(new Event("change"));
  assert.equal(stored.roads.find(r => r.id === "r-trade").size, "secondary");

  host.map = structuredClone(stored);
  editor.editorMapApplied();
  assert.equal(host.map.roads.find(r => r.id === "r-trade").size, "secondary");

  // Renaming preserves size.
  const nameInput = elements.get("selection").querySelector("input.name");
  nameInput.focus();
  nameInput.value = "Old King's Road";
  nameInput.dispatchEvent(new Event("input"));
  nameInput.blur();
  assert.equal(stored.roads.find(r => r.id === "r-trade").name, "Old King's Road");
  assert.equal(stored.roads.find(r => r.id === "r-trade").size, "secondary");

  // Undo rename, then undo size change -> back to trade.
  key("z", { ctrlKey: true });
  assert.equal(stored.roads.find(r => r.id === "r-trade").name, "King's Highway");
  key("z", { ctrlKey: true });
  assert.equal(stored.roads.find(r => r.id === "r-trade").size, "trade");

  // Clicking 0.20 * s away from the Trail (outside its 0.125 * s band+hatch) must NOT select the Trail.
  const trailCenter = worldOf(3, 2);
  const trailX = trailCenter.x * host.view.scale;
  const trailY = trailCenter.y * host.view.scale;
  editor.editorClick({ col: 3, row: 2 }, trailX, trailY - 0.20 * host.view.scale);
  assert.equal(elements.get("selection").descendants().find(e => e.tagName === "SELECT"), undefined);

  // Clicking on the Trail's centerline selects it.
  editor.editorClick({ col: 3, row: 2 }, trailX, trailY);
  const trailSelect = elements.get("selection").descendants().find(e => e.tagName === "SELECT");
  assert.ok(trailSelect);
  assert.equal(trailSelect.children.find(o => o.selected).value, "trail");

  // Laying a new road previews and saves as Main road.
  key("r");
  editor.editorClick({ col: 5, row: 5 }, 0, 0);
  editor.editorClick({ col: 6, row: 5 }, 0, 0);
  editor.drawEditorOverlay();
  assert.equal(previewCalls.length, 1);
  assert.equal(previewCalls[0][0].size, "main");
  key("Enter");
  const created = stored.roads[stored.roads.length - 1];
  assert.equal(created.size, "main");
});
