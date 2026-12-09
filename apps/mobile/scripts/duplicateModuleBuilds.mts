/**
 * A package that ships separate ESM and CommonJS builds (`x.mjs` beside `x.js`, `esm/` beside
 * `cjs/`) is bundled twice when one importer resolves it under the `import` condition and another
 * under `require`. Both copies are evaluated on first use, so the second costs bytecode, launch
 * work and memory, and module-level state (a list's context, a cache) splits between them.
 * metro.config.js fails a release bundle with such a pair; this finds them.
 */

const BUILD_DIRECTORY = /^(?:esm|cjs|mjs|module|commonjs|es|lib)$/u;
const BUILD_EXTENSION = /\.(?:mjs|cjs|js)$/u;

/** `node_modules/<pkg>` (the last one), with the package name and the path inside it. */
function splitPackagePath(
  modulePath: string,
): { readonly root: string; readonly inner: string } | null {
  const normalized = modulePath.replaceAll("\\", "/");
  const marker = normalized.lastIndexOf("/node_modules/");
  if (marker === -1) return null;
  const rest = normalized.slice(marker + "/node_modules/".length).split("/");
  const nameLength = rest[0]?.startsWith("@") ? 2 : 1;
  if (rest.length <= nameLength) return null;
  return {
    root: normalized.slice(0, marker) + "/node_modules/" + rest.slice(0, nameLength).join("/"),
    inner: rest.slice(nameLength).join("/"),
  };
}

/**
 * The module a build file implements: its path without the extension, each build directory
 * (`esm/`, `cjs/`, `lib/`, …) a wildcard. A wildcard, not dropped, so `index.js` re-exporting
 * `lib/index.js` stays two modules.
 */
function buildKey(inner: string): string {
  return inner
    .replace(BUILD_EXTENSION, "")
    .split("/")
    .map((segment) => (BUILD_DIRECTORY.test(segment) ? "*" : segment))
    .join("/");
}

/**
 * Groups of bundled files that are builds of the same module of the same installed package,
 * each group sorted. Files outside `node_modules`, and two installed versions of one package
 * (separate directories), never group.
 */
export function findDuplicateModuleBuilds(
  modulePaths: Iterable<string>,
): ReadonlyArray<ReadonlyArray<string>> {
  const byModule = new Map<string, Set<string>>();
  for (const modulePath of modulePaths) {
    const split = splitPackagePath(modulePath);
    if (split === null || !BUILD_EXTENSION.test(split.inner)) continue;
    const key = `${split.root}\0${buildKey(split.inner)}`;
    let files = byModule.get(key);
    if (files === undefined) {
      files = new Set();
      byModule.set(key, files);
    }
    files.add(modulePath);
  }
  return [...byModule.values()]
    .filter((files) => files.size > 1)
    .map((files) => [...files].toSorted());
}
