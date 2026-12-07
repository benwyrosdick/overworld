import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import {
  MIN_MAP_SEED, MAX_MAP_SEED, randomMapSeed, validateNewMap, mapSlug,
} from "../convex/newMap.ts";

// Bundle just as Convex does, then exercise the real mutation handlers against
// a small indexed store. Transaction-conflict retries belong to Convex itself.
const bundle = await build({ entryPoints: ["convex/maps.ts"], bundle: true,
  write: false, platform: "node", format: "esm" });
const maps = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);
function store() {
  const docs = [];
  return { docs, db: {
    query(table) {
      assert.equal(table, "maps"); // Creation must never insert or edit tokens.
      return {
        collect: async () => structuredClone(docs),
        withIndex(index, select) {
          assert.equal(index, "by_slug");
          let slug;
          select({ eq(key, value) { assert.equal(key, "slug"); slug = value; } });
          return { unique: async () => structuredClone(docs.find(d => d.slug === slug) ?? null) };
        },
      };
    },
    async insert(table, value) {
      assert.equal(table, "maps");
      const _id = String(docs.length);
      docs.push(structuredClone({ ...value, _id }));
      return _id;
    },
    async patch(id, value) { Object.assign(docs.find(d => d._id === id), structuredClone(value)); },
    async replace(id, value) { docs[docs.findIndex(d => d._id === id)] = structuredClone({ ...value, _id: id }); },
  } };
}

test("creation preserves collisions, stores seed, fills exact dimensions, and supports editing/import", async () => {
  const ctx = store();
  const cases = [
    [120, 90, 1],
    [140, 100, 482910337],
    [160, 110, 999_999_999],
    [10, 10, 42],
    [200, 150, 77777777],
  ];
  for (const [cols, rows, seed] of cases) {
    const before = structuredClone(ctx.docs);
    const slug = await maps.create._handler(ctx, { name: " Sunken Isles ", cols, rows, seed });
    assert.equal(slug, before.length ? `sunken-isles-${before.length + 1}` : "sunken-isles");
    assert.deepEqual(ctx.docs.slice(0, -1), before);
    const data = await maps.get._handler(ctx, { slug });
    assert.equal(data.meta.name, "Sunken Isles");
    assert.equal(data.meta.slug, slug);
    assert.equal(data.meta.seed, seed);
    assert.equal(data.meta.generator, "editor");
    assert.equal(data.meta.layout, "odd-r pointy-top");
    assert.equal(data.meta.hexMiles, 10);
    assert.ok(Number.isFinite(Date.parse(data.meta.generated)));
    assert.deepEqual(JSON.parse(data.terrain), Array(cols * rows).fill("ocean_deep"));
    assert.deepEqual([data.cities, data.roads, data.regionLabels], [[], [], []]);
    const palette = JSON.parse(readFileSync("maps/pangaea-prime.json")).terrains;
    assert.deepEqual(data.terrains, palette);
    assert.deepEqual(data.counts, Object.fromEntries(palette.map(t => [t.id, t.id === "ocean_deep" ? cols * rows : 0])));
    assert.ok(Buffer.byteLength(JSON.stringify(data)) < 600_000);
    for (const terrain of palette) {
      await maps.setTerrain._handler(ctx, { slug, cells: [{ col: 0, row: 0, terrain: terrain.id }] });
    }
    // Export's unpacked terrain, then the Open/import packing path.
    const edited = await maps.get._handler(ctx, { slug });
    const exported = JSON.parse(JSON.stringify({ ...edited, terrain: JSON.parse(edited.terrain) }));
    assert.equal(exported.meta.seed, seed);
    await maps.put._handler(ctx, { slug, data: { ...exported, terrain: JSON.stringify(exported.terrain) } });
    assert.deepEqual(await maps.get._handler(ctx, { slug }), edited);
  }
  assert.equal((await maps.list._handler(ctx, {})).length, 5);
});

test("existing maps keep their stored seeds through put/get round-trip", async () => {
  const ctx = store();
  const sample = JSON.parse(readFileSync("maps/pangaea-prime.json", "utf8"));
  const originalSeed = sample.meta.seed;
  await maps.put._handler(ctx, {
    slug: "pangaea-prime",
    data: { ...sample, terrain: JSON.stringify(sample.terrain) },
  });
  const stored = await maps.get._handler(ctx, { slug: "pangaea-prime" });
  assert.equal(stored.meta.seed, originalSeed);
  // Legacy editor map with seed 0 also round-trips untouched.
  const legacy = { ...sample, meta: { ...sample.meta, seed: 0 }, terrain: JSON.stringify(sample.terrain) };
  await maps.put._handler(ctx, { slug: "legacy-zero", data: legacy });
  assert.equal((await maps.get._handler(ctx, { slug: "legacy-zero" })).meta.seed, 0);
});

test("invalid names, dimensions, and seeds are rejected before any write", async () => {
  const ctx = store();
  for (const args of [
    { name: "" }, { name: "   " }, { name: "a".repeat(81) },
    ...[9, 201, 10.5, NaN, Infinity].map(cols => ({ cols })),
    ...[9, 151, 10.5, NaN, Infinity].map(rows => ({ rows })),
    ...[undefined, null, "", 0, -1, -999, 1.5, 1_000_000_000, NaN, Infinity, -Infinity].map(seed => ({ seed })),
  ]) {
    const input = { name: "Map", cols: 140, rows: 100, seed: 482910337, ...args };
    assert.throws(() => validateNewMap(input.name, input.cols, input.rows, input.seed), /name|Width|Height|Seed/);
    await assert.rejects(maps.create._handler(ctx, input), /name|Width|Height|Seed/);
    assert.equal(ctx.docs.length, 0);
  }
  assert.equal(mapSlug(" Hello, World! "), "hello-world");
  assert.equal(mapSlug("!!!"), "map");
});

test("randomMapSeed draws whole numbers from 1 through 999,999,999", () => {
  assert.equal(randomMapSeed(() => 0), MIN_MAP_SEED);
  assert.equal(randomMapSeed(() => 1 - Number.EPSILON), MAX_MAP_SEED);
  for (let i = 0; i < 200; i++) {
    const seed = randomMapSeed();
    assert.ok(Number.isInteger(seed) && seed >= MIN_MAP_SEED && seed <= MAX_MAP_SEED, `bad seed ${seed}`);
  }
});

test("new map dialog pre-fills seed, supports re-roll and manual edits, and rejects invalid seeds", async () => {
  class El extends EventTarget {
    value = "";
    textContent = "";
    disabled = false;
    children = [];
    get valueAsNumber() {
      if (this.value === "" || !/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(this.value.trim())) return NaN;
      return Number(this.value);
    }
    append(...nodes) { this.children.push(...nodes); }
  }
  const elements = new Map();
  const byId = id => {
    if (!elements.has(id)) elements.set(id, new El());
    return elements.get(id);
  };
  const dialog = byId("newMapDialog");
  dialog.open = false;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };

  const form = byId("newMapForm");
  const nameEl = byId("newMapName");
  const colsEl = byId("newMapCols");
  const rowsEl = byId("newMapRows");
  const seedEl = byId("newMapSeed");
  const rerollBtn = byId("rerollSeed");
  const errorEl = byId("newMapError");
  const sizeRadio = { value: "1" };
  form.elements = [nameEl, colsEl, rowsEl, seedEl, rerollBtn];
  form.elements.size = sizeRadio;
  form.reset = () => {
    nameEl.value = "";
    sizeRadio.value = "1";
    colsEl.value = "140";
    rowsEl.value = "100";
    seedEl.value = "";
  };

  const prevDoc = globalThis.document;
  globalThis.document = {
    getElementById: byId,
    createElement: () => new El(),
  };
  try {
    const { initNewMap } = await import("../web/new-map.js");
    const created = [];
    initNewMap(async args => { created.push(args); }, err => err.message);

    // Opening fills a valid seed.
    byId("newMap").dispatchEvent(new Event("click"));
    assert.equal(dialog.open, true);
    const firstSeed = Number(seedEl.value);
    assert.ok(Number.isInteger(firstSeed) && firstSeed >= MIN_MAP_SEED && firstSeed <= MAX_MAP_SEED);

    // Re-roll replaces only the seed, leaving name and size unchanged.
    nameEl.value = "Sunken Isles";
    sizeRadio.value = "2";
    byId("newMapSizes").dispatchEvent(new Event("change"));
    rerollBtn.dispatchEvent(new Event("click"));
    const rerolled = Number(seedEl.value);
    assert.ok(Number.isInteger(rerolled) && rerolled >= MIN_MAP_SEED && rerolled <= MAX_MAP_SEED);
    assert.equal(nameEl.value, "Sunken Isles");
    assert.equal(sizeRadio.value, "2");

    // Invalid seeds are rejected in the form with a clear message and no create call.
    for (const bad of ["", "0", "-5", "12.5", "1000000000"]) {
      seedEl.value = bad;
      const ev = new Event("submit", { cancelable: true });
      form.dispatchEvent(ev);
      await Promise.resolve();
      assert.match(errorEl.textContent, /Seed must be a whole number from 1 to 999,999,999/);
      assert.equal(created.length, 0);
    }

    // Typing a valid seed submits that exact seed.
    seedEl.value = "482910337";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(created, [{ name: "Sunken Isles", cols: 160, rows: 110, seed: 482910337 }]);
    assert.equal(dialog.open, false);

    // Opening again draws a fresh valid seed (not stuck on the typed value).
    byId("newMap").dispatchEvent(new Event("click"));
    const reopenedSeed = Number(seedEl.value);
    assert.ok(Number.isInteger(reopenedSeed) && reopenedSeed >= MIN_MAP_SEED && reopenedSeed <= MAX_MAP_SEED);
    assert.notEqual(reopenedSeed, 482910337);
  } finally {
    globalThis.document = prevDoc;
  }
});
