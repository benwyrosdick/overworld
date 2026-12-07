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

Cities are {"name", "col", "row", "kind"}; roads are {"path": [[col, row],
...]} plus an optional "name" (older files store a road as the bare path
list, which is still accepted). Convex adds an "id" to each city and road
so the editor can address them; Export JSON in the editor writes this same
format, ready for `npm run maps:import` or the viewer's Open… button.
"""
import argparse
import json
import math
import os
import random
import time
from collections import deque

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
    # id, name, color, texture — texture names map to glyph sets in web/app.js
    ("ocean_deep", "Deep Ocean", "#1a4a68", "waves"),
    ("ocean", "Ocean", "#2a6f96", "waves"),
    ("sea_shallow", "Shallow Sea", "#549ab8", "waves"),
    ("coast", "Coastal Waters", "#84b6cd", "waves"),
    ("swamp", "Swamp", "#4e6b4f", "reeds"),
    ("jungle", "Jungle", "#2c6b33", "jungle"),
    ("forest", "Forest", "#41763f", "trees"),
    ("plains", "Plains", "#a6b968", "grass"),
    ("savanna", "Savanna", "#c6b763", "tufts"),
    ("desert", "Desert", "#e2ca85", "dunes"),
    ("taiga", "Taiga", "#47685a", "conifers"),
    ("tundra", "Tundra", "#b1ab9b", "frost"),
    ("hills", "Hills", "#a68e66", "bumps"),
    ("mountains", "Mountains", "#8d867c", "ridges"),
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


WATER = {"ocean_deep", "ocean", "sea_shallow", "coast"}

ONSETS = ["Mor", "Grim", "Thal", "Bran", "Eld", "Kar", "Sol", "Ver",
          "Nor", "Ash", "Cal", "Dun", "Fen", "Gal", "Tor", "Sil",
          "Wend", "Hale", "Rava", "Ost", "Bryn", "Corv", "Ald", "Mer"]
CODAS = ["ton", "gard", "dale", "more", "holm", "reach", "fell",
         "worth", "bar", "stad", "ia", "or", "und", "eth", "ane",
         "vik", "burg", "ford", "moor", "gate", "haven", "hold"]


def hexdist(c1, r1, c2, r2):
    q1 = c1 - (r1 - (r1 & 1)) // 2
    q2 = c2 - (r2 - (r2 & 1)) // 2
    dq, dr = q1 - q2, r1 - r2
    return (abs(dq) + abs(dr) + abs(dq + dr)) // 2


def fake_name(rng, used):
    for _ in range(64):
        n = rng.choice(ONSETS) + rng.choice(CODAS)
        if n not in used:
            used.add(n)
            return n
    n = rng.choice(ONSETS) + rng.choice(CODAS) + rng.choice(CODAS)
    used.add(n)
    return n


def place_cities(terrain, cols, rows, n, rng):
    """Pick n well-separated land hexes as cities."""
    land = [(i % cols, i // cols)
            for i, t in enumerate(terrain) if t not in WATER]
    if not land or n <= 0:
        return []
    min_d = max(6, int(min(cols, rows) / 6))
    rng.shuffle(land)
    chosen = []
    for cell in land:
        if all(hexdist(cell[0], cell[1], c0, r0) >= min_d
               for c0, r0 in chosen):
            chosen.append(cell)
        if len(chosen) >= n:
            break
    used = set()
    cities = []
    for i, (c, r) in enumerate(chosen):
        kind = "capital" if i == 0 else ("major" if i % 3 == 0 else "town")
        cities.append({"name": fake_name(rng, used), "col": c, "row": r,
                       "kind": kind})
    return cities


def land_path(terrain, cols, rows, a, b, rng):
    """BFS shortest path over land hexes; shuffled neighbour order
    keeps roads from looking machine-straight."""
    if a == b:
        return [[a[0], a[1]]]
    prev = {a: None}
    q = deque([a])
    while q:
        c, r = q.popleft()
        if (c, r) == b:
            break
        odd = r & 1
        deltas = ((1, 0), (-1, 0), (odd - 1, -1), (odd, -1),
                  (-1 + odd, 1), (odd, 1))
        order = list(deltas)
        rng.shuffle(order)
        for dc, dr in order:
            nc, nr = c + dc, r + dr
            if (0 <= nc < cols and 0 <= nr < rows
                    and terrain[nr * cols + nc] not in WATER
                    and (nc, nr) not in prev):
                prev[(nc, nr)] = (c, r)
                q.append((nc, nr))
    if b not in prev:
        return None
    path = []
    cur = b
    while cur is not None:
        path.append([cur[0], cur[1]])
        cur = prev[cur]
    path.reverse()
    return path


def build_roads(cities, terrain, cols, rows, rng):
    """Minimum spanning tree over cities plus a few extra loops,
    each as a land-only hex path."""
    n = len(cities)
    if n < 2:
        return []
    in_tree = [0]
    remaining = list(range(1, n))
    edges = []
    while remaining:
        best = None
        for i in remaining:
            for j in in_tree:
                d = hexdist(cities[i]["col"], cities[i]["row"],
                            cities[j]["col"], cities[j]["row"])
                if best is None or d < best[0]:
                    best = (d, i, j)
        _, i, j = best
        in_tree.append(i)
        remaining.remove(i)
        edges.append((i, j))
    for i in range(n):
        if rng.random() < 0.4:
            order = sorted((hexdist(cities[i]["col"], cities[i]["row"],
                                    cities[j]["col"], cities[j]["row"]), j)
                           for j in range(n) if j != i)
            for _d, j in order[:3]:
                if rng.random() < 0.5:
                    edges.append((i, j))
                    break
    roads = []
    for i, j in edges:
        p = land_path(terrain, cols, rows,
                      (cities[i]["col"], cities[i]["row"]),
                      (cities[j]["col"], cities[j]["row"]), rng)
        if p:
            roads.append({"path": p})
    return roads


# ---------------------------------------------------------------- generation


def generate(seed: int, cols: int, rows: int, continents: int,
             hex_miles: float, name: str, cities_n: int = 12) -> dict:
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

    cities = place_cities(terrain, cols, rows, cities_n, rng)
    roads = build_roads(cities, terrain, cols, rows, rng)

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
            {"id": t[0], "name": t[1], "color": t[2], "texture": t[3]}
            for t in TERRAIN_DEFS
        ],
        "counts": counts,
        "terrain": terrain,
        "cities": cities,
        "roads": roads,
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
    ap.add_argument("--cities", type=int, default=12,
                    help="number of fictitious cities to place")
    ap.add_argument("--out", default=None,
                    help="output JSON path (default maps/<slug>.json)")
    args = ap.parse_args()

    seed = args.seed if args.seed is not None else random.randrange(1, 10**9)
    t0 = time.time()
    m = generate(seed, args.cols, args.rows, args.continents,
                 args.hex_miles, args.name, args.cities)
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
          f"cities={len(m['cities'])} roads={len(m['roads'])} "
          f"in {time.time()-t0:.1f}s; bundle holds {n} map(s)")


if __name__ == "__main__":
    main()
