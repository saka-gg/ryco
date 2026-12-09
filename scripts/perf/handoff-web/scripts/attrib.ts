import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { decode } from "__REPO__/node_modules/.bun/@jridgewell+sourcemap-codec@1.6.0/node_modules/@jridgewell/sourcemap-codec/dist/sourcemap-codec.mjs";
import { readBundleGraph, findChunk, staticClosure } from "__REPO__/scripts/perf/bundleGraph.ts";
const dir = process.argv[2]!;
const args = process.argv.slice(3);
const roots = args.filter((a) => !a.startsWith("-"));
const excludes = args.filter((a) => a.startsWith("-")).map((a) => a.slice(1));
const g = readBundleGraph(dir);
const files = new Set<string>();
for (const r of roots) { const c = findChunk(g, r); if (!c) throw new Error(r); for (const f of staticClosure(g, c)) files.add(f); }
for (const r of excludes) { const c = findChunk(g, r); if (!c) throw new Error(r); for (const f of staticClosure(g, c)) files.delete(f); }
const bySrc = new Map<string, number>();
let total = 0;
for (const f of files) {
  const mapPath = path.join(dir, f + ".map");
  const code = readFileSync(path.join(dir, f), "utf8");
  total += code.length;
  if (!existsSync(mapPath)) { bySrc.set("?" + f, code.length); continue; }
  const map = JSON.parse(readFileSync(mapPath, "utf8"));
  const lines = code.split("\n");
  const dec = decode(map.mappings);
  dec.forEach((segs, li) => {
    const line = lines[li] ?? "";
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]; const end = i + 1 < segs.length ? segs[i + 1][0] : line.length;
      const src = s.length > 1 ? map.sources[s[1]] : "?unmapped";
      let key = String(src).replace(/^(\.\.\/)+/, "");
      const nm = key.match(/node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/);
      if (nm) key = "nm:" + nm[1];
      bySrc.set(key, (bySrc.get(key) ?? 0) + (end - s[0]));
    }
  });
}
const mode = process.env.MODE ?? "pkg";
const out = [...bySrc].sort((a, b) => b[1] - a[1]);
console.log("files", files.size, "raw", (total / 1024).toFixed(0), "KiB");
for (const [k, v] of out.slice(0, Number(process.env.N ?? 60))) console.log((v / 1024).toFixed(1).padStart(8), k);
