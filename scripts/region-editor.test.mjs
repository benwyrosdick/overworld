import test from "node:test";
import assert from "node:assert/strict";
import { applyFeatureOps } from "../convex/features.ts";

// Minimal DOM for exercising the real editor's event handlers without a server.
class Element extends EventTarget {
  children = [];
  dataset = {};
  style = {};
  classList = { toggle() {} };
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.append(child); }
  replaceChildren(...children) { this.children = children; }
  setAttribute() {}
  contains(node) { return this === node || this.children.some(c => c instanceof Element && c.contains(node)); }
  querySelectorAll() { return []; }
  querySelector(selector) {
    return this.children.flatMap(c => c instanceof Element ? [c, ...c.descendants()] : [])
      .find(c => selector === "input.name" && c.className === "name");
  }
  descendants() { return this.children.flatMap(c => c instanceof Element ? [c, ...c.descendants()] : []); }
  focus() { document.activeElement?.blur(); document.activeElement = this; this.dispatchEvent(new Event("focus")); }
  blur() { if (document.activeElement === this) { document.activeElement = null; this.dispatchEvent(new Event("blur")); } }
  select() {}
}

test("region editor respects mode, autosaves, renames, resizes, drags and undoes", async () => {
  const elements = new Map();
  globalThis.document = {
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement() { return new Element(); },
  };
  globalThis.window = new EventTarget();
  const editor = await import("../web/editor.js");
  const data = {
    meta: { cols: 30, rows: 30 }, cities: [], roads: [], regionLabels: [],
    terrains: [{ id: "plains", name: "Plains", color: "#fff" }],
    terrain: Array(900).fill("plains"), counts: { plains: 900 },
  };
  let stored = structuredClone(data);
  const host = {
    map: structuredClone(data), selectedSlug: "test", api: {},
    client: { mutation(_api, { ops }, { optimisticUpdate }) {
      const cache = { ...stored, terrain: JSON.stringify(stored.terrain) };
      optimisticUpdate({
        getQuery: () => cache,
        setQuery(_query, _args, value) {
          assert.deepEqual(value.regionLabels, host.map.regionLabels);
        },
      }, { slug: "test", ops });
      Object.assign(stored, applyFeatureOps(stored.cities, stored.roads, ops, 30, 30, stored.regionLabels));
      return Promise.resolve();
    } },
    canvas: new Element(), measureToggle: new Element(),
    scheduleDraw() {}, updateHexInfo() {}, clearTokenSelection() {},
    worldOf: (col, row) => ({ x: col * 2, y: row * 2 }),
    view: { scale: 10, offX: 0, offY: 0 },
    inMap: (col, row) => col >= 0 && row >= 0 && col < 30 && row < 30,
    ctx: { save() {}, restore() {}, measureText: text => ({ width: text.length * 12 }) },
  };
  editor.initEditor(host);
  editor.editorMapApplied();
  const key = (key, options = {}) => editor.editorKeyDown({ key, preventDefault() {}, ...options });
  assert.equal(editor.editorClick({ col: 3, row: 4 }, 60, 80), false);
  editor.setEditActive(true);
  key("l");
  editor.editorClick({ col: 3, row: 4 }, 60, 80);
  const name = elements.get("selection").querySelector("input.name");
  name.value = "Ashen Mountains";
  name.dispatchEvent(new Event("input"));
  name.blur();
  assert.equal(stored.regionLabels[0].name, "Ashen Mountains");
  editor.editorClick({ col: 20, row: 20 }, 400, 400);
  document.activeElement.blur();
  const secondId = stored.regionLabels[1].id;
  const button = title => elements.get("selection").descendants().find(e => e.title === title);
  button("Increase text size").dispatchEvent(new Event("click"));
  assert.deepEqual(stored.regionLabels.map(l => l.size), [24, 25]);
  button("Decrease text size").dispatchEvent(new Event("click"));
  assert.deepEqual(stored.regionLabels.map(l => l.size), [24, 24]);
  // A hit away from the label's center should preserve the grab offset.
  assert.equal(editor.editorPointerDown({ button: 0 }, { col: 21, row: 20 }, 420, 400), true);
  editor.editorPointerMove({ col: 23, row: 22 });
  editor.editorPointerUp();
  assert.deepEqual([stored.regionLabels[1].col, stored.regionLabels[1].row], [22, 22]);
  key("z", { ctrlKey: true });
  assert.deepEqual([stored.regionLabels[1].col, stored.regionLabels[1].row], [20, 20]);
  key("Delete");
  assert.equal(stored.regionLabels.length, 1);
  key("z", { ctrlKey: true });
  assert.equal(stored.regionLabels[1].id, secondId);
  host.map = JSON.parse(JSON.stringify(stored));
  editor.editorMapApplied();
  assert.equal(host.map.regionLabels[0].name, "Ashen Mountains");
  editor.setEditActive(false);
  assert.equal(editor.editorPointerDown({ button: 0 }, { col: 3, row: 4 }, 60, 80), false);
  assert.equal(editor.editorClick({ col: 2, row: 2 }, 40, 40), false);
  assert.equal(stored.regionLabels.length, 2);
  // A newly created map must discard the previous map's history and switch
  // from Region back to Paint, even when the old editor was already active.
  editor.setEditActive(true);
  host.selectedSlug = "new-ocean-map";
  host.map = {
    ...structuredClone(data), cities: [], roads: [], regionLabels: [],
    terrain: Array(900).fill("ocean_deep"),
  };
  editor.editorMapApplied();
  editor.startNewMapEditing();
  assert.equal(editor.editorPainting(), true);
  assert.equal(elements.get("undoBtn").disabled, true);
  assert.equal(elements.get("redoBtn").disabled, true);
  assert.equal(elements.get("editToggle").checked, true);
  assert.equal(elements.get("editPanel").hidden, false);
});
