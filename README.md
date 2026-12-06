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
- `maps:get` subscribes to the selected map.
- `maps:put` imports or replaces a map by slug.
- `maps:setTerrain` atomically applies `{ col, row, terrain }` cell edits
  and updates counts, ready for an editor.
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
model. Authentication and per-map permissions can be added with edit mode.

## Verify live updates

Open the same map in two browser windows, then run:

```sh
npx convex run maps:setTerrain '{"slug":"pangaea-prime","cells":[{"col":60,"row":40,"terrain":"forest"}]}'
```

Both windows update without reloading or resetting the camera.
