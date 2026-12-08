import { queryGeneric as query, mutationGeneric as mutation } from "convex/server";
import { v } from "convex/values";
import { mapData, city, road, regionLabel } from "./schema";
import {
  normalizeFeatures, applyFeatureOps, RENDER_MODES, normalizeRenderMode,
} from "./features";
import terrains from "./terrains.json";
import { validateNewMap, mapSlug } from "./newMap";

export const create = mutation({
  args: { name: v.string(), cols: v.number(), rows: v.number(), seed: v.number() },
  handler: async (ctx, { name, cols, rows, seed }) => {
    name = validateNewMap(name, cols, rows, seed);
    const base = mapSlug(name);
    let slug = base;
    // Indexed reads and insert share a transaction: concurrent creators retry
    // rather than ever replacing a map (unlike the import-only put mutation).
    for (let n = 2; await ctx.db.query("maps")
      .withIndex("by_slug", q => q.eq("slug", slug)).unique(); n++) {
      slug = `${base}-${n}`;
    }
    await ctx.db.insert("maps", {
      slug,
      data: {
        meta: { name, slug, cols, rows, seed, hexMiles: 10,
          layout: "odd-r pointy-top", generator: "editor", generated: new Date().toISOString() },
        terrains,
        counts: Object.fromEntries(terrains.map(t => [t.id, t.id === "ocean_deep" ? cols * rows : 0])),
        terrain: JSON.stringify(Array(cols * rows).fill("ocean_deep")),
        cities: [], roads: [], regionLabels: [],
      },
    });
    return slug;
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => (await ctx.db.query("maps").collect()).map(m => ({
    slug: m.slug, name: m.data.meta.name,
  })),
});

// Cities and roads always come back with ids and roads as {id, name?, size, path},
// whatever shape they are stored in, so clients can address them.
export const get = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const data = (await ctx.db.query("maps").withIndex("by_slug", q => q.eq("slug", slug)).unique())?.data;
    return data ? {
      ...data,
      meta: { ...data.meta, renderMode: normalizeRenderMode(data.meta.renderMode) },
      ...normalizeFeatures(data.cities, data.roads, data.regionLabels),
    } : null;
  },
});

export const put = mutation({
  args: { slug: v.string(), data: mapData },
  handler: async (ctx, { slug, data }) => {
    const { cols, rows } = data.meta;
    const terrain = JSON.parse(data.terrain);
    if (!slug || !Number.isInteger(cols) || !Number.isInteger(rows) ||
        cols < 1 || rows < 1 || !Array.isArray(terrain) || terrain.length !== cols * rows) {
      throw new Error("Invalid map dimensions or slug");
    }
    const ids = new Set(data.terrains.map(t => t.id));
    const counts: Record<string, number> = Object.fromEntries([...ids].map(id => [id, 0]));
    for (const id of terrain) {
      if (!ids.has(id)) throw new Error(`Unknown terrain: ${id}`);
      counts[id]++;
    }
    data.counts = counts;
    data.meta.slug = slug;
    if (data.meta.renderMode !== undefined &&
        !(RENDER_MODES as readonly string[]).includes(data.meta.renderMode)) {
      throw new Error(`Unknown render mode: ${data.meta.renderMode}`);
    }
    data.meta.renderMode = normalizeRenderMode(data.meta.renderMode);
    // Store cities and roads with ids so edits can address them.
    Object.assign(data, normalizeFeatures(data.cities, data.roads, data.regionLabels));
    // Imports use the same label validation as interactive edits.
    data.regionLabels = applyFeatureOps([], [], (data.regionLabels || []).map(label =>
      ({ op: "upsertRegionLabel" as const, label })), cols, rows).regionLabels;
    const old = await ctx.db.query("maps").withIndex("by_slug", q => q.eq("slug", slug)).unique();
    if (old) {
      await ctx.db.replace(old._id, { slug, data });
      return old._id;
    }
    return await ctx.db.insert("maps", { slug, data });
  },
});

// Patch current server state atomically rather than overwriting a stale map.
export const setTerrain = mutation({
  args: {
    slug: v.string(),
    cells: v.array(v.object({ col: v.number(), row: v.number(), terrain: v.string() })),
  },
  handler: async (ctx, { slug, cells }) => {
    const doc = await ctx.db.query("maps").withIndex("by_slug", q => q.eq("slug", slug)).unique();
    if (!doc) throw new Error("Map not found");
    const data = doc.data;
    const terrain = JSON.parse(data.terrain);
    const ids = new Set(data.terrains.map((t: { id: string }) => t.id));
    for (const cell of cells) {
      if (!Number.isInteger(cell.col) || !Number.isInteger(cell.row) ||
          cell.col < 0 || cell.col >= data.meta.cols ||
          cell.row < 0 || cell.row >= data.meta.rows || !ids.has(cell.terrain)) {
        throw new Error("Invalid terrain cell");
      }
      const i = cell.row * data.meta.cols + cell.col;
      data.counts[terrain[i]]--;
      terrain[i] = cell.terrain;
      data.counts[cell.terrain]++;
    }
    data.terrain = JSON.stringify(terrain);
    await ctx.db.patch(doc._id, { data });
  },
});

const featureOp = v.union(
  v.object({ op: v.literal("upsertRegionLabel"), label: regionLabel }),
  v.object({ op: v.literal("deleteRegionLabel"), id: v.string() }),
  v.object({ op: v.literal("upsertCity"), city }),
  v.object({ op: v.literal("deleteCity"), id: v.string() }),
  v.object({ op: v.literal("upsertRoad"), road }),
  v.object({ op: v.literal("deleteRoad"), id: v.string() }),
);

// Add, change or delete cities and roads by id against current server state
// (like setTerrain, never by overwriting the whole map), so concurrent edits
// to different features don't clobber each other.
export const editFeatures = mutation({
  args: { slug: v.string(), ops: v.array(featureOp) },
  handler: async (ctx, { slug, ops }) => {
    const doc = await ctx.db.query("maps").withIndex("by_slug", q => q.eq("slug", slug)).unique();
    if (!doc) throw new Error("Map not found");
    const { cities, roads, regionLabels } = normalizeFeatures(doc.data.cities, doc.data.roads, doc.data.regionLabels);
    const next = applyFeatureOps(cities, roads, ops, doc.data.meta.cols, doc.data.meta.rows, regionLabels);
    await ctx.db.patch(doc._id, { data: { ...doc.data, ...next } });
  },
});

export const setRenderMode = mutation({
  args: { slug: v.string(), renderMode: v.string() },
  handler: async (ctx, { slug, renderMode }) => {
    if (!(RENDER_MODES as readonly string[]).includes(renderMode)) {
      throw new Error(`Unknown render mode: ${renderMode}`);
    }
    const doc = await ctx.db.query("maps").withIndex("by_slug", q => q.eq("slug", slug)).unique();
    if (!doc) throw new Error("Map not found");
    await ctx.db.patch(doc._id, {
      data: { ...doc.data, meta: { ...doc.data.meta, renderMode } },
    });
  },
});
