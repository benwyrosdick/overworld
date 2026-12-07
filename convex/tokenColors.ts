// Token colours, shared by the `tokens` mutations and the viewer so both
// agree on a token's colour. No Convex imports: the web app bundles this file
// directly.

// Distinct, high-contrast marker colours. Order matters: a new token takes
// the first one no other token on its map is using.
export const TOKEN_COLORS = [
  { hex: "#e5484d", name: "Red" },
  { hex: "#3e8eff", name: "Blue" },
  { hex: "#2fb36d", name: "Green" },
  { hex: "#f5a524", name: "Amber" },
  { hex: "#a96cff", name: "Purple" },
  { hex: "#13b5a0", name: "Teal" },
  { hex: "#ee5fae", name: "Pink" },
  { hex: "#f76b15", name: "Orange" },
];

const PALETTE = TOKEN_COLORS.map(c => c.hex);

export function isTokenColor(color: unknown): color is string {
  return typeof color === "string" && PALETTE.includes(color);
}

// Tokens created before colours were stored got one from a hash of their id,
// so every viewer saw the same colour. They keep it until someone changes it.
export function hashedTokenColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) | 0;
  return PALETTE[(h >>> 0) % PALETTE.length];
}

// The colour a token is drawn in: its stored colour, or the hashed one for a
// token that has none (or one no longer in the palette).
export function effectiveTokenColor(t: { _id: string; color?: string | null }): string {
  return isTokenColor(t.color) ? t.color : hashedTokenColor(t._id);
}

// Colour for a new token: the first palette colour no existing token uses,
// or, once every colour is taken, the least-used one (earliest on a tie).
export function pickTokenColor(existing: { _id: string; color?: string | null }[]): string {
  const uses = new Map(PALETTE.map(c => [c, 0]));
  for (const t of existing) {
    const c = effectiveTokenColor(t);
    uses.set(c, (uses.get(c) ?? 0) + 1);
  }
  let best = PALETTE[0];
  for (const c of PALETTE) if (uses.get(c)! < uses.get(best)!) best = c;
  return best;
}
