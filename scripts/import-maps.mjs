import { readdir, readFile } from "node:fs/promises";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";

const url = process.env.VITE_CONVEX_URL;
if (!url) throw new Error("Set VITE_CONVEX_URL in .env.local first");
const client = new ConvexHttpClient(url);
const dir = new URL("../maps/", import.meta.url);
for (const file of (await readdir(dir)).filter(f => f.endsWith(".json")).sort()) {
  const data = JSON.parse(await readFile(new URL(file, dir), "utf8"));
  const slug = file.replace(/\.json$/, "");
  data.terrain = JSON.stringify(data.terrain);
  await client.mutation(makeFunctionReference("maps:put"), { slug, data });
  console.log(`Imported ${slug}`);
}
