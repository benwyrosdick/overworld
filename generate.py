#!/usr/bin/env python3
"""Generate hex-grid overworld maps for tabletop RPGs.

Each map is written to maps/<slug>.json (its own file) and maps/bundle.js
is regenerated from every map in maps/ so the web app can load them
straight from disk (file://) without a server.

Terrain model:
  * seeded value-noise fBm fields (elevation, moisture, mountainness)
  * K continent "blobs" placed in the interior, blended with noise
  * a radial edge mask guarantees ocean borders around the map edge
  * land is classified by latitude (temperature) x moisture, with
    hills/mountains cut out by high-frequency elevation noise
"""
import argparse
import json
import math
import os
import random
import time

HERE = os.path.dirname(os.path.abspath(__file__))
MAPS_DIR = os.path.join(HERE, "maps")

# ---------------------------------------------------------------- noise


def _hash(ix: int, iy: int, seed: int) -> float:
    h = (ix * 73856093) ^ (iy * 19349663) ^ (seed * 83492791)
    h &= 0xFFFFFFFF
    h ^= h >> 13
    h = (h * 1274126177) & 0xFFFFFFFF
    h ^= h >> 16
    return h / 0xFFFFFFFF


def _value_noise(x: float, y: float, seed: int) -> float:
    ix, iy = math.floor(x), math.floor(y)
    fx, fy = x - ix, y - iy
    sx = fx * fx * (3 - 2 * fx)
    sy = fy * fy * (3 - 2 * fy)
    n00 = _hash(ix, iy, seed)
    n10 = _hash(ix + 1, iy, seed)
    n01 = _hash(ix, iy + 1, seed)
    n11 = _hash(ix + 1, iy + 1, seed)
    a = n00 + (n10 - n00) * sx
    b = n01 + (n11 - n01) * sx
    return a + (b - a) * sy


def _fbm(x: float, y: float, seed: int, octaves: int = 5,
         freq: float = 1.0, gain: float = 0.5) -> float:
    total, amp, norm, f = 0.0, 1.0, 0.0, freq
    for _ in range(octaves):
        total += amp * _value_noise(x * f, y * f, seed)
        norm += amp
        amp *= gain
        f *= 2.0
    return total / norm


# ---------------------------------------------------------------- terrain defs

TERRAIN_DEFS = [
    # id, name, color
    ("ocean_deep", "Deep Ocean", "#12314e"),
    ("ocean", "Ocean", "#1d4d78"),
    ("sea_shallow", "Shallow Sea", "#3f7fb5"),
    ("coast", "Coastal Waters", "#6fa5c9"),
    ("swamp", "Swamp", "#4e6b4f"),
    ("jungle", "Jungle", "#2c6b33"),
    ("forest", "Forest", "#3f7d3a"),
    ("plains", "Plains", "#8fb45e"),
    ("savanna", "Savanna", "#c2b45a"),
    ("desert", "Desert", "#ddc178"),
    ("taiga", "Taiga", "#41604e"),
    ("tundra", "Tundra", "#a9a494"),
    ("hills", "Hills", "#9c855e"),
    ("mountains", "Mountains", "#7d7d88"),
]


def classify_land(temp: float, moist: float, elev: float,
                  mountain: float, near_coast: bool) -> str:
    """temp 0..1 (1 = equator), moist 0..1, elev 0..1, mountain 0..1."""
    if mountain > 0.62 and elev > 0.55:
        return "mountains"
    if elev > 0.66:
        return "hills"
    if near_coast and moist > 0.62 and temp > 0.45:
        return "swamp"
    if temp > 0.68:  # tropical
        if moist > 0.60:
            return "jungle"
        if moist > 0.34:
            return "savanna"
        return "desert"
    if temp > 0.34:  # temperate
        if moist > 0.60:
            return "forest"
        if moist > 0.34:
            return "plains"
        return "savanna"
    # cold
    if moist > 0.52:
        return "taiga"
    return "tundra"


# ---------------------------------------------------------------- generation


def generate(seed: int, cols: int, rows: int, continents: int,
             hex_miles: float, name: str) -> dict:
    rng = random.Random(seed)

    # continent blob seeds, kept away from the edges
    margin_x, margin_y = cols * 0.10, rows * 0.10
    blobs = [(rng.uniform(margin_x, cols - 1 - margin_x),
              rng.uniform(margin_y, rows - 1 - margin_y))
             for _ in range(max(1, continents))]
    blob_radius = min(cols, rows) * 0.34

    def blob_field(c: float, r: float) -> float:
        best = 0.0
        for bc, br in blobs:
            d2 = (c - bc) ** 2 + ((r - br) * 1.15) ** 2
            best = max(best, math.exp(-d2 / (blob_radius ** 2)))
        return best

    noise_scale = 0.055
    SEA = 0.5

    # pass 1: land score per cell (radial mask keeps edges watery)
    land_score = [0.0] * (cols * rows)
    for r in range(rows):
        ny = r * noise_scale
        for c in range(cols):
            nx = c * noise_scale
            base = _fbm(nx, ny, seed)
            cont = blob_field(c, r)
            detail = _fbm(nx * 2.7 + 31.7, ny * 2.7 + 11.3, seed + 991,
                         octaves=4)
            ex = min(c, cols - 1 - c) / (cols * 0.5)
            ey = min(r, rows - 1 - r) / (rows * 0.5)
            edge = min(1.0, min(ex, ey) / 0.30)
            mask = edge * edge * (3 - 2 * edge)  # smoothstep
            land = (0.42 * base + 0.58 * cont) * mask
            land += (detail - 0.5) * 0.16
            land -= 0.02  # bias toward sea so borders stay watery
            land_score[r * cols + c] = land

    # pass 2: classify terrain
    terrain = []
    counts = {t[0]: 0 for t in TERRAIN_DEFS}
    for r in range(rows):
        odd = r & 1
        # odd-r neighbour deltas: E W NW NE SW SE
        deltas = ((1, 0), (-1, 0), (odd - 1, -1), (odd, -1),
                  (-1 + odd, 1), (odd, 1))
        lat = 1.0 - 2.0 * abs(r / max(1, rows - 1) - 0.5)
        for c in range(cols):
            land = land_score[r * cols + c]
            if land < SEA:
                depth = SEA - land
                if depth < 0.045:
                    tid = "coast"
                elif depth < 0.11:
                    tid = "sea_shallow"
                elif depth < 0.24:
                    tid = "ocean"
                else:
                    tid = "ocean_deep"
            else:
                detail = _fbm(c * noise_scale * 2.7 + 31.7,
                              r * noise_scale * 2.7 + 11.3, seed + 991,
                              octaves=4)
                temp = max(0.0, min(1.0, lat + (detail - 0.5) * 0.22))
                moist = _fbm(c * noise_scale * 1.6 + 71.3,
                             r * noise_scale * 1.6 + 5.9, seed + 4242,
                             octaves=4)
                elev = _fbm(c * noise_scale * 1.25 + 3.1,
                            r * noise_scale * 1.25 + 9.7, seed + 777,
                            octaves=5)
                mountain = _fbm(c * noise_scale * 3.4 + 17.9,
                                r * noise_scale * 3.4 + 23.3, seed + 555,
                                octaves=3)
                near_coast = False
                for dc, dr in deltas:
                    nc, nr = c + dc, r + dr
                    if 0 <= nc < cols and 0 <= nr < rows:
                        if land_score[nr * cols + nc] < SEA:
                            near_coast = True
                            break
                tid = classify_land(temp, moist, elev, mountain, near_coast)
            terrain.append(tid)
            counts[tid] += 1

    return {
        "meta": {
            "name": name,
            "slug": None,  # filled by caller
            "seed": seed,
            "generated": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "cols": cols,
            "rows": rows,
            "hexMiles": hex_miles,
            "layout": "odd-r pointy-top",
            "generator": "generate.py",
        },
        "terrains": [
            {"id": t[0], "name": t[1], "color": t[2]} for t in TERRAIN_DEFS
        ],
        "counts": counts,
        "terrain": terrain,
    }


def write_map(m: dict, slug: str) -> str:
    os.makedirs(MAPS_DIR, exist_ok=True)
    path = os.path.join(MAPS_DIR, slug + ".json")
    with open(path, "w") as f:
        json.dump(m, f, separators=(",", ":"))
    return path


def rebuild_bundle() -> int:
    """Regenerate maps/bundle.js from every maps/*.json."""
    os.makedirs(MAPS_DIR, exist_ok=True)
    maps = {}
    for fn in sorted(os.listdir(MAPS_DIR)):
        if fn.endswith(".json"):
            with open(os.path.join(MAPS_DIR, fn)) as f:
                maps[fn[:-5]] = json.load(f)
    bundle = os.path.join(MAPS_DIR, "bundle.js")
    with open(bundle, "w") as f:
        f.write("// Generated by generate.py — do not edit.\n")
        f.write("window.OVERWORLD_MAPS = ")
        json.dump(maps, f, separators=(",", ":"))
        f.write(";\n")
    return len(maps)


def slugify(name: str) -> str:
    s = "".join(ch if ch.isalnum() else "-" for ch in name.lower())
    while "--" in s:
        s = s.replace("--", "-")
    return s.strip("-") or "map"


def main():
    ap = argparse.ArgumentParser(description="Generate a hex overworld map")
    ap.add_argument("--name", default="Untitled Map")
    ap.add_argument("--seed", type=int, default=None)
    ap.add_argument("--cols", type=int, default=140)
    ap.add_argument("--rows", type=int, default=100)
    ap.add_argument("--continents", type=int, default=2)
    ap.add_argument("--hex-miles", type=float, default=10.0,
                    help="miles across one hex")
    ap.add_argument("--out", default=None,
                    help="output JSON path (default maps/<slug>.json)")
    args = ap.parse_args()

    seed = args.seed if args.seed is not None else random.randrange(1, 10**9)
    t0 = time.time()
    m = generate(seed, args.cols, args.rows, args.continents,
                 args.hex_miles, args.name)
    slug = slugify(args.name)
    if args.out:
        path = args.out
        d = os.path.dirname(os.path.abspath(path))
        if d:
            os.makedirs(d, exist_ok=True)
        with open(path, "w") as f:
            json.dump(m, f, separators=(",", ":"))
    else:
        path = write_map(m, slug)

    n = rebuild_bundle()
    land = sum(v for k, v in m["counts"].items()
               if not k.startswith(("ocean", "sea", "coast")))
    total = args.cols * args.rows
    print(f"wrote {path}")
    print(f"  seed={seed} grid={args.cols}x{args.rows} "
          f"hexes={total} land={land} ({100*land/total:.1f}%) "
          f"in {time.time()-t0:.1f}s; bundle holds {n} map(s)")


if __name__ == "__main__":
    main()
