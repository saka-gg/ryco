/**
 * Bundles the core into the one script the app evaluates.
 *
 *   node scripts/build.ts [--out <file>] [--licenses <file>] [--dev]
 *
 * `--licenses` also writes the open source licenses of the app this script goes into
 * (`thirdPartyLicenses.ts`).
 * `--dev` keeps names and adds an inline source map. The default output is
 * `dist/ryco-core.js`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";

import { build } from "vite-plus";

import { coreAlias } from "./alias.ts";
import { generateCurrentSwift } from "./currentContract.ts";
import { iphoneLicenses } from "./thirdPartyLicenses.ts";

const root = path.resolve(import.meta.dirname, "..");
const { values } = parseArgs({
  options: {
    out: { type: "string", default: path.join(root, "dist/ryco-core.js") },
    licenses: { type: "string" },
    dev: { type: "boolean", default: false },
  },
});

/** Packages that have no business in a headless core. */
const FORBIDDEN_MODULE =
  /\/node_modules\/(?:react|react-dom|react-native|scheduler|expo|expo-[^/]+|@expo|@react-native|@effect\/atom-react)\//u;

const modules: string[] = [];
const result = await build({
  configFile: false,
  envDir: false,
  logLevel: "warn",
  root,
  mode: "production",
  define: {
    "process.env.NODE_ENV": '"production"',
    __RYCO_CONTRACT_FINGERPRINTS__: JSON.stringify(generateCurrentSwift().fingerprints),
  },
  resolve: { alias: coreAlias },
  plugins: [
    {
      name: "ryco-core-modules",
      generateBundle(_options, bundle) {
        for (const chunk of Object.values(bundle)) {
          if (chunk.type === "chunk") modules.push(...Object.keys(chunk.modules));
        }
      },
    },
  ],
  build: {
    write: false,
    // JavaScriptCore in iOS 18, the oldest system the app runs on.
    target: "safari18",
    minify: !values.dev,
    sourcemap: values.dev ? "inline" : false,
    reportCompressedSize: false,
    rolldownOptions: { output: { codeSplitting: false } },
    lib: {
      entry: path.join(root, "src/entry.ts"),
      formats: ["iife"],
      name: "RycoCore",
      fileName: () => "ryco-core.js",
    },
  },
});

const chunks = (Array.isArray(result) ? result : [result])
  .flatMap((output) => ("output" in output ? output.output : []))
  .filter((output) => output.type === "chunk");
const [chunk] = chunks;
if (chunk === undefined || chunks.length !== 1) {
  throw new Error(`Expected one script, got ${chunks.length}.`);
}
const forbidden = modules.filter((id) => FORBIDDEN_MODULE.test(id));
if (forbidden.length > 0) {
  throw new Error(`The core must run without a UI library, but bundles:\n${forbidden.join("\n")}`);
}

fs.mkdirSync(path.dirname(values.out), { recursive: true });
fs.writeFileSync(values.out, chunk.code);
if (values.licenses !== undefined) {
  fs.writeFileSync(values.licenses, JSON.stringify(await iphoneLicenses(modules)));
}
const bytes = Buffer.byteLength(chunk.code);
console.log(
  `${path.relative(process.cwd(), values.out)}: ${(bytes / 1024).toFixed(0)} KB, ${(gzipSync(chunk.code).length / 1024).toFixed(0)} KB gzip, ${modules.length} modules`,
);
