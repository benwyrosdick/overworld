// Shared form/server rules. 30,000 packed cells leave ample document headroom.
export const MIN_MAP_SIZE = 10;
export const MAX_MAP_COLS = 200;
export const MAX_MAP_ROWS = 150;
export const MAX_MAP_NAME = 80;
export const MIN_MAP_SEED = 1;
export const MAX_MAP_SEED = 999_999_999;
export const MAP_SIZES = [
  { name: "Small", cols: 120, rows: 90 },
  { name: "Medium", cols: 140, rows: 100 },
  { name: "Large", cols: 160, rows: 110 },
];

export function randomMapSeed(random: () => number = Math.random) {
  return Math.floor(random() * (MAX_MAP_SEED - MIN_MAP_SEED + 1)) + MIN_MAP_SEED;
}

export function validateNewMap(name: string, cols: number, rows: number, seed: number) {
  name = name.trim();
  if (!name) throw new Error("A map name is required.");
  if (name.length > MAX_MAP_NAME) throw new Error(`Map names must be at most ${MAX_MAP_NAME} characters.`);
  if (!Number.isInteger(cols) || cols < MIN_MAP_SIZE || cols > MAX_MAP_COLS) {
    throw new Error(`Width must be a whole number from ${MIN_MAP_SIZE} to ${MAX_MAP_COLS}.`);
  }
  if (!Number.isInteger(rows) || rows < MIN_MAP_SIZE || rows > MAX_MAP_ROWS) {
    throw new Error(`Height must be a whole number from ${MIN_MAP_SIZE} to ${MAX_MAP_ROWS}.`);
  }
  if (!Number.isInteger(seed) || seed < MIN_MAP_SEED || seed > MAX_MAP_SEED) {
    throw new Error(`Seed must be a whole number from ${MIN_MAP_SEED} to ${MAX_MAP_SEED.toLocaleString("en-US")}.`);
  }
  return name;
}

export function mapSlug(name: string) {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "map";
}
