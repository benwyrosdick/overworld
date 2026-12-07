import test from "node:test";
import assert from "node:assert/strict";
import { applyFeatureOps, normalizeFeatures } from "../convex/features.ts";
import { drawRegionLabels, labelBounds, labelFontSize, textZoomFactor } from "../web/region-labels.js";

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

test("render and hit-test share map anchoring while text scales with zoom", () => {
  const calls = [];
  const ctx = {
    save() {}, restore() {}, font: "",
    measureText(text) { return { width: text.length * parseFloat(this.font) / 2 }; },
    strokeText(...args) { calls.push(args); }, fillText() {},
  };
  const worldOf = (col, row) => ({ x: col * 2, y: row * 1.5 });
  const viewAt = (scale, offX = 0, offY = 0) => ({ scale, offX, offY });
  // At the reference zoom the drawn size is the saved size, so maps saved
  // before scaling look the same there; zooming in grows the text, zooming
  // out shrinks it only down to the saved size.
  assert.equal(textZoomFactor(viewAt(8)), 1);
  assert.equal(labelFontSize(label, viewAt(2)), 24);
  assert.equal(labelFontSize(label, viewAt(8)), 24);
  assert.equal(labelFontSize(label, viewAt(16)), 48);
  assert.equal(labelFontSize(label, viewAt(80)), 60); // clamped at max factor
  // A label saved larger than another draws larger at every zoom.
  for (const scale of [1, 4, 8, 16, 80]) {
    assert.ok(labelFontSize({ ...label, size: 32 }, viewAt(scale)) >
              labelFontSize(label, viewAt(scale)));
  }
  // Hit-test bounds follow the drawn font, and the anchor stays the hex
  // centre on screen whatever the text size.
  const small = labelBounds(ctx, label, worldOf, viewAt(8, -30, 50));
  const large = labelBounds(ctx, label, worldOf, viewAt(40, -30, 50));
  assert.ok(large.width > small.width);
  assert.ok(large.height > small.height);
  assert.deepEqual([small.x, small.y], [18, 98]);
  assert.deepEqual([large.x, large.y], [210, 290]); // 6 * 40 - 30, 6 * 40 + 50
  drawRegionLabels(ctx, [label], worldOf, viewAt(7, -30, 50));
  assert.deepEqual(calls, [[label.name, 12, 92]]);
});
