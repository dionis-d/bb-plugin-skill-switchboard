import { readFile, writeFile } from "node:fs/promises";

// BB's generated virtual Zod module uses its absolute build path as a source ID.
// It has no on-disk source to resolve in a debugger.
const mapUrl = new URL("../dist/server.js.map", import.meta.url);
const map = JSON.parse(await readFile(mapUrl, "utf8"));
const namespace = "bb-zod-locale-stub:";
map.sources = map.sources.map(source =>
  source.startsWith(namespace) ? namespace + "locales/index.js" : source
);
await writeFile(mapUrl, JSON.stringify(map) + "\n");
