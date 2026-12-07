import test from "node:test";
import assert from "node:assert/strict";
import { applyFeatureOps, normalizeFeatures } from "../convex/features.ts";
import { drawRegionLabels, labelBounds } from "../web/region-labels.js";

const label = { id: "mountains", name: "Ashen Mountains", col: 3, row: 4, size: 24 };
const apply = (state, ops) => applyFeatureOps(state.cities, state.roads, ops, 20, 20, state.regionLabels);

test("legacy maps accept independent region edits and retain city and road naming", () => {
  const legacy = normalizeFeatures(
    [{ name: "Town", col: 1, row: 1, kind: "town" }], [[[0, 0], [1, 1]]]);
  assert.deepEqual(legacy.regionLabels, []);
  let state = apply(legacy, [
    { op: "upsertRegionLabel", label },
    { op: "upsertRegionLabel", label: { ...label, id: "forest", name: "Whispering Forest", col: 8 } },
  ]);
  state = apply(state, [{ op: "upsertRegionLabel", label: { ...label, name: "New Mountains", col: 6, row: 7, size: 32 } }]);
  const reloaded = JSON.parse(JSON.stringify(state));
  state = normalizeFeatures(reloaded.cities, reloaded.roads, reloaded.regionLabels);
  assert.deepEqual(state.regionLabels[0], { ...label, name: "New Mountains", col: 6, row: 7, size: 32 });
  assert.equal(state.regionLabels[1].size, 24);
  state = apply(state, [{ op: "upsertRegionLabel", label }]); // inverse / undo
  assert.deepEqual(state.regionLabels[0], label);
  state = apply(state, [
    { op: "upsertCity", city: { ...state.cities[0], name: "Renamed Town" } },
    { op: "upsertRoad", road: { ...state.roads[0], name: "Old Road" } },
  ]);
  assert.equal(state.cities[0].name, "Renamed Town");
  assert.equal(state.roads[0].name, "Old Road");
  assert.equal(state.regionLabels.length, 2);
  state = apply(state, [{ op: "deleteRegionLabel", id: label.id }]);
  assert.equal(state.regionLabels.length, 1);
  assert.equal(legacy.cities[0].name, "Town");
});

test("reject invalid labels atomically, including size and map bounds", () => {
  const state = normalizeFeatures([], []);
  for (const invalid of [
    { name: " " }, { name: "a".repeat(81) }, { col: -1 }, { row: 20 },
    { col: 0.5 }, { size: 0 }, { size: 73 }, { size: 12.5 }, { size: NaN }, { size: Infinity },
  ]) {
    assert.throws(() => apply(state, [
      { op: "upsertRegionLabel", label },
      { op: "upsertRegionLabel", label: { ...label, ...invalid } },
    ]));
    assert.deepEqual(state.regionLabels, []);
  }
});

test("render and hit-test share map anchoring while text size stays in CSS pixels", () => {
  const calls = [];
  const ctx = {
    save() {}, restore() {},
    measureText(text) { return { width: text.length * parseFloat(this.font) / 2 }; },
    strokeText(...args) { calls.push(args); }, fillText() {},
  };
  const worldOf = (col, row) => ({ x: col * 2, y: row * 1.5 });
  const first = { scale: 2, offX: 10, offY: 20 };
  const second = { scale: 7, offX: -30, offY: 50 };
  const a = labelBounds(ctx, label, worldOf, first);
  const b = labelBounds(ctx, label, worldOf, second);
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  assert.deepEqual([b.x, b.y], [12, 92]);
  drawRegionLabels(ctx, [label], worldOf, second);
  assert.deepEqual(calls, [[label.name, b.x, b.y]]);
  assert.ok(labelBounds(ctx, { ...label, size: 32 }, worldOf, second).width > b.width);
});
