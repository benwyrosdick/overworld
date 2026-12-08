import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const city = v.object({
  id: v.string(), name: v.string(), col: v.number(), row: v.number(), kind: v.string(),
});
const roadPath = v.array(v.array(v.number()));
export const road = v.object({
  id: v.string(),
  name: v.optional(v.string()),
  size: v.optional(v.string()),
  path: roadPath,
});
export const regionLabel = v.object({
  id: v.string(), name: v.string(), col: v.number(), row: v.number(), size: v.number(),
});

export const mapData = v.object({
  meta: v.object({
    name: v.string(), slug: v.union(v.string(), v.null()),
    seed: v.number(), generated: v.string(),
    cols: v.number(), rows: v.number(), hexMiles: v.number(),
    layout: v.string(), generator: v.string(),
    renderMode: v.optional(v.string()),
  }),
  terrains: v.array(v.object({
    id: v.string(), name: v.string(), color: v.string(), texture: v.string(),
  })),
  counts: v.record(v.string(), v.number()),
  // Packed JSON avoids Convex's 8192-element array limit for large grids.
  terrain: v.string(),
  // Optional for maps created before region naming.
  regionLabels: v.optional(v.array(regionLabel)),
  // Ids are optional for maps stored before editing existed; normalizeFeatures
  // derives them and the first edit persists them.
  cities: v.array(v.object({
    id: v.optional(v.string()),
    name: v.string(), col: v.number(), row: v.number(), kind: v.string(),
  })),
  // Older maps store a road as its bare cell list; edits write objects.
  roads: v.array(v.union(roadPath, v.object({
    id: v.optional(v.string()), name: v.optional(v.string()), size: v.optional(v.string()), path: roadPath,
  }))),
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
    // A TOKEN_COLORS hex. Optional: tokens created before colours were stored
    // have none and keep the colour hashed from their id (tokenColors.ts).
    color: v.optional(v.string()),
  }).index("by_slug", ["slug"]),
});
