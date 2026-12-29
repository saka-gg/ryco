// The app's `tsconfig` is the react-native one, which resolves no Node builtins;
// this test runs under Node, so it pulls the types in for itself.
/// <reference types="node" />
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseSync } from "vite-plus";
import { describe, expect, it } from "vite-plus/test";

/**
 * Boundaries of the launch module graph, asserted over the source.
 *
 * Metro bundles every statically imported module (no tree shaking), and with
 * inline requires it evaluates each one where it is first used. One root-barrel
 * import or one eagerly registered screen therefore still puts thousands of
 * modules or megabytes of grammar JSON into the bundle and, the moment launch
 * code touches them, back on the launch path. Measured with the static graph
 * in the perf research: 8,557 → ~2,000 launch modules.
 */

const SRC = join(import.meta.dirname, "..");

function sourceFiles(directory: string): readonly string[] {
  const out: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(path));
      continue;
    }
    if (/\.tsx?$/u.test(entry.name)) out.push(path);
  }
  return out;
}

function read(relativePath: string): string {
  return readFileSync(join(SRC, relativePath), "utf8");
}

/** Static, value-importing specifiers (type-only imports and `import()` excluded). */
function staticValueImports(source: string): readonly string[] {
  const specifiers: string[] = [];
  const pattern = /^\s*(import|export)\s+(?!type\b)[^;]*?from\s+"([^"]+)";/gmu;
  for (const match of source.matchAll(pattern)) specifiers.push(match[2]!);
  for (const match of source.matchAll(/^\s*import\s+"([^"]+)";/gmu)) specifiers.push(match[1]!);
  return specifiers;
}

// --- Whole launch graph, resolved like Metro's iOS production bundle --------

const MOBILE_ROOT = join(SRC, "..");
const REPO_ROOT = join(MOBILE_ROOT, "../..");

const workspacePackages = new Map<string, { dir: string; exports: Record<string, unknown> }>();
for (const entry of readdirSync(join(REPO_ROOT, "packages"))) {
  const manifestPath = join(REPO_ROOT, "packages", entry, "package.json");
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    name: string;
    exports?: Record<string, unknown>;
  };
  workspacePackages.set(manifest.name, {
    dir: dirname(manifestPath),
    exports: manifest.exports ?? {},
  });
}

/** Metro's iOS platform order, then the plain source extensions. */
const SOURCE_SUFFIXES = [".ios", ".native", ""].flatMap((platform) =>
  [".ts", ".tsx", ".js"].map((extension) => `${platform}${extension}`),
);

function resolveSourceFile(base: string): string | null {
  // Workspace sources import siblings as `./x.ts` or (NodeNext) `./x.js`.
  const stem = base.replace(/\.(?:[cm]?js|tsx?)$/u, "");
  for (const candidate of [
    ...SOURCE_SUFFIXES.map((suffix) => `${stem}${suffix}`),
    ...SOURCE_SUFFIXES.map((suffix) => join(stem, `index${suffix}`)),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function exportTarget(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const conditions = value as Record<string, unknown>;
    return exportTarget(conditions.import ?? conditions.default ?? conditions.require);
  }
  return null;
}

/** A repository source file, or `pkg:<name>` for an installed package (a leaf). */
function resolveSpecifier(specifier: string, importer: string): string | null {
  if (specifier.startsWith(".")) return resolveSourceFile(resolve(dirname(importer), specifier));
  const workspace = /^(@ryco\/[^/]+)(\/.*)?$/u.exec(specifier);
  const manifest = workspace ? workspacePackages.get(workspace[1]!) : undefined;
  if (workspace && manifest) {
    const subpath = workspace[2] ?? "";
    // `@ryco/mobile-core` exports every module by one `./*` pattern.
    const target =
      exportTarget(manifest.exports[`.${subpath}`]) ??
      exportTarget(manifest.exports["./*"])?.replace("*", subpath.slice(1));
    if (!target) throw new Error(`${importer} imports unexported ${specifier}`);
    return resolveSourceFile(join(manifest.dir, target));
  }
  const parts = specifier.split("/");
  // Effect keeps its full subpath: its root and directory indexes are barrels
  // that evaluate every module beneath them, unlike its deep module paths.
  if (parts[0] === "effect") return `pkg:${specifier}`;
  return `pkg:${specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]}`;
}

/**
 * The `effect` package root and its directory indexes (`effect/rpc`,
 * `effect/reactivity`, …), read from its exports map: each re-exports every
 * module beneath it, so one import evaluates all of them.
 */
const EFFECT_BARRELS: ReadonlySet<string> = new Set(
  Object.keys(
    (
      JSON.parse(readFileSync(join(MOBILE_ROOT, "node_modules/effect/package.json"), "utf8")) as {
        exports: Record<string, unknown>;
      }
    ).exports,
  )
    .filter((key) => !key.includes("*") && !key.endsWith(".json"))
    .map((key) => (key === "." ? "pkg:effect" : `pkg:effect/${key.slice(2)}`)),
);

/**
 * Specifiers Metro evaluates when the module runs: value imports and
 * re-exports, plus column-0 `require()` calls. `import()` and function-scoped
 * `require()` are the deferral mechanism and stay out.
 */
function launchSpecifiers(file: string): readonly string[] {
  const source = readFileSync(file, "utf8");
  const { module, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`Failed to parse ${file}`);
  const specifiers = new Set<string>();
  for (const declaration of module.staticImports) {
    const typeOnly =
      declaration.entries.length > 0 && declaration.entries.every((entry) => entry.isType);
    if (!typeOnly) specifiers.add(declaration.moduleRequest.value);
  }
  for (const declaration of module.staticExports) {
    for (const entry of declaration.entries) {
      if (entry.moduleRequest && !entry.isType) specifiers.add(entry.moduleRequest.value);
    }
  }
  for (const match of source.matchAll(
    /^(?:export\s+)?(?:(?:const|let|var)\s+[^=\n]+=\s*)?require\("([^"]+)"\)/gmu,
  )) {
    specifiers.add(match[1]!);
  }
  return [...specifiers];
}

const graphs = new Map<string, ReadonlyMap<string, string | null>>();

/** Breadth-first static graph from an entry, keeping each module's first importer. */
function staticGraph(entryRelative: string): ReadonlyMap<string, string | null> {
  const cached = graphs.get(entryRelative);
  if (cached) return cached;
  const entry = join(MOBILE_ROOT, entryRelative);
  const parents = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (file.startsWith("pkg:")) continue;
    for (const specifier of launchSpecifiers(file)) {
      const dependency = resolveSpecifier(specifier, file);
      if (dependency === null || parents.has(dependency)) continue;
      parents.set(dependency, file);
      queue.push(dependency);
    }
  }
  graphs.set(entryRelative, parents);
  return parents;
}

const display = (file: string) => (file.startsWith("pkg:") ? file : relative(REPO_ROOT, file));

/** Import chains from `entry` to every statically reachable module matching `forbidden`. */
function chainsTo(entry: string, forbidden: readonly RegExp[]): readonly string[] {
  const parents = staticGraph(entry);
  const chains: string[] = [];
  for (const file of parents.keys()) {
    const shown = display(file);
    if (!forbidden.some((pattern) => pattern.test(shown))) continue;
    const chain: string[] = [];
    for (let current: string | null = file; current; current = parents.get(current) ?? null) {
      chain.unshift(display(current));
    }
    chains.push(chain.join(" -> "));
  }
  return chains;
}

const LAUNCH_ENTRY = "index.ts";

/**
 * The relay E2EE primitives: curves, hashes and ciphers, the CBOR codec, and
 * the modules built on them. The ids and constants modules are plain data the
 * Hub API reads, and stay allowed.
 */
const RELAY_E2EE_CRYPTO: readonly RegExp[] = [
  /^pkg:@noble\//u,
  /^pkg:cborg$/u,
  /^packages\/shared\/src\/relay(?:E2ee(?!Ids\.ts$|Constants\.ts$)|Codec)/u,
  /^packages\/client-runtime\/src\/relay\/relayE2ee/u,
  /^packages\/client-runtime\/src\/authorization\/native(?:E2ee|TrustOnboarding)/u,
];

describe("mobile launch graph boundaries", () => {
  it("never imports the Tabler package root, which evaluates every icon", () => {
    const offenders = sourceFiles(SRC)
      .filter((path) => !/\.test\.tsx?$/u.test(path))
      .filter((path) =>
        staticValueImports(readFileSync(path, "utf8")).includes("@tabler/icons-react-native"),
      )
      .map((path) => path.slice(SRC.length + 1));
    expect(offenders).toEqual([]);
  });

  it("keeps the Android icon fallbacks out of the iOS symbol component", () => {
    const ios = read("components/AppSymbol.ios.tsx");
    expect(staticValueImports(ios).some((specifier) => specifier.includes("tabler"))).toBe(false);
    expect(staticValueImports(ios).some((specifier) => specifier.includes("icons"))).toBe(false);
  });

  it("registers only Chats eagerly: the stack's screens and the other tabs load lazily", () => {
    const featureImports = staticValueImports(read("Stack.tsx")).filter((specifier) =>
      specifier.startsWith("./features/"),
    );
    expect(featureImports.toSorted()).toEqual([
      "./features/keyboard/HardwareKeyboardCommandProvider",
      "./features/workspace/ThreadWorkspaceLayout",
    ]);
    const tabImports = staticValueImports(read("navigation/tabs/MainTabs.tsx")).filter(
      (specifier) => specifier.startsWith("../../features/"),
    );
    expect(tabImports).toEqual(["../../features/home/HomeRouteScreen"]);
  });

  it("keeps the locked stack's identity (WebView) and pairing (camera) screens lazy", () => {
    const gateImports = staticValueImports(read("features/access/AppAccessGate.tsx"));
    expect(gateImports.filter((specifier) => /identity|connection\//u.test(specifier))).toEqual([]);
  });

  it("loads every lazy route screen through a function-scoped require", () => {
    const lazyScreens = read("navigation/lazyRouteScreens.ts");
    expect(
      staticValueImports(lazyScreens).filter((specifier) => specifier.includes("features/")),
    ).toEqual([]);
    expect(lazyScreens).toContain('require("../features/threads/ThreadRouteScreen")');
    expect(lazyScreens).toContain('require("../features/threads/threadRoutePrewarm")');
  });

  it("warms the thread render path module by module, not only the route wrapper", () => {
    // Under inline requires, evaluating ThreadRouteScreen runs only the wrapper:
    // its ThreadDetailScreen import sits inside the render. The warm-up names
    // each module itself, so every entry must resolve and stay function-scoped.
    const prewarmFile = join(SRC, "features/threads/threadRoutePrewarm.ts");
    const specifiers = Array.from(
      readFileSync(prewarmFile, "utf8").matchAll(/\(\) => require\("([^"]+)"\)/gu),
      (match) => match[1]!,
    );
    expect(specifiers).toEqual(
      expect.arrayContaining([
        "./ThreadRouteScreen",
        "./ThreadDetailScreen",
        "./ThreadMessage",
        "./ThreadComposer",
      ]),
    );
    for (const specifier of specifiers) {
      const resolved = resolveSpecifier(specifier, prewarmFile);
      expect({ specifier, resolved: resolved !== null }).toEqual({ specifier, resolved: true });
      if (resolved?.startsWith("pkg:")) {
        expect(existsSync(join(MOBILE_ROOT, "node_modules", resolved.slice(4)))).toBe(true);
      }
    }
    expect(launchSpecifiers(prewarmFile)).toEqual([]);
    const reachable = [...staticGraph(LAUNCH_ENTRY).keys()].map(display);
    expect(reachable).not.toContain("apps/mobile/src/features/threads/threadRoutePrewarm.ts");
    expect(reachable).not.toContain("apps/mobile/src/features/threads/ThreadDetailScreen.tsx");
  });

  it("loads the command palette and its search the first time Command-K opens it", () => {
    const provider = read("features/keyboard/HardwareKeyboardCommandProvider.tsx");
    expect(provider).toContain('require("./CommandPalette")');
    const reachable = [...staticGraph(LAUNCH_ENTRY).keys()].map(display);
    expect(reachable).toContain(
      "apps/mobile/src/features/keyboard/HardwareKeyboardCommandProvider.tsx",
    );
    expect(
      chainsTo(LAUNCH_ENTRY, [
        /^apps\/mobile\/src\/features\/keyboard\/(?:CommandPalette\.tsx|commandPaletteModel\.ts)$/u,
        /^packages\/client-runtime\/src\/commandPalette\//u,
      ]),
    ).toEqual([]);
  });

  it("parses no shiki grammar or theme until a highlighter is needed", () => {
    const highlighter = read("features/review/shikiReviewHighlighter.ts");
    expect(
      staticValueImports(highlighter).filter((specifier) => specifier.startsWith("@shikijs/")),
    ).toEqual([]);
    const markdown = read("native/SelectableMarkdownText.ios.tsx");
    expect(staticValueImports(markdown).filter((specifier) => specifier.includes("shiki"))).toEqual(
      [],
    );
  });

  it("walks the launch graph the way Metro resolves an iOS bundle", () => {
    const reachable = [...staticGraph(LAUNCH_ENTRY).keys()].map(display);
    expect(reachable).toContain("apps/mobile/src/App.tsx");
    expect(reachable).toContain("apps/mobile/src/features/home/HomeRouteScreen.tsx");
    expect(reachable).toContain("apps/mobile/src/components/AppSymbol.ios.tsx");
    expect(reachable).toContain("packages/client-runtime/src/authorization/state.ts");
    expect(reachable).not.toContain("apps/mobile/src/components/AppSymbol.tsx");
    expect(reachable).not.toContain("apps/mobile/src/features/threads/ThreadRouteScreen.tsx");
    // Without this, a walker that silently stopped following imports would
    // pass every boundary below.
    expect(
      chainsTo("../../packages/mobile-core/src/hostedHub/runtime.ts", RELAY_E2EE_CRYPTO),
    ).not.toEqual([]);
  });

  it("reaches no Effect barrel and no contracts root from the launch entry", () => {
    expect(EFFECT_BARRELS).toContain("pkg:effect/rpc");
    expect(EFFECT_BARRELS).toContain("pkg:effect/reactivity");
    const reachable = [...staticGraph(LAUNCH_ENTRY).keys()].map(display);
    // The walker sees deep Effect modules, so an empty result is not a blind spot.
    expect(reachable).toContain("pkg:effect/reactivity/Atom");
    expect(reachable.filter((module) => EFFECT_BARRELS.has(module))).toEqual([]);
    expect(reachable).not.toContain("packages/contracts/src/index.ts");
  });

  it("loads thread alerts and expo-notifications only once alerts are on", () => {
    const reachable = [...staticGraph(LAUNCH_ENTRY).keys()].map(display);
    expect(reachable).toContain("apps/mobile/src/notifications/ThreadAlertsBridge.tsx");
    expect(
      chainsTo(LAUNCH_ENTRY, [
        /^pkg:expo-notifications$/u,
        /^apps\/mobile\/src\/notifications\/threadAlerts(?:\.logic)?\.ts$/u,
      ]),
    ).toEqual([]);
  });

  it("loads the widgets runtime only once the app is idle", () => {
    const reachable = [...staticGraph(LAUNCH_ENTRY).keys()].map(display);
    expect(reachable).toContain("apps/mobile/src/widgets/WidgetsBridge.tsx");
    // The walker follows the bridge's own imports, so an empty result is not a blind spot.
    expect(reachable).toContain("apps/mobile/src/navigation/idlePrewarm.ts");
    expect(chainsTo(LAUNCH_ENTRY, [/^apps\/mobile\/src\/widgets\/(?!WidgetsBridge)/u])).toEqual([]);
    expect(
      chainsTo("src/widgets/mobileWidgetsRuntime.tsx", [
        /^packages\/mobile-core\/src\/features\/widgets\/model\/widgetsRuntime\.ts$/u,
      ]),
    ).not.toEqual([]);
    // The sign-in screen empties the widgets with a module that loads none of their models.
    expect([...staticGraph("src/widgets/clearWidgets.ts").keys()].map(display)).toContain(
      "apps/mobile/src/widgets/rycoWidgetsNative.ts",
    );
    expect(
      chainsTo("src/widgets/clearWidgets.ts", [
        /^apps\/mobile\/src\/widgets\/mobileWidgetsRuntime\.tsx$/u,
        /^packages\/mobile-core\/src\/features\/widgets\/model\/(?:subscriptionUsageSnapshot|widgetsRuntime)\.ts$/u,
        /^packages\/client-runtime\/src\/usage\//u,
      ]),
    ).toEqual([]);
  });

  it("renders the project copy notice without loading the copy manager", () => {
    // The manager reads its stored copies with a synchronous SQLite read when it loads, and
    // brings the shared manager and the project copy schemas; the root host rendered it.
    const reachable = [...staticGraph(LAUNCH_ENTRY).keys()].map(display);
    expect(reachable).toContain("apps/mobile/src/features/projectCopy/ProjectCopyRuntimeHost.tsx");
    expect(reachable).toContain("apps/mobile/src/features/projectCopy/projectCopyNotice.ts");
    expect(
      chainsTo(LAUNCH_ENTRY, [
        /^apps\/mobile\/src\/features\/projectCopy\/mobileCopyManager\.ts$/u,
        /^packages\/client-runtime\/src\/projectCopy\/manager\.ts$/u,
      ]),
    ).toEqual([]);
  });

  it("clears the previous run's attachment files once the launch is idle", () => {
    // The clear deletes a folder of up to 160 files synchronously and loads expo-file-system with
    // the rpc barrel; at the first render it ran one microtask in. (The first write clears too.)
    const bootstrap = read("runtime/bootstrap.ts");
    const clear = bootstrap.indexOf("clearAttachmentFilesFromEarlierRuns()");
    expect(clear).toBeGreaterThan(-1);
    expect(bootstrap.lastIndexOf("runWhenIdle(() => {", clear)).toBeGreaterThan(
      bootstrap.lastIndexOf("});", clear),
    );
  });

  it("loads the Live Activity only after idle, once its switch was turned on", () => {
    const reachable = [...staticGraph(LAUNCH_ENTRY).keys()].map(display);
    expect(reachable).toContain("apps/mobile/src/liveActivity/LiveActivityBridge.tsx");
    expect(
      chainsTo(LAUNCH_ENTRY, [/^apps\/mobile\/src\/liveActivity\/(?!LiveActivityBridge)/u]),
    ).toEqual([]);
    // The walker sees the lazy module's own graph, so an empty result is not a blind spot.
    expect(
      chainsTo("src/liveActivity/mobileLiveActivity.tsx", [
        /^packages\/mobile-core\/src\/features\/widgets\/model\/liveActivityRuntime\.ts$/u,
      ]),
    ).not.toEqual([]);
    // The sign-in screen ends the cards with a module that loads neither the runtime nor the Inbox.
    expect([...staticGraph("src/liveActivity/endLiveActivities.ts").keys()].map(display)).toContain(
      "apps/mobile/src/widgets/rycoWidgetsNative.ts",
    );
    expect(
      chainsTo("src/liveActivity/endLiveActivities.ts", [
        /^apps\/mobile\/src\/liveActivity\/(?!endLiveActivities)/u,
        /^apps\/mobile\/src\/features\//u,
        /^packages\/mobile-core\/src\/features\//u,
        /^packages\/client-runtime\/src\/state\//u,
      ]),
    ).toEqual([]);
  });

  it("checks the push key at every launch without loading push alerts", () => {
    // ThreadAlertsBridge imports the install check lazily, on every launch; the
    // check itself must stay a keychain call and a storage read.
    expect(
      [...staticGraph("src/notifications/push/pushKeyCustody.ts").keys()].map(display),
    ).toContain("packages/mobile-core/src/platform/installCustody.ts");
    expect(
      chainsTo("src/notifications/push/pushKeyCustody.ts", [
        /^pkg:expo-notifications$/u,
        /^pkg:@noble\//u,
        /^packages\/shared\/src\/pushSeal\.ts$/u,
        /^packages\/client-runtime\/src\/notifications\//u,
        /^apps\/mobile\/src\/notifications\/push\/backgroundAlerts\w*\.ts$/u,
        /^packages\/mobile-core\/src\/features\/notifications\/(?!model\/pushKeyCustody\.ts$)/u,
      ]),
    ).toEqual([]);
    expect(chainsTo(LAUNCH_ENTRY, [/^apps\/mobile\/src\/notifications\/push\//u])).toEqual([]);
  });

  it("loads the hosted relay connection and E2EE session only with the hosted runtime", () => {
    expect(
      chainsTo(LAUNCH_ENTRY, [
        /^packages\/mobile-core\/src\/hostedHub\/(?:runtime|primaryConnection|relaySocket|accountE2eeAttempt|e2eeAttempt|e2eeSession)\.ts$/u,
        /^packages\/mobile-core\/src\/platform\/(?:e2eeTrustStore|e2eeRelayProvider|e2eeAgreementKey|e2eeClientPrekey|e2eeSecureStore|nativeE2ee)\.ts$/u,
        // The barrel re-exports the relay engine and its CBOR codec; launch
        // modules import the light subpaths instead.
        /^packages\/client-runtime\/src\/relay\/index\.ts$/u,
      ]),
    ).toEqual([]);
  });

  it("installs the crash recorder at launch without loading its file store or expo-updates", () => {
    const reachable = [...staticGraph(LAUNCH_ENTRY).keys()].map(display);
    expect(reachable).toEqual(
      expect.arrayContaining([
        "apps/mobile/src/diagnostics/fatalErrorRecorderEntry.ts",
        "apps/mobile/src/diagnostics/FatalRenderErrorBoundary.tsx",
        "packages/mobile-core/src/diagnostics/crashTextRedaction.ts",
      ]),
    );
    expect(chainsTo(LAUNCH_ENTRY, [/^pkg:expo-file-system$/u, /^pkg:expo-updates$/u])).toEqual([]);
  });

  it("keeps relay E2EE crypto (noble curves/hashes, CBOR) out of the pre-first-frame graph", () => {
    // Measured on the static graph: 75 modules, about 1.5 MiB of source, that a
    // direct-only launch never runs; only the lazily imported hosted runtime
    // may load them. This also needs the root `@ryco/client-runtime/authorization`
    // barrel to leave the native E2EE modules to its `authorization/e2ee` subpath.
    expect(chainsTo(LAUNCH_ENTRY, RELAY_E2EE_CRYPTO)).toEqual([]);
  });
});
