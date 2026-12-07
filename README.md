# Overworld Atlas

The viewer loads maps from Convex and subscribes to changes in real time.
Use the Vite server rather than opening `web/index.html` directly.

## Development

```sh
npm install
npm run convex:dev
```

On first run, Convex configures a deployment and writes `.env.local`,
including `VITE_CONVEX_URL`. Keep the Convex process running. In a second
terminal:

```sh
npm run maps:import
npm run dev
```

Open the URL printed by Vite. `npm run build` produces `dist/`.

The current setup uses a persistent **local Convex deployment**. For hosted
storage, run `npx convex login` and configure your cloud project with
`npx convex dev --configure`. Import maps into the selected deployment.
Production builds need that deployment's `VITE_CONVEX_URL`.

## Maps and live updates

- `maps:list` subscribes to the map catalog.
- `maps:get` subscribes to the selected map. Cities and roads always come
  back with an `id`, and roads as `{ id, name?, path }`.
- `maps:put` imports or replaces a map by slug.
- **New map…** creates a persistent Deep Ocean map with a name, size, and seed:
  Small 120×90, Medium 140×100 (default), Large 160×110, or custom whole
  numbers (width 10–200, height 10–150), plus a seed (whole number
  1–999,999,999, pre-filled randomly with a **Re-roll** button or editable by
  hand). Names must be nonblank, up to 80 characters.
  `maps:create` validates on the server and allocates a unique slug atomically
  (`sunken-isles`, `sunken-isles-2`, …), never replacing an existing map.
  New maps appear live in every client's picker. The shared palette lives in
  `convex/terrains.json`, used by both creation and `generate.py`.
- `maps:setTerrain` atomically applies `{ col, row, terrain }` cell edits
  and updates counts.
- `maps:editFeatures` applies city/road ops (`upsertCity`, `deleteCity`,
  `upsertRoad`, `deleteRoad`) and region-label ops (`upsertRegionLabel`,
  `deleteRegionLabel`) by id against current server state.
- Remote updates preserve the camera, measurement pins, and terrain focus.
  Dimension changes refit the map; switching maps resets local selection.
- **Open…** imports a JSON file into Convex, making it visible to all clients.

Terrain is stored as a JSON-encoded string to support grids larger than
Convex's 8192-element array limit. The viewer decodes it for rendering.

`generate.py` still produces JSON source maps in `maps/`. Run
`npm run maps:import` after generating them to upload them. Importing again
**replaces** maps with matching slugs, including any edits made in Convex.
The legacy `maps/bundle.js` is no longer loaded by the viewer.

This is a shared-map backend; its mutations currently have no user ownership
model, so anyone who can open the viewer can edit. Authentication and
per-map permissions are still to come.

## Edit mode

Creating a **New map…** opens it fitted to the window with Paint active and
empty undo/redo history. All terrains are available; the map starts entirely
Deep Ocean, without cities, roads, region labels or tokens. **Export JSON**
works with **Open…** or, after saving the file in `maps/`, `npm run maps:import`.

Press **E** (or tick **Edit**) to edit the selected map. Tools:

- **Paint** <kbd>B</kbd>: pick a terrain from the palette and drag; brush
  size 1–7 hexes (<kbd>[</kbd> <kbd>]</kbd>), <kbd>Alt</kbd>-click picks up
  a terrain. Right-drag or <kbd>Space</kbd>-drag pans.
- **City** <kbd>C</kbd>: click a hex to found a city, then type its name.
- **Region** <kbd>L</kbd>: click a hex to place an area name without a city
  or boundary. Rename it in the sidebar; use **−**/**+** or the text-size
  field (8–72 px) to resize just that label. Drag a label to reposition it.
- **Road** <kbd>R</kbd>: click waypoints (joined by straight hex lines);
  double-click or <kbd>Enter</kbd> finishes, <kbd>Backspace</kbd> drops the
  last waypoint, <kbd>Esc</kbd> cancels.
- **Select** <kbd>V</kbd>: click a city, region label or road to rename it (road names are
  optional), change a city's size, or delete it (<kbd>Del</kbd>); drag a
  city or region label to move it.

Every change saves as soon as it's made (a paint stroke on release, a
rename on Enter or blur), shows instantly through a Convex optimistic
update, and appears live in every open window. <kbd>Ctrl</kbd>+<kbd>Z</kbd>
/ <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> undo and redo your own edits
by sending the inverse edit. **Export JSON** downloads the current map in the
`generate.py` format.

Maps stored before edit mode keep working: bare road lists and missing ids
are normalized on read (ids derive from position), and the first city/road
edit persists them.

Region labels are stored with the map as `regionLabels` entries
`{ id, name, col, row, size }`; older maps default to an empty list.
Positions anchor to hex centers during pan and zoom. A label's size is its
text size at the reference zoom (view scale 8); the drawn size scales with
the map's zoom, clamped to readable limits, so labels saved at different
sizes keep their relative order. Labels remain visible outside
Edit mode and are included in JSON exports.

Region-label regression checks (Node 22.18+):
`node --test scripts/region-*.test.mjs`.

## Tokens

Tokens mark where a player or the party is. **+ Token** places one at the
centre of the view (on the nearest free hex) named "Party", then "Player 1",
"Player 2"… Drag a token to move it; it snaps to the hex under the pointer,
and drops off the map are discarded. Click a token (or its entry in the
sidebar) to select it, rename it or pick its colour in the sidebar, or
delete it with **Delete token** / <kbd>Del</kbd>.

Each new token gets a colour no other token on the map is using, while any
of the eight palette colours are free; after that, the least-used one.

Tokens live in their own `tokens` table (`{ slug, name, col, row, color? }`, indexed
by map slug), so moving one never rewrites the map document:

- `tokens:list` subscribes to a map's tokens.
- `tokens:add`, `tokens:move`, `tokens:rename`, `tokens:remove` validate the
  hex against the map's dimensions and reject empty names server-side.
- `tokens:add` picks the new token's colour itself, so two adds at once
  can't both take the same free colour; `tokens:setColor` accepts only
  palette colours. Tokens from before colours were stored have no `color`
  and keep the one hashed from their id (`convex/tokenColors.ts`), which
  `tokens:list` returns as their colour.

The viewer applies token changes optimistically, so they show at once and
roll back if the server rejects them.

## Verify live updates

Open the same map in two browser windows, then run:

```sh
npx convex run maps:setTerrain '{"slug":"pangaea-prime","cells":[{"col":60,"row":40,"terrain":"forest"}]}'
```

Both windows update without reloading or resetting the camera.
