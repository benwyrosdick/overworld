// City and road edits as pure functions, shared by the `maps:editFeatures`
// mutation and the viewer's optimistic updates so both apply an edit the
// same way. No Convex imports: the web app bundles this file directly.

export type City = { id: string; name: string; col: number; row: number; kind: string };
export type Road = { id: string; name?: string; size: string; path: number[][] };
export type RegionLabel = { id: string; name: string; col: number; row: number; size: number };
export type FeatureOp =
  | { op: "upsertRegionLabel"; label: RegionLabel }
  | { op: "deleteRegionLabel"; id: string }
  | { op: "upsertCity"; city: City }
  | { op: "deleteCity"; id: string }
  | { op: "upsertRoad"; road: Omit<Road, "size"> & { size?: string } }
  | { op: "deleteRoad"; id: string };

type StoredCity = Omit<City, "id"> & { id?: string };
// Maps saved before roads had names or sizes store each road as a bare cell
// list or an object without `size`.
type StoredRoad = number[][] | (Omit<Road, "id" | "size"> & { id?: string; size?: string });

export const CITY_KINDS = ["capital", "major", "city", "town"];
export const ROAD_SIZES = ["trail", "secondary", "main", "trade"];
export const DEFAULT_ROAD_SIZE = "main";
export const RENDER_MODES = ["regular", "colored_pencil", "pencil", "mario_world"] as const;
export type RenderMode = (typeof RENDER_MODES)[number];
export const DEFAULT_RENDER_MODE: RenderMode = "regular";

export function normalizeRenderMode(mode: string | undefined): RenderMode {
  return mode && (RENDER_MODES as readonly string[]).includes(mode)
    ? (mode as RenderMode)
    : DEFAULT_RENDER_MODE;
}
export const MAX_NAME_LENGTH = 80;
// A label's size is its text size in CSS pixels at the reference zoom (the
// app's default view scale); the drawn size scales with the map's zoom from
// there (see web/region-labels.js). Saved sizes stay comparable: a label
// saved larger than another draws larger at every zoom.
export const MIN_LABEL_SIZE = 8;
export const MAX_LABEL_SIZE = 72;
export const DEFAULT_LABEL_SIZE = 24;
const MAX_ID_LENGTH = 64;

// Give every city and road a unique id, and every road the {id, name?, size, path}
// shape. Items stored without an id get one derived from their position;
// that is deterministic, so every client sees the same ids for the same
// stored map until an edit (which normalizes first) persists them.
export function normalizeFeatures(cities: StoredCity[], roads: StoredRoad[], regionLabels: RegionLabel[] = []) {
  const unique = (seen: Set<string>, id: string | undefined, fallback: string) => {
    let out = id && !seen.has(id) ? id : fallback;
    for (let n = 2; seen.has(out); n++) out = `${fallback}_${n}`;
    seen.add(out);
    return out;
  };
  const cityIds = new Set<string>(), roadIds = new Set<string>();
  return {
    regionLabels: regionLabels.map(label => ({ ...label })),
    cities: cities.map((c, i): City => ({ ...c, id: unique(cityIds, c.id, `c${i}`) })),
    roads: roads.map((r, i): Road => Array.isArray(r)
      ? { id: unique(roadIds, undefined, `r${i}`), size: DEFAULT_ROAD_SIZE, path: r }
      : {
          ...r,
          id: unique(roadIds, r.id, `r${i}`),
          size: r.size && ROAD_SIZES.includes(r.size) ? r.size : DEFAULT_ROAD_SIZE,
        }),
  };
}

function checkId(id: string) {
  if (typeof id !== "string" || !id || id.length > MAX_ID_LENGTH) throw new Error("Invalid id");
}

function cleanName(name: string | undefined, required: boolean) {
  const out = (name ?? "").trim();
  if (out.length > MAX_NAME_LENGTH) throw new Error("Name is too long");
  if (required && !out) throw new Error("Name is required");
  return out;
}

function checkCell(col: number, row: number, cols: number, rows: number) {
  if (!Number.isInteger(col) || !Number.isInteger(row) ||
      col < 0 || col >= cols || row < 0 || row >= rows) {
    throw new Error("Cell is outside the map");
  }
}

// Apply ops in order to (already normalized) cities and roads. Upserts add
// or replace by id; deletes of a missing id are no-ops, so undoing an edit
// someone else already removed is harmless. Throws on invalid input.
export function applyFeatureOps(
  cities: City[], roads: Road[], ops: FeatureOp[], cols: number, rows: number,
  regionLabels: RegionLabel[] = [],
) {
  const outCities = cities.slice(), outRoads = roads.slice();
  const outLabels = regionLabels.slice();
  const upsert = <T extends { id: string }>(list: T[], item: T) => {
    const i = list.findIndex(x => x.id === item.id);
    if (i >= 0) list[i] = item; else list.push(item);
  };
  const remove = <T extends { id: string }>(list: T[], id: string) => {
    const i = list.findIndex(x => x.id === id);
    if (i >= 0) list.splice(i, 1);
  };
  for (const op of ops) {
    if (op.op === "upsertRegionLabel") {
      const { id, col, row, size } = op.label;
      checkId(id);
      checkCell(col, row, cols, rows);
      if (!Number.isInteger(size) || size < MIN_LABEL_SIZE || size > MAX_LABEL_SIZE) {
        throw new Error(`Text size must be an integer from ${MIN_LABEL_SIZE} to ${MAX_LABEL_SIZE}`);
      }
      upsert(outLabels, { id, name: cleanName(op.label.name, true), col, row, size });
    } else if (op.op === "deleteRegionLabel") {
      remove(outLabels, op.id);
    } else if (op.op === "upsertCity") {
      const { id, col, row, kind } = op.city;
      checkId(id);
      checkCell(col, row, cols, rows);
      if (!CITY_KINDS.includes(kind)) throw new Error(`Unknown city kind: ${kind}`);
      upsert(outCities, { id, name: cleanName(op.city.name, true), col, row, kind });
    } else if (op.op === "upsertRoad") {
      const { id, path } = op.road;
      const size = op.road.size ?? DEFAULT_ROAD_SIZE;
      checkId(id);
      if (!ROAD_SIZES.includes(size)) throw new Error(`Unknown road size: ${size}`);
      if (!Array.isArray(path) || path.length < 2) throw new Error("A road needs two cells or more");
      for (const cell of path) {
        if (!Array.isArray(cell) || cell.length !== 2) throw new Error("Invalid road cell");
        checkCell(cell[0], cell[1], cols, rows);
      }
      const name = cleanName(op.road.name, false);
      const road: Road = { id, size, path: path.map(c => [c[0], c[1]]) };
      if (name) road.name = name;
      upsert(outRoads, road);
    } else if (op.op === "deleteCity") {
      remove(outCities, op.id);
    } else if (op.op === "deleteRoad") {
      remove(outRoads, op.id);
    } else {
      throw new Error("Unknown edit");
    }
  }
  return { cities: outCities, roads: outRoads, regionLabels: outLabels };
}
