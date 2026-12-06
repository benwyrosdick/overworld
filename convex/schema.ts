import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const mapData = v.object({
  meta: v.object({
    name: v.string(), slug: v.union(v.string(), v.null()),
    seed: v.number(), generated: v.string(),
    cols: v.number(), rows: v.number(), hexMiles: v.number(),
    layout: v.string(), generator: v.string(),
  }),
  terrains: v.array(v.object({
    id: v.string(), name: v.string(), color: v.string(), texture: v.string(),
  })),
  counts: v.record(v.string(), v.number()),
  // Packed JSON avoids Convex's 8192-element array limit for large grids.
  terrain: v.string(),
  cities: v.array(v.object({
    name: v.string(), col: v.number(), row: v.number(), kind: v.string(),
  })),
  roads: v.array(v.array(v.array(v.number()))),
});

export default defineSchema({
  maps: defineTable({
    slug: v.string(),
    data: mapData,
  }).index("by_slug", ["slug"]),
  // Player/party markers. Kept out of the map document so moving a token
  // doesn't rewrite the whole map or race map-editing mutations.
  tokens: defineTable({
    slug: v.string(),
    name: v.string(),
    col: v.number(),
    row: v.number(),
  }).index("by_slug", ["slug"]),
});
