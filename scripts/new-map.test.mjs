import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { validateNewMap, mapSlug } from "../convex/newMap.ts";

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

test("creation preserves collisions, fills exact dimensions, and supports editing/import", async () => {
  const ctx = store();
  for (const [cols, rows] of [[120, 90], [140, 100], [160, 110], [10, 10], [200, 150]]) {
    const before = structuredClone(ctx.docs);
    const slug = await maps.create._handler(ctx, { name: " Sunken Isles ", cols, rows });
    assert.equal(slug, before.length ? `sunken-isles-${before.length + 1}` : "sunken-isles");
    assert.deepEqual(ctx.docs.slice(0, -1), before);
    const data = await maps.get._handler(ctx, { slug });
    assert.equal(data.meta.name, "Sunken Isles");
    assert.equal(data.meta.slug, slug);
    assert.equal(data.meta.seed, 0);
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
    await maps.put._handler(ctx, { slug, data: { ...exported, terrain: JSON.stringify(exported.terrain) } });
    assert.deepEqual(await maps.get._handler(ctx, { slug }), edited);
  }
  assert.equal((await maps.list._handler(ctx, {})).length, 5);
});

test("invalid names and dimensions are rejected before any write", async () => {
  const ctx = store();
  for (const args of [
    { name: "" }, { name: "   " }, { name: "a".repeat(81) },
    ...[9, 201, 10.5, NaN, Infinity].map(cols => ({ cols })),
    ...[9, 151, 10.5, NaN, Infinity].map(rows => ({ rows })),
  ]) {
    const input = { name: "Map", cols: 140, rows: 100, ...args };
    assert.throws(() => validateNewMap(input.name, input.cols, input.rows), /name|Width|Height/);
    await assert.rejects(maps.create._handler(ctx, input), /name|Width|Height/);
    assert.equal(ctx.docs.length, 0);
  }
  assert.equal(mapSlug(" Hello, World! "), "hello-world");
  assert.equal(mapSlug("!!!"), "map");
});
