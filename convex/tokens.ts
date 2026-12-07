import { queryGeneric as query, mutationGeneric as mutation } from "convex/server";
import type { GenericMutationCtx, GenericDataModel } from "convex/server";
import { v } from "convex/values";
import type { GenericId } from "convex/values";
import { effectiveTokenColor, isTokenColor, pickTokenColor } from "./tokenColors";

// Map tokens: markers showing where a player or the party is. Each token
// belongs to one map (by slug) and lives in its own row, so moving one is a
// tiny patch that live-updates every viewer of that map.

const MAX_NAME = 40;

type Ctx = GenericMutationCtx<GenericDataModel>;

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Token name cannot be empty");
  if (trimmed.length > MAX_NAME) throw new Error(`Token name is longer than ${MAX_NAME} characters`);
  return trimmed;
}

async function checkHex(ctx: Ctx, slug: string, col: number, row: number) {
  const map = await ctx.db.query("maps").withIndex("by_slug", q => q.eq("slug", slug)).unique();
  if (!map) throw new Error("Map not found");
  const { cols, rows } = map.data.meta;
  if (!Number.isInteger(col) || !Number.isInteger(row) ||
      col < 0 || col >= cols || row < 0 || row >= rows) {
    throw new Error("Token hex is outside the map");
  }
}

async function getToken(ctx: Ctx, id: GenericId<"tokens">) {
  const token = await ctx.db.get(id);
  if (!token) throw new Error("Token not found");
  return token;
}

export const list = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) =>
    (await ctx.db.query("tokens").withIndex("by_slug", q => q.eq("slug", slug)).collect())
      .map(t => ({ _id: t._id, _creationTime: t._creationTime,
                   name: t.name, col: t.col, row: t.row,
                   color: effectiveTokenColor(t as { _id: string; color?: string }) })),
});

export const add = mutation({
  args: { slug: v.string(), name: v.string(), col: v.number(), row: v.number() },
  handler: async (ctx, { slug, name, col, row }) => {
    const clean = cleanName(name);
    await checkHex(ctx, slug, col, row);
    // Picked here rather than by the client: the read of this map's tokens is
    // part of the mutation, so two adds at once conflict and the retried one
    // sees the other's colour instead of taking the same "free" one.
    const others = await ctx.db.query("tokens").withIndex("by_slug", q => q.eq("slug", slug)).collect();
    const color = pickTokenColor(others as unknown as { _id: string; color?: string }[]);
    return await ctx.db.insert("tokens", { slug, name: clean, col, row, color });
  },
});

export const move = mutation({
  args: { id: v.id("tokens"), col: v.number(), row: v.number() },
  handler: async (ctx, { id, col, row }) => {
    const token = await getToken(ctx, id);
    await checkHex(ctx, token.slug, col, row);
    await ctx.db.patch(token._id, { col, row });
  },
});

export const rename = mutation({
  args: { id: v.id("tokens"), name: v.string() },
  handler: async (ctx, { id, name }) => {
    const token = await getToken(ctx, id);
    await ctx.db.patch(token._id, { name: cleanName(name) });
  },
});

export const setColor = mutation({
  args: { id: v.id("tokens"), color: v.string() },
  handler: async (ctx, { id, color }) => {
    if (!isTokenColor(color)) throw new Error("Token colour is not in the palette");
    const token = await getToken(ctx, id);
    await ctx.db.patch(token._id, { color });
  },
});

export const remove = mutation({
  args: { id: v.id("tokens") },
  handler: async (ctx, { id }) => {
    const token = await getToken(ctx, id);
    await ctx.db.delete(token._id);
  },
});
