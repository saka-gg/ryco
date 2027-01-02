/**
 * Guards the lazy-import boundaries that keep optional feature code off the
 * server's boot path. Node evaluates an ES module's whole static import graph
 * before it runs, so a single static import can pull a heavy package back into
 * every boot; the bundler keeps `import()` boundaries as separate chunks.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { isBundledPatchedPackageImport, patchAddedExports } from "../scripts/patchedPackages.ts";

const serverRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = path.resolve(serverRoot, "../..");

interface WorkspacePackage {
  readonly dir: string;
  readonly exports: Readonly<Record<string, unknown>>;
}

const workspacePackages = new Map<string, WorkspacePackage>();
for (const dir of [
  "client-runtime",
  "contracts",
  "effect-acp",
  "effect-codex-app-server",
  "shared",
  "ssh",
  "tailscale",
]) {
  const packageDir = path.join(repoRoot, "packages", dir);
  const manifest = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8")) as {
    readonly name: string;
    readonly exports?: Record<string, unknown>;
  };
  workspacePackages.set(manifest.name, { dir: packageDir, exports: manifest.exports ?? {} });
}

// Static `import`/`export ... from` statements and side-effect imports. Type-only
// imports are erased, and `import()` expressions are lazy chunk boundaries.
const STATIC_IMPORT =
  /(?:^|\n)\s*(?:import|export)\s+(?!type\s)([^;]*?)\s+from\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']/g;

function resolveWorkspaceExport(specifier: string): string | null {
  for (const [name, workspacePackage] of workspacePackages) {
    if (specifier !== name && !specifier.startsWith(`${name}/`)) continue;
    const subpath = specifier === name ? "." : `./${specifier.slice(name.length + 1)}`;
    let target = workspacePackage.exports[subpath];
    while (typeof target === "object" && target !== null) {
      const conditions = target as Record<string, unknown>;
      target = conditions.import ?? conditions.default ?? conditions.types;
    }
    return typeof target === "string" ? path.resolve(workspacePackage.dir, target) : null;
  }
  return null;
}

function resolveRelative(specifier: string, importer: string): string | null {
  const base = path.resolve(path.dirname(importer), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const DYNAMIC_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

/**
 * The static import closure of `entry`: workspace files plus external
 * specifiers. With `dynamic`, `import("...")` edges are followed too: everything
 * the server can load.
 */
function staticGraph(entry: string, options?: { readonly dynamic?: boolean }) {
  const files = new Set<string>();
  const externals = new Set<string>();
  const pending = [path.resolve(serverRoot, entry)];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    if (!/\.(?:ts|tsx|js|mjs)$/u.test(file)) continue;
    const source = readFileSync(file, "utf8");
    const specifiers = [...source.matchAll(STATIC_IMPORT)].flatMap((match) => {
      const clause = match[1]?.trim();
      if (clause !== undefined && /^\{\s*(?:type\s+[\w$]+\s*,?\s*)+\}$/u.test(clause)) return [];
      return [(match[2] ?? match[3])!];
    });
    if (options?.dynamic) {
      for (const match of source.matchAll(DYNAMIC_IMPORT)) specifiers.push(match[1]!);
    }
    for (const specifier of specifiers) {
      const resolved = specifier.startsWith(".")
        ? resolveRelative(specifier, file)
        : resolveWorkspaceExport(specifier);
      if (resolved === null) {
        if (!specifier.startsWith(".")) externals.add(specifier);
        continue;
      }
      pending.push(resolved);
    }
  }
  const relativeFiles = [...files].map((file) => path.relative(repoRoot, file));
  return { files: relativeFiles, externals: [...externals] };
}

/** Provider SDK packages, each tens of megabytes of evaluated code (or a native binary). */
const PROVIDER_SDKS =
  /^(?:@anthropic-ai\/(?:claude-agent-sdk|sdk)|@github\/copilot-sdk|@opencode-ai\/sdk)(?:\/|$)/u;

describe("server boot import boundaries", () => {
  it("bundles every dependency it imports through an export only a repo patch adds", () => {
    // npm installs of the published `ryco-cli` get upstream packages: an
    // external import of a patch-added export fails at startup there.
    const patchAdded = patchAddedExports();
    expect(patchAdded.size).toBeGreaterThan(0);
    const graph = staticGraph("src/bin.ts", { dynamic: true });
    const unbundled = graph.externals.filter(
      (specifier) => patchAdded.has(specifier) && !isBundledPatchedPackageImport(specifier),
    );
    expect(unbundled).toEqual([]);
  });

  it("keeps the process entry free of the server graph", () => {
    const graph = staticGraph("src/bin.ts");
    // A node update's preflight handshake and the service-start check that loads the boot guard
    // (bootGuard.ts, through import()) run before the server graph: node builtins only.
    expect(graph.files.toSorted()).toEqual([
      "apps/server/src/agentControl/stdioProxyProtocol.ts",
      "apps/server/src/bin.ts",
      "apps/server/src/compileCache.ts",
      "apps/server/src/nodeUpdate/updateProtocol.ts",
      "apps/server/src/service/nodeServiceManager.ts",
    ]);
    expect(graph.externals.toSorted()).toEqual(["node:fs", "node:module"]);
  });

  it("rolls back a node update without loading what it guards", () => {
    // The boot guard runs before the server graph, so that a release that cannot load it is
    // still rolled back; the update itself (cliUpdate.ts) stays off the serve path.
    const guard = staticGraph("src/nodeUpdate/bootGuard.ts");
    expect(guard.files.toSorted()).toEqual([
      "apps/server/src/nodeUpdate/bootGuard.ts",
      "apps/server/src/nodeUpdate/updateProtocol.ts",
    ]);
    expect(guard.externals.every((specifier) => specifier.startsWith("node:"))).toBe(true);
    const serve = staticGraph("src/cliMain.ts");
    expect(
      serve.files.filter((file) =>
        /^apps\/server\/src\/nodeUpdate\/(?:bootGuard|cliUpdate|preflight|processes)\.ts$/u.test(
          file,
        ),
      ),
    ).toEqual([]);
  });

  it("loads the Agent Control stdio proxy without the server graph", () => {
    const graph = staticGraph("src/agentControl/stdioProxy.ts");
    expect(graph.files.length).toBeLessThan(10);
    expect(graph.files.some((file) => file.startsWith("packages/"))).toBe(false);
  });

  it("keeps heavy optional packages off the serve path", () => {
    const graph = staticGraph("src/cliMain.ts");
    // Image processing loads on first use (`loadSharp`).
    expect(graph.externals).not.toContain("sharp");
    // The patch parser loads with the first turn diff summary; the package root pulls in shiki
    // and its grammars.
    expect(graph.externals.filter((specifier) => specifier.startsWith("@pierre/diffs"))).toEqual(
      [],
    );
    // Provider SDKs load with their driver's adapter (chat forks read resume cursors from the
    // SDK-free cursor modules).
    expect(graph.externals.filter((specifier) => PROVIDER_SDKS.test(specifier))).toEqual([]);
    // The OpenCode 2 client loads with the 2.x facade.
    expect(graph.externals.filter((specifier) => specifier.startsWith("@opencode/"))).toEqual([]);
    // Protocol schemas load with the Codex/ACP features that use them, and so do the error
    // classes chat forks classify Codex request failures with (with the native fork code).
    expect(
      graph.files.filter((file) => file.startsWith("packages/effect-codex-app-server/")),
    ).toEqual([]);
    expect(graph.files.filter((file) => file.startsWith("packages/effect-acp/"))).toEqual([]);
    // `ryco remote` client stores load with that command only.
    expect(
      graph.externals.filter((specifier) => /^(?:react|zustand)(?:\/|$)/u.test(specifier)),
    ).toEqual([]);
  });

  it("loads the selected thread publication gate only on explicit staging use", () => {
    const target = "apps/server/src/hubConnector/SelectedStatusPublicationGate.ts";
    expect(staticGraph("src/cliMain.ts").files).not.toContain(target);
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(target);
  });

  it("loads native desktop claim handlers on the first claim request", () => {
    const target = "apps/server/src/hubConnector/desktopNativeNodeClaimRequest.ts";
    expect(staticGraph("src/cliMain.ts").files).not.toContain(target);
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(target);
  });

  it("loads the working-tree comparison with its first read", () => {
    // GitComparison imports it with import(): committed comparisons never build its scratch index.
    const target = "apps/server/src/vcs/GitWorkingTreeComparison.ts";
    expect(staticGraph("src/cliMain.ts").files).not.toContain(target);
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(target);
  });

  it("loads the pull request watch fingerprint with the GitHub client", () => {
    // Its query, decoder and batching board ride with GitHubCli, which loads on first GitHub
    // use; the row reads that stand on it load with the first row read.
    const graph = staticGraph("src/cliMain.ts");
    expect(
      graph.files.filter((file) =>
        /\/sourceControl\/(?:gitHubPullRequestWatchFingerprint|gitHubPullRequestFingerprintBoard|changeRequestRowRevalidation)\.ts$/u.test(
          file,
        ),
      ),
    ).toEqual([]);
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/sourceControl/changeRequestRowRevalidation.ts",
    );
  });

  it("loads the pull request watch sweep after the server serves", () => {
    // Only the thin service layer is on the serve path; the sweep, its host-read adapters and
    // the shared decision rules load through import() once commands are admitted.
    const graph = staticGraph("src/cliMain.ts");
    expect(
      graph.files.filter((file) =>
        /(?:\/sourceControl\/(?:pullRequestWatchSweep|pullRequestWatchObservation)|\/persistence\/wakeStartDelivery|packages\/shared\/src\/pullRequestWatch)\.ts$/u.test(
          file,
        ),
      ),
    ).toEqual([]);
    expect(graph.files).toContain("apps/server/src/sourceControl/PullRequestWatchService.ts");
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/sourceControl/pullRequestWatchSweep.ts",
    );
  });

  it("loads the command watch runner, its rules, its SQL and its tools after the server serves", () => {
    // Only the thin service layer and the two loaders are on the serve path; the runner, the
    // decider's command watch rules, the projection SQL, the Agent Control tools and the shared
    // run rules (with the output sanitiser) load through import().
    const lazy =
      /(?:apps\/server\/src\/(?:commandWatch\/commandWatchRuntime|orchestration\/commandWatchUpdates|persistence\/commandWatchProjection|agentControl\/Mcp\/commandWatchTools)|packages\/shared\/src\/(?:commandWatch|untrustedText))\.ts$/u;
    const graph = staticGraph("src/cliMain.ts");
    expect(graph.files.filter((file) => lazy.test(file))).toEqual([]);
    expect(graph.files).toContain("apps/server/src/commandWatch/CommandWatchService.ts");
    expect(
      staticGraph("src/cliMain.ts", { dynamic: true })
        .files.filter((file) => lazy.test(file))
        .toSorted(),
    ).toEqual([
      "apps/server/src/agentControl/Mcp/commandWatchTools.ts",
      "apps/server/src/commandWatch/commandWatchRuntime.ts",
      "apps/server/src/orchestration/commandWatchUpdates.ts",
      "apps/server/src/persistence/commandWatchProjection.ts",
      "packages/shared/src/commandWatch.ts",
      "packages/shared/src/untrustedText.ts",
    ]);
  });

  it("loads the project bot rules with a node's first bot", () => {
    const target = "apps/server/src/orchestration/projectBot.ts";
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot).not.toContain(target);
    expect(boot).toContain("apps/server/src/orchestration/projectBotLoader.ts");
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(target);
  });

  it("loads connected apps' operations with an app's first request", () => {
    // The Hub connector (itself loaded after the router serves) hands each request to them
    // through import(); boot carries only the capability rules the validator shares.
    const operations = /^apps\/server\/src\/hubApps\//u;
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot.filter((file) => operations.test(file))).toEqual([]);
    // Startup checks for failed or cancelled starts need neither of the full run readers.
    expect(boot).not.toContain("apps/server/src/persistence/exactThreadRun.ts");
    expect(boot).not.toContain("apps/server/src/persistence/delegatedRunStatus.ts");
    expect(boot).toContain("apps/server/src/agentControl/connectedApps.ts");
    const connector = staticGraph("src/hubConnector/HubConnectorLive.ts").files;
    expect(connector.filter((file) => operations.test(file))).toEqual([]);
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/hubApps/handleHubAppCall.ts",
    );
  });

  it("loads the native fork copies with the first native fork", () => {
    // Acceptance needs only the configuration fingerprint; the Codex and Claude copy code loads
    // with the first native fork, pin or cleanup.
    const graph = staticGraph("src/cliMain.ts");
    expect(graph.files).toContain("apps/server/src/threadFork/nativeForkFingerprint.ts");
    expect(graph.files).not.toContain("apps/server/src/threadFork/nativeFork.ts");
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/threadFork/nativeFork.ts",
    );
  });

  it("loads the carried fork checks and acceptance with the first carried fork", () => {
    // The fork service at boot only hands its helpers over and calls import(); the checks, the
    // acceptance and the shared carried rules load with the first `threads.forkCarried`.
    const lazy =
      /(?:apps\/server\/src\/threadFork\/carriedFork|packages\/shared\/src\/carriedFork)\.ts$/u;
    const graph = staticGraph("src/cliMain.ts");
    expect(graph.files.filter((file) => lazy.test(file))).toEqual([]);
    expect(graph.files).toContain("apps/server/src/threadFork/Layers/ThreadFork.ts");
    expect(
      staticGraph("src/cliMain.ts", { dynamic: true })
        .files.filter((file) => lazy.test(file))
        .toSorted(),
    ).toEqual(["apps/server/src/threadFork/carriedFork.ts", "packages/shared/src/carriedFork.ts"]);
  });

  it("keeps optional feature stacks off the serve path", () => {
    const graph = staticGraph("src/cliMain.ts");
    const reached = (pattern: RegExp) => graph.files.filter((file) => pattern.test(file));
    // Test helpers (replay transports, tripwires, fakes) and captured fixtures never load, not
    // even lazily.
    expect(
      staticGraph("src/bin.ts", { dynamic: true }).files.filter((file) =>
        /\/(?:testUtils|testFixtures)\//u.test(file),
      ),
    ).toEqual([]);
    // Only the turn lifecycle stays eager. Load guidance with a Computer turn
    // and the native tools when Desktop supplies a native bridge.
    expect(reached(/^apps\/server\/src\/computer\//u).toSorted()).toEqual([
      "apps/server/src/computer/computerTurnLifecycle.ts",
      "apps/server/src/computer/computerVisibleUse.ts",
    ]);
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/computer/tools/computerGuidance.ts",
    );
    // The Hub connector, key custody and relay E2EE build after the router serves.
    expect(
      reached(
        /^apps\/server\/src\/hubConnector\/(?:HubConnector|HubConnectorLive|HubIdentityRuntime|NodeE2ee\w*)\.ts$/u,
      ),
    ).toEqual([]);
    expect(reached(/^packages\/shared\/src\/relayE2ee(?!Constants)/u)).toEqual([]);
    expect(graph.externals.filter((specifier) => specifier.startsWith("@noble/"))).toEqual([]);
    // The SSH device backend and its host protocol load only when a node configures an SSH
    // device host.
    expect(
      reached(/^apps\/server\/src\/device\/(?:SshDeviceBackend|deviceHostProtocol)\.ts$/u),
    ).toEqual([]);
    // Forge failure classification loads with the forge clients. Only the import-free HTTP
    // status and header helpers the eager Forgejo client reads are on the serve path.
    expect(
      reached(/^apps\/server\/src\/sourceControl\/forge(?:Failure|HttpRateLimit)\.ts$/u),
    ).toEqual(["apps/server/src/sourceControl/forgeHttpRateLimit.ts"]);
    // The forge rate-limit pause loads with the providers it guards. Only the import-free
    // refusal check the boot-path caches read is on the serve path.
    expect(
      reached(/^apps\/server\/src\/sourceControl\/forge(?:RateLimit|RequestPaused)\.ts$/u),
    ).toEqual(["apps/server/src/sourceControl/forgeRequestPaused.ts"]);
    // Source-control clients load with the provider that uses them (Forgejo answers
    // synchronous remote detection and stays eager).
    expect(
      reached(
        /^apps\/server\/src\/sourceControl\/(?:GitHubCli|GitLabCli|BitbucketApi|AzureDevOpsCli|gitHubPullRequests|gitLabMergeRequests|bitbucketPullRequests|azureDevOpsPullRequests)\.ts$/u,
      ),
    ).toEqual([]);
    // Database backups load once a migration is pending, their background pass runs or a
    // `ryco db` command runs (dbRun.ts); startup only needs databaseBackupPolicy.ts.
    expect(
      reached(/^apps\/server\/src\/(?:persistence\/databaseBackups|cliDb\/dbRun)\.ts$/u),
    ).toEqual([]);
    // Storage cleanup loads its checks and removal on first use: the status check and the
    // quarantined removal, and the cache folder (node_modules) check and background purge.
    expect(
      reached(/^apps\/server\/src\/storage\/(?:cacheFolders|quarantineRemoval)\.ts$/u),
    ).toEqual([]);
    // Merge proofs for checkout removal (squash-merged pull requests, the remote default
    // branch) load with the first checkout whose branch the project HEAD lacks.
    expect(reached(/^apps\/server\/src\/sourceControl\/checkoutMergeProver\.ts$/u)).toEqual([]);
    // OpenCode 2.x support (facade, mappings, event translation) loads once a server is detected
    // as 2.x.
    expect(reached(/^apps\/server\/src\/provider\/openCodeV2\w*\.ts$/u)).toEqual([]);
    // The OpenCode MCP config adapter loads with the first MCP settings or Agent Control call
    // that reaches OpenCode.
    expect(reached(/^apps\/server\/src\/mcp\/adapters\/OpenCodeMcpConfig\.ts$/u)).toEqual([]);
    // Provider sign-in flows load with the first sign-in call; boot carries only the facade.
    expect(reached(/^apps\/server\/src\/provider\/signIn\//u)).toEqual([
      "apps/server/src/provider/signIn/ProviderSignIn.ts",
    ]);
    // The preview browser's launcher loads with the first HTML preview or measurement (and with
    // node browser tabs); boot carries the render service and the pinned browser's install.
    expect(
      reached(
        /^apps\/server\/src\/htmlRender\/(?:headlessChrome|cdpPipeBrowser|cdpFrameReader|publicProxy)\.ts$/u,
      ),
    ).toEqual([]);
    // Node browser tabs load with the first node browser call or frame socket; boot carries only
    // the facade, the frame route and the registry of handed-off desktop tabs (types and a
    // setter; their source loads with the first remote view).
    expect(reached(/^apps\/server\/src\/nodeBrowser\//u).toSorted()).toEqual([
      "apps/server/src/nodeBrowser/NodeBrowser.ts",
      "apps/server/src/nodeBrowser/handoffTabs.ts",
      "apps/server/src/nodeBrowser/nodeBrowserRoute.ts",
    ]);
    expect(staticGraph("src/bin.ts", { dynamic: true }).files).toContain(
      "apps/server/src/nodeBrowser/nodeBrowserRuntime.ts",
    );
    // Agent-advertised slash commands are normalized in the driver chunks that receive them.
    expect(
      reached(/^apps\/server\/src\/provider\/(?:providerSlashCommands|openCodeCommands)\.ts$/u),
    ).toEqual([]);
    // The heap snapshot writer loads with the first SIGUSR2, the event-loop stall history reader
    // with the first Diagnostics snapshot.
    expect(
      reached(/^apps\/server\/src\/observability\/(?:HeapSnapshot|EventLoopStallHistory)\.ts$/u),
    ).toEqual([]);
    // Recreating a recorded checkout (Restore, or a turn start that finds it missing) loads its
    // routine and Git's registration rule on first use.
    expect(
      reached(
        /^apps\/server\/src\/(?:workspace\/checkoutRecreation|vcs\/worktreeRegistrationReplacement)\.ts$/u,
      ),
    ).toEqual([]);
    // The OTEL variable resolver and the OTLP exporters load only when an export is configured,
    // and the `ryco trace summary` implementation only when that command runs.
    expect(
      reached(
        /^apps\/server\/src\/(?:observability\/(?:OtelEnvironmentResolver|OtlpExporters)|cliTrace\/(?:traceRun|traceSummary))\.ts$/u,
      ),
    ).toEqual([]);
    // The usage pipeline loads with the first usage summary, or shortly after boot on a node that
    // has downloaded rates before. Storage cleanup protects provider history paths eagerly.
    expect(reached(/^apps\/server\/src\/usage\//u).toSorted()).toEqual([
      "apps/server/src/usage/UsageServiceDeferred.ts",
      "apps/server/src/usage/UsageServiceTag.ts",
      "apps/server/src/usage/usageDay.ts",
      "apps/server/src/usage/usageProtectedPaths.ts",
    ]);
    // The ACP runtime loads with its drivers, the ACP Registry catalog with the first registry
    // search or install.
    expect(reached(/^apps\/server\/src\/provider\/acp\//u)).toEqual([]);
    // Agent device tool actions, evidence, waits, logs and the driving guide load with the first
    // device tool call, the tool catalogue with the first `tools/list`; Agent Control's
    // ryco_device and its consent index where devices exist.
    expect(
      reached(
        /^apps\/server\/src\/(?:device\/(?:deviceObservation|deviceUiSnapshot|deviceLogs)|providerTools\/deviceTool(?:Actions|Guidance|Definitions)|agentControl\/(?:Mcp\/deviceRoutineTools|deviceControlConsent))\.ts$/u,
      ),
    ).toEqual([]);
    // The follow-up queue drain loads once commands are admitted; the boot path holds only its
    // layer (and the decider's and projector's queue rules).
    expect(reached(/^apps\/server\/src\/orchestration\/serverQueueDrainRuntime\.ts$/u)).toEqual([]);
    // Delegation slots load with the first queue held for one (a capped ryco_create_threads).
    expect(reached(/^apps\/server\/src\/agentControl\/delegationSlotRuntime\.ts$/u)).toEqual([]);
    // The provider update runner (with its unattended pinning and release-age rules) loads with
    // the first update, the host-wide provider install lock (and its busy markers) with the first
    // install, provider session start or busy period; boot carries their facades.
    expect(
      reached(
        /^apps\/server\/src\/provider\/provider(?:InstallLock|MaintenanceRunnerRuntime|UpdatePinning|ReleaseAge)\.ts$/u,
      ),
    ).toEqual([]);
    expect(graph.files).toContain("apps/server/src/provider/Layers/ProviderInstallLock.ts");
    expect(graph.files).toContain("apps/server/src/provider/providerMaintenanceRunner.ts");
    const reachable = staticGraph("src/cliMain.ts", { dynamic: true }).files;
    expect(reachable).toContain("apps/server/src/provider/providerInstallLock.ts");
    expect(reachable).toContain("apps/server/src/provider/providerMaintenanceRunnerRuntime.ts");
    // Forgejo's review, merge readiness and diff line code loads with its pull request page API,
    // the first time a Forgejo pull request is listed, opened or changed. The eager client keeps
    // only the draft title rule (forgejoPullRequests.ts).
    expect(
      reached(
        /^apps\/server\/src\/sourceControl\/forgejo(?:PullRequestActivity|PullRequestMutations|PullRequestReadiness|DiffLines)\.ts$/u,
      ),
    ).toEqual([]);
    // The setup guide and node manager load when `ryco setup`, `ryco config edit` or a bare
    // `ryco` in a terminal opens them; the turn diff parser with the first turn diff summary.
    expect(
      reached(/^apps\/server\/src\/(?:cliSetup\/(?:setupFlow|machine)|checkpointing\/Diffs)\.ts$/u),
    ).toEqual([]);
    const loadable = staticGraph("src/bin.ts", { dynamic: true }).files;
    for (const file of [
      "apps/server/src/sourceControl/forgejoPullRequestMutations.ts",
      "apps/server/src/cliSetup/setupFlow.ts",
      "apps/server/src/checkpointing/Diffs.ts",
    ]) {
      expect(loadable).toContain(file);
    }
    // Unattended updates: boot holds the interaction clock (the RPC writes it), the counter that
    // clones, checkouts and storage cleanup write, the launcher, which loads the window and the
    // updaters only once a node's owner turns them on, and the small reporter that tells a
    // desktop app the setting from the start.
    expect(reached(/^apps\/server\/src\/updates\//u).toSorted()).toEqual([
      "apps/server/src/updates/ClientInteraction.ts",
      "apps/server/src/updates/desktopAppUpdatePolicy.ts",
      "apps/server/src/updates/restartSensitiveWork.ts",
      "apps/server/src/updates/unattendedUpdatesLauncher.ts",
    ]);
    expect(reachable).toEqual(
      expect.arrayContaining([
        "apps/server/src/updates/unattendedUpdates.ts",
        "apps/server/src/updates/providerAutoUpdater.ts",
        "apps/server/src/updates/nodeAutoUpdater.ts",
        "apps/server/src/updates/nodeAutoSkip.ts",
        "apps/server/src/updates/updateWindow.ts",
      ]),
    );
  });

  it("loads the copy of Ryco's data into Ryco Nightly only when one was asked for", () => {
    // Boot checks for the request (flavorImportStartup.ts); the copy, its table policy and the
    // backup code it uses load with import().
    const graph = staticGraph("src/cliMain.ts");
    expect(graph.files).toContain("apps/server/src/flavorImportStartup.ts");
    expect(graph.files.filter((file) => file.startsWith("apps/server/src/flavorImport/"))).toEqual(
      [],
    );
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/flavorImport/consumeFlavorImport.ts",
    );
  });

  it("loads the repository clone runner with the first clone", () => {
    const graph = staticGraph("src/cliMain.ts");
    expect(graph.files).toContain(
      "apps/server/src/sourceControl/SourceControlRepositoryService.ts",
    );
    expect(graph.files).not.toContain("apps/server/src/sourceControl/gitCloneRun.ts");
  });

  it("loads the cross-repository involvement read on its first call", () => {
    // `sourceControl.listInvolvedChangeRequests` imports it with import(); a static import
    // anywhere on the serve path would put it in every boot.
    const graph = staticGraph("src/cliMain.ts");
    expect(
      graph.files.filter((file) =>
        /^apps\/server\/src\/sourceControl\/involvedChangeRequests\.ts$/u.test(file),
      ),
    ).toEqual([]);
    // It is reachable at all (the handler's import() points at the file this test guards).
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/sourceControl/involvedChangeRequests.ts",
    );
  });

  it("loads the open-file watch with its first subscription", () => {
    // `projects.subscribeFileChanges` imports it with import(); a static import anywhere on the
    // serve path would put it in every boot.
    const watch = "apps/server/src/workspace/workspaceFileWatch.ts";
    expect(staticGraph("src/cliMain.ts").files).not.toContain(watch);
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(watch);
  });

  it("loads the thread window trimming with the first window over the size limit", () => {
    const trimming = "apps/server/src/ws/threadWindowByteBudget.ts";
    expect(staticGraph("src/cliMain.ts").files).not.toContain(trimming);
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(trimming);
  });

  it("loads the background task evidence with the first thread window, the index refresh with the first new worktree", () => {
    const lazy = [
      "apps/server/src/orchestration/backgroundTaskEvidence.ts",
      "apps/server/src/vcs/worktreeIndexRefresh.ts",
    ];
    const boot = staticGraph("src/cliMain.ts").files;
    expect(lazy.filter((file) => boot.includes(file))).toEqual([]);
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toEqual(
      expect.arrayContaining(lazy),
    );
  });

  it("loads the thread local server monitor with its first subscription or stop", () => {
    // `threads.subscribeLocalServers` and `threads.stopLocalServer` import it with import(); the
    // spawn sites load only the marker helper.
    const monitor = [
      "apps/server/src/localServers/threadLocalServerMonitor.ts",
      "apps/server/src/localServers/localServerScan.ts",
      "apps/server/src/localServers/linuxProcScan.ts",
      "apps/server/src/localServers/localServerTitles.ts",
    ];
    const boot = staticGraph("src/cliMain.ts").files;
    expect(monitor.filter((file) => boot.includes(file))).toEqual([]);
    expect(boot).toContain("apps/server/src/localServers/threadAttributionEnv.ts");
    const reachable = staticGraph("src/cliMain.ts", { dynamic: true }).files;
    expect(monitor.filter((file) => reachable.includes(file))).toEqual(monitor);
  });

  it("loads user action requests (open, answer, wait, expiry) on first use, never at boot", () => {
    // A surface's tool and the owner's answer load the module through import(); the boot path
    // keeps the activity kinds, the derivation the pending-input count reads and the surfaces'
    // tiny hook registry.
    const userActionRequests = [
      "apps/server/src/userActionRequests/userActionRequests.ts",
      "packages/shared/src/userActionRequests.ts",
      // Shared with secret requests: locks, expiry timers, restart rescheduling.
      "apps/server/src/nodeRequests/nodeRequestLifecycle.ts",
      // The browser's hand-off (`ryco_browser` action `handoff`) and its rules.
      "apps/server/src/agentControl/Mcp/browserHandoffTool.ts",
      // The owner's remote view of a handed-off tab; the boot path keeps only its registry.
      "apps/server/src/agentControl/Mcp/browserHandoffRemoteView.ts",
      "apps/server/src/nodeBrowser/handoffTunnelViewer.ts",
      "packages/shared/src/browserHandoff.ts",
      "packages/contracts/src/browserHandoff.ts",
    ];
    const boot = staticGraph("src/cliMain.ts").files;
    expect(userActionRequests.filter((file) => boot.includes(file))).toEqual([]);
    expect(boot).toContain("apps/server/src/ws/userActionRequestRpc.ts");
    const reachable = staticGraph("src/cliMain.ts", { dynamic: true }).files;
    expect(userActionRequests.filter((file) => reachable.includes(file))).toEqual(
      userActionRequests,
    );
  });

  it("loads the token-saving plugins' catalogue, checks and installers on first use, never at boot", () => {
    const plugins = ["apps/server/src/opinionatedPlugins.ts"];
    const boot = staticGraph("src/cliMain.ts").files;
    expect(plugins.filter((file) => boot.includes(file))).toEqual([]);
    const reachable = staticGraph("src/cliMain.ts", { dynamic: true }).files;
    expect(plugins.filter((file) => reachable.includes(file))).toEqual(plugins);
  });

  it("loads secret requests (tool, answer, dotenv writer) on first use, never at boot", () => {
    // `ryco_request_secret` loads through `withLazyAgentControlTools`, the owner's answer and the
    // restart's expiry timers through import(); the boot path keeps the activity kinds and the
    // request derivation the pending-input count reads (`@ryco/shared/secretRequestState`). The
    // answer's connection check loads with it: boot only records the connection's facts on the
    // principal.
    const secretRequests = [
      "apps/server/src/agentControl/Mcp/secretRequestTools.ts",
      "apps/server/src/secretRequests/secretRequests.ts",
      "apps/server/src/secretRequests/dotenvSink.ts",
      "apps/server/src/ws/rpcConnectionPath.ts",
      "packages/shared/src/secretRequests.ts",
    ];
    const boot = staticGraph("src/cliMain.ts").files;
    expect(secretRequests.filter((file) => boot.includes(file))).toEqual([]);
    expect(boot).toContain("apps/server/src/ws/secretRequestRpc.ts");
    const reachable = staticGraph("src/cliMain.ts", { dynamic: true }).files;
    expect(secretRequests.filter((file) => reachable.includes(file))).toEqual(secretRequests);
  });

  it("loads the agent terminal tool, its emulator and its runtime on first use, never at boot", () => {
    // `ryco_terminal` loads through `withLazyAgentControlTools`; the headless xterm.js, the
    // per-terminal mirrors and the activity rules load with it. The shell integration scripts
    // load with the first spawn, the tty flag reader with the first activity check.
    const terminalTools = [
      "apps/server/src/terminal/shellIntegration.ts",
      "apps/server/src/terminal/ttyInputMode.ts",
      "apps/server/src/agentControl/Mcp/terminalTools.ts",
      "apps/server/src/terminal/agent/AgentTerminals.ts",
      "apps/server/src/terminal/agent/mirror.ts",
      "apps/server/src/terminal/agent/activity.ts",
      "apps/server/src/terminal/agent/render.ts",
      "apps/server/src/terminal/agent/keys.ts",
    ];
    const graph = staticGraph("src/cliMain.ts");
    expect(terminalTools.filter((file) => graph.files.includes(file))).toEqual([]);
    expect(graph.externals).not.toContain("@xterm/headless");
    const reachable = staticGraph("src/cliMain.ts", { dynamic: true }).files;
    expect(terminalTools.filter((file) => reachable.includes(file))).toEqual(terminalTools);
  });

  it("loads the agents' usage limits read and its limit presentation on the first call", () => {
    const usageLimits = [
      "apps/server/src/agentControl/Mcp/usageLimits.ts",
      "packages/client-runtime/src/usage/limits.ts",
    ];
    const boot = staticGraph("src/cliMain.ts").files;
    expect(usageLimits.filter((file) => boot.includes(file))).toEqual([]);
    const reachable = staticGraph("src/cliMain.ts", { dynamic: true }).files;
    expect(usageLimits.filter((file) => reachable.includes(file))).toEqual(usageLimits);
  });

  it("keeps the direct GitHub API transport behind the GitHub client's import()", () => {
    const graph = staticGraph("src/cliMain.ts");
    expect(
      graph.files.filter((file) =>
        /^apps\/server\/src\/sourceControl\/gitHub(?:Api|ApiTestServer|Credentials)\.ts$/u.test(
          file,
        ),
      ),
    ).toEqual([]);
  });

  it("loads the thread git metadata sync with the first provider event that can use it", () => {
    const graph = staticGraph("src/cliMain.ts");
    // The reactor layer at boot is only an event filter and an import(); the sync, its rules,
    // the command classifier and the tool-command reader load with the first turn.
    expect(
      graph.files.filter((file) =>
        /^(?:apps\/server\/src\/orchestration\/threadGitMetadata(?:Runtime)?|packages\/shared\/src\/(?:vcsCommand|toolActivity))\.ts$/u.test(
          file,
        ),
      ),
    ).toEqual([]);
  });

  it("keeps the cross-node project copy's lazy chunks from statically importing boot tool and identity modules", () => {
    // A lazy chunk's static import of a module the boot graph also holds can make the bundler
    // split boot modules into extra chunks (about 18 KB of boot bytes for these two). Shared
    // pieces live in leaf modules (`toolFailure.ts`, `modelSelectionToolSchema.ts`,
    // `gitRemoteListing.ts`); the MCP submit and replay come in through the tools' deps.
    const shared =
      /^apps\/server\/src\/(?:agentControl\/Mcp\/(?:tools|threadReads)|project\/Layers\/RepositoryIdentityResolver)\.ts$/u;
    for (const entry of [
      "src/agentControl/Mcp/projectCopyTools.ts",
      "src/projectCopy/Layers/ProjectCopyServices.ts",
    ]) {
      expect(staticGraph(entry).files.filter((file) => shared.test(file))).toEqual([]);
    }
  });
});

/** Static imports of a built ES chunk (rolldown output keeps them at top level). */
const CHUNK_STATIC_IMPORT = /^(?:import|export)\s[^;]*?from\s*"([^"]+)";|^import\s*"([^"]+)";/gmu;

function builtStaticClosure(entry: string) {
  const chunks = new Set<string>();
  const externals = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const chunk = pending.pop()!;
    if (chunks.has(chunk)) continue;
    chunks.add(chunk);
    for (const match of readFileSync(chunk, "utf8").matchAll(CHUNK_STATIC_IMPORT)) {
      const specifier = (match[1] ?? match[2])!;
      if (specifier.startsWith(".")) pending.push(path.resolve(path.dirname(chunk), specifier));
      else externals.add(specifier);
    }
  }
  return { chunks: [...chunks], externals: [...externals] };
}

const builtEntry = path.join(serverRoot, "dist/bin.mjs");
// Only a bundle built from the current entry shim is meaningful here.
const hasCurrentBuild =
  existsSync(builtEntry) && readFileSync(builtEntry, "utf8").includes("enableCompileCache");
// CI's build job sets this after building the server: the built-bundle suites must run there
// instead of skipping silently.
const requireBuild = process.env.RYCO_REQUIRE_SERVER_BUILD === "1";

describe.runIf(requireBuild)("built server bundle presence", () => {
  it("finds a server bundle built from the current entry shim", () => {
    expect(hasCurrentBuild).toBe(true);
  });
});

describe.skipIf(!hasCurrentBuild)("built server bundle", () => {
  it("keeps sharp, the @pierre/diffs root, provider SDKs and the Codex schema out of the boot chunks", () => {
    const entryClosure = builtStaticClosure(builtEntry);
    expect(entryClosure.chunks).toEqual([builtEntry]);

    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    expect(cliChunk).toBeDefined();
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    expect(serve.externals).not.toContain("sharp");
    expect(serve.externals).not.toContain("@pierre/diffs");
    expect(serve.externals.filter((specifier) => PROVIDER_SDKS.test(specifier))).toEqual([]);
    // Bundled: only its patch exposes the parser (see `scripts/patchedPackages.ts`).
    expect(serve.externals.filter((specifier) => specifier.startsWith("@pierre/diffs"))).toEqual(
      [],
    );
    for (const chunk of serve.chunks) {
      // A type name only the generated Codex protocol schema defines.
      expect(readFileSync(chunk, "utf8")).not.toContain("V2ListMcpServerStatusResponse");
    }
  });

  it("loads the node update boot guard with nothing but the entry chunk", () => {
    const guardChunk = readFileSync(builtEntry, "utf8").match(
      /import\("(\.\/bootGuard[^"]+)"\)/u,
    )?.[1];
    expect(guardChunk).toBeDefined();
    const guard = builtStaticClosure(path.resolve(serverRoot, "dist", guardChunk!));
    expect(guard.chunks.map((chunk) => path.basename(chunk)).toSorted()).toEqual(
      [path.basename(guardChunk!), "bin.mjs"].toSorted(),
    );
    expect(guard.externals.every((specifier) => specifier.startsWith("node:"))).toBe(true);
  });

  it("bundles effect and the platform packages instead of resolving them per file", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    expect(
      serve.externals.filter((specifier) =>
        /^(?:effect|@effect\/[\w-]+|mime|ws|undici)(?:\/|$)/u.test(specifier),
      ),
    ).toEqual([]);
  });

  it("keeps the pull request watch fingerprint decoder out of the boot chunks", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    for (const chunk of serve.chunks) {
      expect(readFileSync(chunk, "utf8")).not.toMatch(
        /^\/\/#region src\/sourceControl\/gitHubPullRequestWatchFingerprint\.ts$/mu,
      );
    }
  });

  it("loads the worktree handoff runner and its tools after the server serves", () => {
    // The executor and the MCP server hold only an import() and the deps they pass in.
    const lazy =
      /apps\/server\/src\/(?:agentControl\/(?:worktreeHandoffRuns|Mcp\/worktreeHandoffTools)|orchestration\/threadGitMetadata)\.ts$/u;
    expect(staticGraph("src/cliMain.ts").files.filter((file) => lazy.test(file))).toEqual([]);
    expect(
      staticGraph("src/cliMain.ts", { dynamic: true })
        .files.filter((file) => lazy.test(file))
        .toSorted(),
    ).toEqual([
      "apps/server/src/agentControl/Mcp/worktreeHandoffTools.ts",
      "apps/server/src/agentControl/worktreeHandoffRuns.ts",
      "apps/server/src/orchestration/threadGitMetadata.ts",
    ]);
  });

  it("loads the cross-node project copy services, tools and runs after the server serves", () => {
    // The services are stand-ins that load `ProjectCopyServices.ts` on first use (or at a start
    // that has copy work left over), the node directory loads its store with the first
    // publication or listing; the executor and the MCP server hold only an import().
    const lazy =
      /apps\/server\/src\/(?:projectCopy\/(?:Layers\/(?:ProjectCopyServices|ProjectImportsLive|ProjectExportLive|ProjectTransfersLive|ProjectImportGitLive|ProjectSetupCommandLive|NodePathsLive|GitNetworkLive)|exportGit|gitProcess|directorySearch|privacyGuardedFolders|projectImportFollowUp|projectImportProcesses)|agentControl\/(?:projectCopyRuns|Mcp\/projectCopyTools|Layers\/AgentControlNodeDirectoryLive)|project\/codeRoots|sourceControl\/gitCloneCommon)\.ts$/u;
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot.filter((file) => lazy.test(file))).toEqual([]);
    expect(boot).toContain("apps/server/src/projectCopy/Layers/ProjectCopyServicesDeferred.ts");
    expect(boot).toContain(
      "apps/server/src/agentControl/Layers/AgentControlNodeDirectoryDeferred.ts",
    );
    expect(
      staticGraph("src/cliMain.ts", { dynamic: true })
        .files.filter((file) => lazy.test(file))
        .toSorted(),
    ).toEqual([
      "apps/server/src/agentControl/Layers/AgentControlNodeDirectoryLive.ts",
      "apps/server/src/agentControl/Mcp/projectCopyTools.ts",
      "apps/server/src/agentControl/projectCopyRuns.ts",
      "apps/server/src/project/codeRoots.ts",
      "apps/server/src/projectCopy/Layers/GitNetworkLive.ts",
      "apps/server/src/projectCopy/Layers/NodePathsLive.ts",
      "apps/server/src/projectCopy/Layers/ProjectCopyServices.ts",
      "apps/server/src/projectCopy/Layers/ProjectExportLive.ts",
      "apps/server/src/projectCopy/Layers/ProjectImportGitLive.ts",
      "apps/server/src/projectCopy/Layers/ProjectImportsLive.ts",
      "apps/server/src/projectCopy/Layers/ProjectSetupCommandLive.ts",
      "apps/server/src/projectCopy/Layers/ProjectTransfersLive.ts",
      "apps/server/src/projectCopy/directorySearch.ts",
      "apps/server/src/projectCopy/exportGit.ts",
      "apps/server/src/projectCopy/gitProcess.ts",
      "apps/server/src/projectCopy/privacyGuardedFolders.ts",
      "apps/server/src/projectCopy/projectImportFollowUp.ts",
      "apps/server/src/projectCopy/projectImportProcesses.ts",
      "apps/server/src/sourceControl/gitCloneCommon.ts",
    ]);
  });

  it("loads guest sharing, issue trackers, Linear, MCP app calls, secret readers, cloud dictation, port forwarding's pump, title regeneration, the machine-load sampler and per-thread MCP resolution on first use", () => {
    // Boot holds each feature's tag or facade, its RPC handlers and routes; the implementation
    // loads through import() with the first request (guestRoutes.ts, GuestShareService.ts,
    // *Deferred.ts, HostResourcesService.ts, SecretResolver.ts, voiceRpc.ts, previewTunnelRoute.ts,
    // sessionAgentToolsOnDemand.ts).
    const lazy = [
      "apps/server/src/guestShare/guestHttp.ts",
      "apps/server/src/guestShare/guestPage.ts",
      "apps/server/src/guestShare/guestStream.ts",
      "apps/server/src/guestShare/guestProjection.ts",
      "apps/server/src/guestShare/guestRedaction.ts",
      "apps/server/src/guestShare/GuestShareStore.ts",
      "apps/server/src/guestShare/GuestShareServiceImpl.ts",
      "apps/server/src/guestShare/GuestShareRepository.ts",
      "apps/server/src/guestShare/guestShareRuntime.ts",
      "apps/server/src/guestShare/guestShareTokens.ts",
      "apps/server/src/guestShare/guestRequests.ts",
      "apps/server/src/issueTracker/IssueTrackerService.ts",
      "apps/server/src/issueTracker/issueTrackerMapping.ts",
      "apps/server/src/tasks/LocalTaskServiceRuntime.ts",
      "apps/server/src/linear/LinearService.ts",
      "apps/server/src/linear/linearIssues.ts",
      "apps/server/src/mcpApps/McpAppCalls.ts",
      "apps/server/src/secrets/onePasswordSecretProvider.ts",
      "apps/server/src/secrets/keychainSecretProvider.ts",
      "apps/server/src/secrets/windowsCredentialSecretProvider.ts",
      // The resolver itself, and what reads, reports and rebuilds with references.
      "apps/server/src/secrets/secretResolverCore.ts",
      "apps/server/src/secrets/environmentSecrets.ts",
      "apps/server/src/provider/Layers/providerInstanceSecretBuilds.ts",
      "apps/server/src/voice/cloudTranscription.ts",
      "packages/shared/src/voicePcm.ts",
      "apps/server/src/previewTunnel/previewTunnelPump.ts",
      "apps/server/src/orchestration/Layers/ThreadTitleRegeneration.ts",
      "apps/server/src/diagnostics/HostResources.ts",
      "apps/server/src/agentTools/sessionAgentTools.ts",
      "apps/server/src/agentTools/agentToolsList.ts",
    ];
    const boot = staticGraph("src/cliMain.ts").files;
    expect(lazy.filter((file) => boot.includes(file))).toEqual([]);
    expect(boot).toContain("apps/server/src/guestShare/guestRoutes.ts");
    expect(boot).toContain("apps/server/src/guestShare/GuestShareService.ts");
    expect(boot).toContain("apps/server/src/issueTracker/IssueTrackerServiceDeferred.ts");
    // Startup settlement of interrupted task starts belongs to the eager facade.
    expect(boot).toContain("apps/server/src/tasks/LocalTaskService.ts");
    expect(boot).toContain("apps/server/src/linear/LinearServiceDeferred.ts");
    expect(boot).toContain("apps/server/src/mcpApps/McpAppCallsDeferred.ts");
    const reachable = staticGraph("src/cliMain.ts", { dynamic: true }).files;
    expect(lazy.filter((file) => !reachable.includes(file))).toEqual([]);
  });

  it("loads the Agent Control tool catalogue with the first tools/list or tools/call", () => {
    // Boot holds the listener and its layer; the catalogue (tools.ts and the modules that wrap it)
    // loads through import() in agentControlToolset.ts (AgentControlMcpServer.ts).
    const lazy =
      /^apps\/server\/src\/agentControl\/Mcp\/(?:agentControlToolset|tools|inspectionTools|artifactTools|delegationTools|localTaskTools|computerTools|attachmentTools|htmlRenderTools|turnAttachmentDelivery|lazyTools|proposalReads)\.ts$/u;
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot.filter((file) => lazy.test(file))).toEqual([]);
    expect(boot).toContain("apps/server/src/agentControl/Mcp/listener.ts");
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/agentControl/Mcp/agentControlToolset.ts",
    );
  });

  it("loads delegated task control and its thread reads with the Agent Control tools", () => {
    // The delegation slots read a return's state from delegatedTaskState.ts; status, cancel and
    // the paged thread reads (with the client runtime's session derivations) load with the tools.
    const boot = staticGraph("src/cliMain.ts").files;
    expect(
      boot.filter((file) =>
        /^(?:apps\/server\/src\/agentControl\/(?:delegatedTaskControl|Mcp\/threadReads)|packages\/client-runtime\/src\/state\/session\/)/u.test(
          file,
        ),
      ),
    ).toEqual([]);
    expect(boot).toContain("apps/server/src/agentControl/delegatedTaskState.ts");
  });

  it("loads the local history import on first use", () => {
    // Boot holds the tag and SessionImportDeferred.ts; the import, its history readers, fork
    // checks and isolated Codex app server load through import() with the first import call.
    const lazy =
      /^apps\/server\/src\/(?:imports\/(?:SessionImport|sourceHistory|forkReconciliation|claudeNativeFork)|provider\/codexIsolatedAppServer)\.ts$/u;
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot.filter((file) => lazy.test(file))).toEqual([]);
    expect(boot).toContain("apps/server/src/imports/SessionImportDeferred.ts");
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/imports/SessionImport.ts",
    );
  });

  it("loads Jira work items on first use", () => {
    // Boot holds the tag and JiraWorkItemServiceDeferred.ts; the REST client and its mapping load
    // through import() with the first work item read.
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot).not.toContain("apps/server/src/atlassian/JiraWorkItemService.ts");
    expect(boot).toContain("apps/server/src/atlassian/JiraWorkItemServiceDeferred.ts");
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/atlassian/JiraWorkItemService.ts",
    );
  });

  it("reads the Hub settings without the node identity transcripts and their CBOR encoder", () => {
    // Settings validation uses hubNodeSettings.ts; nodeIdentity.ts (and cborg) load with Hub
    // enrollment and key work.
    const graph = staticGraph("src/cliMain.ts");
    expect(graph.files).not.toContain("packages/shared/src/nodeIdentity.ts");
    expect(graph.files).toContain("packages/shared/src/hubNodeSettings.ts");
    expect(graph.externals.filter((specifier) => /^cborg(?:\/|$)/u.test(specifier))).toEqual([]);
  });

  it("loads CLIProxyAPI hubs on first use", () => {
    // Boot holds the tag and CliProxyServiceDeferred.ts; the management client, quota reads and
    // parsers load through import() with the first hub read.
    const lazy =
      /^apps\/server\/src\/(?:cliProxy\/(?:CliProxyService|cliProxyParsing)|provider\/claudeOAuthUsage)\.ts$/u;
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot.filter((file) => lazy.test(file))).toEqual([]);
    expect(boot).toContain("apps/server/src/cliProxy/CliProxyServiceDeferred.ts");
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/cliProxy/CliProxyService.ts",
    );
  });

  it("loads chat promotion with its first preview, or at a start that has a move to settle", () => {
    // Startup checks the relocation journal and the RPC handlers hold only the dependencies; the
    // promotion and its recovery load through import() (chatProjectRpc.ts, serverRuntimeStartup.ts).
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot).not.toContain("apps/server/src/project/chatPromotion.ts");
    expect(staticGraph("src/cliMain.ts", { dynamic: true }).files).toContain(
      "apps/server/src/project/chatPromotion.ts",
    );
  });

  it("loads context handoffs with the first handoff turn, inspection or recovery that needs them", () => {
    // Boot holds the tags and the *Deferred.ts layers; the coordinator, the document builder,
    // renderer, integrity checks and the inspection load through import().
    const lazy =
      /^apps\/server\/src\/orchestration\/(?:Layers\/ContextHandoff(?:Coordinator|Inspection)|contextHandoff\/ContextHandoff(?:Service|Builder|Renderer|Integrity|Artifacts|Markdown|Inspection))\.ts$/u;
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot.filter((file) => lazy.test(file))).toEqual([]);
    expect(boot).toContain(
      "apps/server/src/orchestration/Layers/ContextHandoffCoordinatorDeferred.ts",
    );
    const reachable = staticGraph("src/cliMain.ts", { dynamic: true }).files;
    for (const file of [
      "apps/server/src/orchestration/Layers/ContextHandoffCoordinator.ts",
      "apps/server/src/orchestration/Layers/ContextHandoffInspection.ts",
      "apps/server/src/orchestration/contextHandoff/ContextHandoffService.ts",
    ]) {
      expect(reachable).toContain(file);
    }
  });

  it("loads linked nodes' implementation, link keys and linked-node agent work after boot", () => {
    // Boot holds the links' tag, store, Hub meeting point and RPC handlers (`docs/linked-nodes.md`);
    // invites, the connection pool, the Hub relay client, the link keys' store (and the Keychain
    // reader it opens) and the agent tools' validation, execution and returns load with first use.
    const lazy =
      /apps\/server\/src\/(?:nodeLinks\/(?:NodeLinks|NodeLinkKeyStore|nodeLinkKeys|nodeLinkChannelKeys|nodeLinkRelayClient)|agentControl\/linked(?:NodeValidation|NodeExecution|NodeReads|ChildReturns))\.ts$/u;
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot.filter((file) => lazy.test(file))).toEqual([]);
    expect(boot).toContain("apps/server/src/nodeLinks/NodeLinksDeferred.ts");
    expect(
      staticGraph("src/cliMain.ts", { dynamic: true })
        .files.filter((file) => lazy.test(file))
        .toSorted(),
    ).toEqual([
      "apps/server/src/agentControl/linkedChildReturns.ts",
      "apps/server/src/agentControl/linkedNodeExecution.ts",
      "apps/server/src/agentControl/linkedNodeReads.ts",
      "apps/server/src/agentControl/linkedNodeValidation.ts",
      "apps/server/src/nodeLinks/NodeLinkKeyStore.ts",
      "apps/server/src/nodeLinks/NodeLinks.ts",
      "apps/server/src/nodeLinks/nodeLinkChannelKeys.ts",
      "apps/server/src/nodeLinks/nodeLinkKeys.ts",
      "apps/server/src/nodeLinks/nodeLinkRelayClient.ts",
    ]);
  });

  it("loads webhook hooks' queries, pipeline, endpoint handler, view and Hub sync after boot", () => {
    // Boot holds the hook store's facade, the route and the run path; the rest loads with the
    // first hook operation, request, owner read or Hub connect.
    const lazy =
      /apps\/server\/src\/(?:automationHooks\/automationHook(?:StoreSql|Request|Direct|View|Signature|Prompt)|hubConnector\/automationHooksSync(?:Http)?)\.ts$/u;
    const boot = staticGraph("src/cliMain.ts").files;
    expect(boot.filter((file) => lazy.test(file))).toEqual([]);
    expect(boot).toContain("apps/server/src/automationHooks/automationHookHttp.ts");
    expect(
      staticGraph("src/cliMain.ts", { dynamic: true })
        .files.filter((file) => lazy.test(file))
        .toSorted(),
    ).toEqual([
      "apps/server/src/automationHooks/automationHookDirect.ts",
      "apps/server/src/automationHooks/automationHookPrompt.ts",
      "apps/server/src/automationHooks/automationHookRequest.ts",
      "apps/server/src/automationHooks/automationHookSignature.ts",
      "apps/server/src/automationHooks/automationHookStoreSql.ts",
      "apps/server/src/automationHooks/automationHookView.ts",
      "apps/server/src/hubConnector/automationHooksSync.ts",
      "apps/server/src/hubConnector/automationHooksSyncHttp.ts",
    ]);
  });

  it("keeps the boot chunks within budget", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    const bytes = serve.chunks.reduce((total, chunk) => total + statSync(chunk).size, 0);
    // 6.6 MB with effect and the platform packages bundled in, and with Computer use,
    // the Hub connector and the source-control clients behind import(). Raise it only
    // for code that every boot needs. 6.91 MB in October 2026; the database owner lock,
    // event-loop stall monitor, WAL checkpoint worker and database maintenance that every
    // server starts add about 0.14 MB (their backup, doctor, trace, OTLP and heap-snapshot
    // code loads through import()). 7.101 MB at the end of October 2026: the in-place
    // restore's startup check (1.3 KB) and the sidebar rows' fingerprint revalidation
    // (1.7 KB: the repository list cache's change record, the row read path and the
    // status poll's rule) passed 7.1 MB. 7.00 MB once Forgejo's review code, the setup guide
    // and the turn diff parser loaded through import() (-98 KB). 7.186 MB with the cross-node
    // project copy (+125 KB): what every boot needs of it, its RPC schemas and handlers, the
    // Agent Control plan checks, its migration and the startup check that decides whether an
    // earlier process left copy work (about 85 KB), and the chunk boundaries its import() splits
    // add; its services, runs, tools and the node directory's store (about 200 KB) load on first
    // use. 7.185 MB once the node directory's store moved behind import() (-6 KB). 7.177 MB
    // after main's settings redesign (+9 KB) once the copy's MCP tools and export stopped
    // statically importing boot modules, whose sharing split boot code into extra chunks (-18 KB).
    // 7.205 MB on 2026-11-06 with the device setup and Tools drawer (+14.9 KB from 7.190 MB): the
    // device RPC contract every boot decodes (each platform's availability, the detail read-back,
    // SSH host settings and Test connection), host routing that applies SSH hosts without a
    // restart and waits for this node's first availability answer, and the iOS backend's new
    // testing actions. The iOS and Android read-back and the SSH probe load through import().
    // 7.212 MB on 2026-11-07 for the simulator program's merge train: the device tools,
    // live input, device tabs, relay video and setup on top of Computer Use measured 7.209 MB.
    // 7.214 MB on 2026-11-09: Full access chats running every device action without asking
    // (#1159, #1161) measured 7.212145 MB; each fit alone, together they passed the cap.
    // 7.216 MB on 2026-11-09: the Claude Fable 5.2 model entries (#1169) measured 7.214311 MB.
    // 7.218 MB on 2026-11-09: Statistics recording cache writes and Fast mode per turn and
    // asking usage to price them (#1172) measured 7.216845 MB; the pricing itself loads with
    // the usage pipeline through import().
    // 7.231 MB on 2026-11-10 with webhook-triggered automations (+12.8 KB, measured 7.229651 MB):
    // the run path's webhook branch and its stored prompt (2.5 KB), the repository's
    // triggered-run queries and the webhook-aware active-schedule checks (2.2 KB), the hook
    // store's facade (2.1 KB), migration 102 and its repair (1.9 KB), the owner hook RPC's
    // schemas and handler (2.3 KB) and the agent-side webhook guard. The hook queries and
    // secrets, the direct endpoint's handler, the request pipeline, the hook view and the Hub
    // sync load through import().
    // 7.252 MB on 2026-11-10 with the node's shared thread list (+20.7 KB, measured 7.251141 MB):
    // the in-memory shell every reconnect, push alert, Hub cache and Agent Control read now share
    // instead of rebuilding it from SQLite (13.2 KB), its changed-since resume index, payload-free
    // replay headers in the event store (2.8 KB) and the per-subscription resend filter (1.5 KB);
    // the Hub cache's own mirror and the per-event read table it replaces are gone.
    // 7.309 MB for the whole network and caching program together (measured 7.308202 MB on the
    // combined tree, +78.4 KB over main's 7.229767 MB). Each pull request of the program states
    // its own share on this line: the shared thread list above (20.7 KB), the thread stream
    // (13.7 KB), terminals (10.7 KB), database and background work (8.4 KB) with one-click
    // compaction (3.6 KB), attachment previews (6.5 KB), event intake (5.1 KB), files and diffs
    // (3.5 KB), forge and git polling (1.9 KB), the config stream (1.2 KB), push excerpts
    // (0.9 KB), the phone lifecycle (0.2 KB).
    // 7.314 MB on 2026-11-11 with automations without a project (+4.7 KB, measured 7.312885 MB):
    // the "No project" scope's checks in the validator, the executor's chat-project step, the
    // MCP tools' scope mapping, the centre's scope read and the decider's reserved id.
    // 7.316 MB on 2026-11-13 with prompt suggestions (+1.5 KB, measured 7.314409 MB): the
    // setting, its capability and sharing entry, the `turn.prompt-suggestion` runtime event and
    // the ingestion case and latest-state group that project it. The Claude and Codex code stays
    // in the driver chunks, with `@ryco/shared/promptSuggestion` in a chunk of its own.
    // 7.317 MB on 2026-11-13 with Statistics for the whole machine (+2.6 KB, measured 7.316971 MB):
    // the request's scope, the session-file status and bucket source schemas, the setting and
    // its capability, and the RPC's machine branch. The session-file reader, the attribution
    // and its database queries load through import().
    // 7.328 MB on 2026-11-13 with "Move to project" (+12.7 KB, measured 7.327115 MB): the
    // decider's move case and the move rule it shares with clients (4.5 KB), the move command,
    // event and provenance activity schemas, the projections that apply the event, the revert
    // guard for checkpoints from before a move and the dispatch step's automation, terminal and
    // new-chat checks (1.8 KB). Loading the dispatch step through import() measured 0.6 KB more.
    // 7.333 MB on 2026-11-13 for five changes that merged together (measured 7.332355 MB with
    // all of them): the terminal history sanitizer's xterm.js rules (+1.5 KB), the long-thread
    // reads by activity kind (+1.2 KB), Statistics for the whole machine (+2.6 KB) and "Move to
    // project" (+12.7 KB). The last two list their shares above.
    // 7.335 MB on 2026-11-14 for the code-quality changes that merged together (measured
    // 7.333884 MB with all 29): typed thread-activity kinds and their lenient payload readers
    // (+0.6 KB), owned-entry identities read through a schema, the shared path-containment and
    // atomic-write helpers, the pending and disabled provider snapshot builder and the adapter
    // capability flags orchestration asks. The shared guards, logged ignores and MCP tool
    // helpers in the same set made boot smaller (about -1.7 KB).
    // Unchanged on 2026-11-16, measured 7.318130 MB: twelve bug fixes merged together had taken
    // boot to 7.340189 MB (+9.2 KB over 7.330984 MB: the external Agent Control repository's
    // narrow updates, the git driver's `-z` parsing and safe pull request branches, the avatar
    // upload's role check and multipart limits, the secret store's atomic create). The `ryco e2ee`
    // subcommands' requests and output, with their view schemas, now load through import() when
    // one runs (e2eeRun.ts, -22.1 KB); e2eeCommand.ts keeps the flags and subcommands and hands
    // the shared CLI helpers in, since importing them would split boot modules into extra chunks.
    // 7.340 MB on 2026-11-21 for agent terminal tools (measured 7.337654 MB, +15.6 KB over
    // main's 7.322070 MB): the per-task terminal consent plan through validator, executor, audit
    // and presentation; the terminal manager's read-only inspection, tty flag read, agent write
    // checks and history reads; Ryco's shell marks read and stripped in the output drain, so
    // their nonce never reaches a client or a history file. The tool, its emulator, the shell
    // scripts and the tty reader load through import().
    // 7.350 MB on 2026-11-21 for the Copane port (measured 7.346901 MB with all three, over
    // main's 7.322070 MB): user action requests (+8.4 KB: the request and answer schemas, the RPC,
    // the surface hooks, pending-input and alert reads), agent terminal tools (+15.3 KB: the
    // per-task terminal consent plan through validator, executor, audit and presentation; the
    // terminal manager's read-only inspection, tty flag read, agent write checks and history
    // reads; Ryco's shell marks read and stripped in the output drain, so their nonce never
    // reaches a client or a history file) and the terminal hand-off's hint activity kind and
    // schema (+0.5 KB). The tools, emulator, shell scripts and tty reader load through import().
    // 7.3535 MB on 2026-11-21 with the browser hand-off and the owner's remote view of the
    // handed-off desktop tab on top (measured 7.352729 MB; with the hand-off alone 7.349704 MB,
    // under 7.350 MB). Hand-off (+2.8 KB): the `ryco_browser` action's description and arguments,
    // the bridge forwarder and the give-back hook's registration; the bridge, the tool and the
    // request module load through import(). Remote view (+3.0 KB): the node-browser RPCs' and the
    // frame route's owner-only branch for `handoff-` tab ids and the registry of the hand-off
    // source; the source, its commands, the relay tunnel's viewer glue and `effect/socket`'s close
    // events load through import(). Importing the `effect/socket` barrel dynamically from the Hub
    // connector had pulled every socket module into a boot chunk (+23 KB).
    // 7.3565 MB on 2026-12-02 for Agent Control in threads that started without it (measured
    // 7.355482 MB, +2.8 KB over 7.352729 MB): the session registry's record of runtimes that
    // missed Agent Control, the turn-start restart check the reactor and the prewarm claim run
    // for drivers that take MCP servers only at a start, and Claude's live attach through
    // `setMcpServers` with its connection check.
    // 7.361 MB on 2026-12-02 for Windows drives and shells (measured 7.360151 MB, +4.7 KB over
    // 7.355482 MB): the node path hints' drive list, the PowerShell and Command Prompt launchers
    // with their console start, the terminal shell schemas in the server config and terminal
    // RPCs, and the terminal manager's per-session shell. The drive probe and the shell profile
    // scan load through import().
    // 7.3625 MB on 2026-12-04 for the Antigravity provider (measured 7.361763 MB, +1.6 KB over
    // 7.360151 MB): its settings schema and model defaults in the contracts every driver's
    // settings decode through. The driver, adapter, probe, usage read, ACP support and text
    // generation load through import() with the driver.
    // 7.3635 MB on 2026-12-05 for Claude's native goals (measured 7.362811 MB): the goal's
    // `checks` and `lastCheck` schema fields and the send-turn `goalTurn` flag in the contracts,
    // the shared goal-turn prompt and the reactor's goal-turn mark. Reading and aligning Claude's
    // `/goal` loads with the Claude driver through import().
    // 7.548 MB on 2026-12-10 for the ported features and performance work merged together
    // (measured 7.546538 MB, +178.3 KB over main's 7.368263 MB at #1336, which is 4.8 KB past
    // 7.3635 MB; 7.545218 MB before #1336 was merged in, over main's 7.365310 MB then). Merged
    // as built they measured 7.640056 MB; guest sharing's store, page, stream and
    // handlers, the issue trackers and Linear, the 1Password and Keychain readers, cloud
    // dictation's providers and WAV encoder, the port-forwarding pump, title regeneration, the
    // machine-load sampler and per-thread MCP resolution now load through import() (-94.8 KB).
    // What stays is what every boot decodes or wires: the new RPC, settings and orchestration
    // schemas and the decider's tag, tool-switch, move and title cases (about 66 KB), per-thread
    // MCP's settings, Agent Control tools and session keys (13.5 KB), guest sharing's RPCs and
    // facade (13 KB), the secret resolver and settings references (8.7 KB), chat move (7.1 KB),
    // voice's upload buffer and RPCs (7 KB), the issue RPCs and facades (6.4 KB), usage fallback
    // (4.9 KB), port forwarding's route (4.2 KB), prewarm (3.6 KB), MCP App snapshots (3.5 KB),
    // title regeneration's prompt (3.4 KB), PR and CI tools (2.5 KB), and 33 KB of chunk glue.
    // 7.0035 MB on 2026-12-10 for loading at boot only what a start needs (measured 7.002016 MB,
    // -544.5 KB): Agent Control's tool catalogue, delegated task control, local history import,
    // Jira, CLIProxyAPI hubs, chat promotion and context handoffs load through import() with
    // their first use, and the Hub settings read without the CBOR encoder.
    // 7.0045 MB later on 2026-12-10 (measured 7.003142 MB, +1.1 KB): the RPC contracts split
    // into domain groups the web client loads on first use (`@ryco/contracts/node-rpc`); the
    // server still serves them all, so it carries the same schemas in one more module.
    // 7.018 MB on 2026-12-10 for nine feature branches merged together (measured on main
    // 7.003142 MB, merged 7.016780 MB, +13.6 KB; each branch's share measured on its own over
    // main, and the shares add up exactly): MCP app calls to their own server +5.3 KB (the
    // `mcpApp.call`/`mcpApp.cancel` schemas and error class, handlers, deferred service and tag,
    // provider session routing and the approval origin), hardening a chat's move +3.0 KB
    // (migration 109 and its repair check, the linked-Task, LFS and capability schemas, the
    // ledger's arrival queries and the fork layer's crash-recovery wiring), diagnostics
    // redaction (loose ends) +1.2 KB, guest sharing's persistence +1.2 KB (migration 108, its
    // repair check and the RPC handlers' new module), usage fallback to another provider
    // +1.0 KB (its settings, capability and sharing entry), secret references +0.9 KB (the
    // resolver shell, the resolution status fields and the forges' reference reads), small
    // leftovers +0.9 KB (chained pull request merges and the settings they add), Pi and Devin
    // +0.04 KB; the translations add nothing. Each branch's implementation loads through
    // import() on first use.
    // 7.078 MB on 2026-12-12 for linked nodes (measured 7.076960 MB, +60.2 KB over main's
    // 7.016780 MB at the merge-base): what every boot decodes or wires to serve and check links.
    // The link RPCs' schemas, the Hub link contract `channel.open` decodes, their handlers and the
    // access policy's entries (12.1 KB); the inbound link store that authentication reads
    // synchronously for every link session and Hub channel, the removal and superseding of links,
    // the Hub meeting point and the deferred links' facade (13.2 KB); Agent Control's linked-node
    // tool arguments, plan routing, the received-work check and its steer index migration
    // (13.9 KB); the `ryco link` command (6 KB); and about 15 KB of chunk glue. The links'
    // implementation (invites, the connection pool, the Hub relay client), the link keys' store
    // and the Keychain reader it opens, and the agent tools' validation, execution and returns
    // load through import() on first use.
    // 7.081 MB on 2026-12-14 for the idle work cut (measured 7.079441 MB in CI, +2.5 KB): the
    // boot-wired background loops learned to rest. The terminal poller sleeps until due, the
    // event loop monitor slows down when quiet, the read cache backstop and the database's idle
    // reclaim and memory release got their timers, the simulator helper its idle stop, and the
    // Grok status check reads the CLI's sign-in state before it asks the CLI.
    // 7.096 MB on 2026-12-27 for connected apps (+14.2 KB, both sides built on one machine): what
    // the settings, the relay frames and Agent Control's validator, integrations and executor
    // decode or check for an app. The contract the settings and principals name (4.3 KB), its
    // access and ceilings as capabilities with its admission as an integration (6 KB), its
    // project plans and evidence in the validator and executor, migration 113 and its repair
    // check. The operations load with an app's first request, the requests' runner with the Hub
    // connector.
    // 7.100 MB on 2026-12-29 for the review fixes (CI measured 7,096,119): a log sink that
    // reports a failed setup and retries, pending-log limits that hold under load, per-thread
    // flushes of live assistant text, and a message search snippet that contains its match.
    // 7.105 MB on 2027-01-01 for connected apps' commands (measured 7,104,267, +5.3 KB over main's
    // 7,098,952 built on the same machine): a terminal session that is one command (1.9 KB), the
    // executor's branch and its rule for one a restart cut off (1.1 KB), who may run one and when
    // it asks (0.8 KB), and the schemas the settings and plans name (1 KB). Running, reading and
    // naming their terminals load with the first command.
    // 7.113 MB on 2027-01-02 for the records of project bots (measured 7,112,407, +8 KB over main's
    // 7,104,373 built on the same machine): the bot and membership fields of every project and
    // thread schema with their three commands and one event (1.9 KB), the decider's cases and its
    // check for what ends a bot (2 KB), and storing, projecting and reading them back with
    // migration 116 and its repair check (3.3 KB). The rules load with a node's first bot.
    // 7.116 MB later on 2027-01-02 for the bot's role (measured 7,114,298, +2.8 KB over the step
    // before, built on the same machine): every session start asks whether the chat is its
    // project's bot. Recovering a session with its role and refusing providers that cannot hold it
    // (0.9 KB), the Ryco tools a bot gets (0.8 KB), and passing the role to each start and
    // replacing the session of a chat that becomes the bot (0.9 KB). What the bot is told and what
    // holds Claude and Codex to it load with their drivers.
    expect(bytes).toBeLessThan(7_116_000);
    for (const chunk of serve.chunks) {
      const source = readFileSync(chunk, "utf8");
      // Region markers rolldown leaves in the output name the modules each chunk holds.
      expect(source).not.toMatch(/^\/\/#region src\/computer\/CuaComputerBackend\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region src\/nodeBrowser\/nodeBrowserRuntime\.ts$/mu);
      // `ryco update` loads when it runs.
      expect(source).not.toMatch(/^\/\/#region src\/cliNodeUpdate\/updateCommand\.ts$/mu);
      // The terminal QR encoder loads when a command prints a pairing code.
      expect(source).not.toMatch(/^\/\/#region \.\.\/\.\.\/packages\/shared\/src\/qrCode\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region src\/hubConnector\/HubIdentityRuntime\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region src\/sourceControl\/GitHubCli\.ts$/mu);
      // Loaded when a Forgejo pull request is first opened, listed or changed.
      expect(source).not.toMatch(
        /^\/\/#region src\/sourceControl\/ForgejoPullRequestPageApi\.ts$/mu,
      );
      // The cross-node project copy loads on first use (ProjectCopyServicesDeferred.ts).
      expect(source).not.toMatch(
        /^\/\/#region src\/projectCopy\/(?:Layers\/ProjectImportsLive|Layers\/ProjectExportLive|exportGit)\.ts$/mu,
      );
      expect(source).not.toMatch(/^\/\/#region src\/agentControl\/projectCopyRuns\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region src\/tasks\/LocalTaskServiceRuntime\.ts$/mu);
      // Loaded with a node's first project bot.
      expect(source).not.toMatch(/^\/\/#region src\/orchestration\/projectBot\.ts$/mu);
      // Loaded with a connected app's first command.
      expect(source).not.toMatch(
        /^\/\/#region (?:src\/agentControl\/appCommand(?:s|Runs)|\.\.\/\.\.\/packages\/shared\/src\/appTerminal)\.ts$/mu,
      );
      // Loaded the first time a person sets a delegation limit.
      expect(source).not.toMatch(/^\/\/#region src\/agentControl\/delegationLimitCheck\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region src\/persistence\/delegationTreeQueries\.ts$/mu);
      // Loaded with the first stall notice a node sends a delegating chat.
      expect(source).not.toMatch(
        /^\/\/#region src\/agentControl\/completionReturnStallMessages\.ts$/mu,
      );
      // Loaded when the external Agent Control integration first starts.
      expect(source).not.toMatch(/^\/\/#region src\/agentControl\/ExternalMcp\/tools\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region src\/agentControl\/ExternalMcp\/listener\.ts$/mu);
      // Loaded with the first Ryco browser upload.
      expect(source).not.toMatch(/^\/\/#region src\/agentControl\/Mcp\/browserUploadTool\.ts$/mu);
      expect(source).not.toMatch(
        /^\/\/#region src\/agentControl\/Mcp\/browserUploadStaging\.ts$/mu,
      );
      // Loaded with the first SIGUSR2 and the first Diagnostics snapshot.
      expect(source).not.toMatch(/^\/\/#region src\/observability\/HeapSnapshot\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region src\/observability\/EventLoopStallHistory\.ts$/mu);
      // Loaded only when an OTLP export is configured (with Effect's exporters and protobuf
      // encoder), or when `ryco trace summary` runs.
      expect(source).not.toMatch(/^\/\/#region src\/observability\/OtlpExporters\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region .*\/effect\/dist\/observability\/Otlp\w+\.js$/mu);
      expect(source).not.toMatch(
        /^\/\/#region .*\/effect\/dist\/observability\/internal\/\w+\.js$/mu,
      );
      expect(source).not.toMatch(/^\/\/#region src\/cliTrace\/traceSummary\.ts$/mu);
      // Loaded with the first Agent Control tools/list or tools/call (agentControlToolset.ts).
      expect(source).not.toMatch(/^\/\/#region src\/agentControl\/Mcp\/tools\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region src\/agentControl\/Mcp\/threadReads\.ts$/mu);
      expect(source).not.toMatch(
        /^\/\/#region \.\.\/\.\.\/packages\/client-runtime\/src\/state\/session\//mu,
      );
      // Loaded with the first local history import call (SessionImportDeferred.ts).
      expect(source).not.toMatch(/^\/\/#region src\/imports\/SessionImport\.ts$/mu);
      // Loaded with the first Jira work item read (JiraWorkItemServiceDeferred.ts).
      expect(source).not.toMatch(/^\/\/#region src\/atlassian\/JiraWorkItemService\.ts$/mu);
      // Loaded with Hub enrollment, key work and relay E2EE (nodeIdentity.ts and the relay codecs).
      expect(source).not.toMatch(/^\/\/#region .*\/node_modules\/cborg\//mu);
      // Loaded with the first CLIProxyAPI hub read (CliProxyServiceDeferred.ts).
      expect(source).not.toMatch(/^\/\/#region src\/cliProxy\/CliProxyService\.ts$/mu);
      // Loaded with the first chat promotion, or a start that has one to settle.
      expect(source).not.toMatch(/^\/\/#region src\/project\/chatPromotion\.ts$/mu);
      // Loaded with the first context handoff turn, inspection or recovery (*Deferred.ts).
      expect(source).not.toMatch(
        /^\/\/#region src\/orchestration\/(?:Layers\/ContextHandoffCoordinator|contextHandoff\/ContextHandoffBuilder)\.ts$/mu,
      );
      // Loaded with the first usage summary (UsageServiceDeferred.ts).
      expect(source).not.toMatch(/^\/\/#region src\/usage\/UsageService\.ts$/mu);
      // Loaded with the first ACP Registry search or install.
      expect(source).not.toMatch(/^\/\/#region src\/provider\/acp\/AcpRegistryCatalog\.ts$/mu);
      // Loaded with the first chunked PDF or image preview.
      expect(source).not.toMatch(/^\/\/#region src\/workspace\/previewFileChunk\.ts$/mu);
      // Loaded with the first open-file watch.
      expect(source).not.toMatch(/^\/\/#region src\/workspace\/workspaceFileWatch\.ts$/mu);
      // Loaded with the first thread local server subscription or stop.
      expect(source).not.toMatch(
        /^\/\/#region src\/localServers\/(?:threadLocalServerMonitor|localServerScan|linuxProcScan|localServerTitles)\.ts$/mu,
      );
      // Loaded once an OpenCode server is detected as 2.x.
      expect(source).not.toMatch(/^\/\/#region .*@opencode\//mu);
      expect(source).not.toMatch(/^\/\/#region src\/provider\/openCodeV2\w*\.ts$/mu);
      // Loaded only on the start of Ryco Nightly after Ryco asked it to copy its data. In case a
      // module carries no region marker of its own: the copy's refusal text is unique.
      expect(source).not.toMatch(/^\/\/#region src\/flavorImport\//mu);
      expect(source).not.toContain("Ryco Nightly copies no links");
      // Loaded with the first provider sign-in call.
      expect(source).not.toMatch(
        /^\/\/#region src\/provider\/signIn\/(?:providerSignInRuntime|codexDeviceCodeSignIn|terminalSignIn|signInCommands|privateDirectory)\.ts$/mu,
      );
      // Loaded with the first provider update (the lock also with the first session start).
      expect(source).not.toMatch(
        /^\/\/#region src\/provider\/provider(?:InstallLock|MaintenanceRunnerRuntime|UpdatePinning)\.ts$/mu,
      );
      // Loaded once a node's owner turns on automatic updates.
      expect(source).not.toMatch(
        /^\/\/#region src\/updates\/(?:unattendedUpdates|providerAutoUpdater|nodeAutoUpdater|nodeAutoSkip|updateWindow)\.ts$/mu,
      );
      // Loaded with Forgejo's pull request page API.
      expect(source).not.toMatch(
        /^\/\/#region src\/sourceControl\/forgejo(?:DiffLines|PullRequestReadiness|PullRequestMutations)\.ts$/mu,
      );
      // Loaded when a `ryco e2ee` subcommand runs.
      expect(source).not.toMatch(/^\/\/#region src\/cli\/e2eeRun\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region src\/hubConnector\/e2eeOperatorContract\.ts$/mu);
      // Loaded when a command opens the setup guide.
      expect(source).not.toMatch(/^\/\/#region src\/cliSetup\/setupFlow\.ts$/mu);
      // Loaded with the first turn diff summary.
      expect(source).not.toMatch(/^\/\/#region .*\/@pierre\/diffs\//mu);
    }
  });
});

describe.skipIf(!hasCurrentBuild)("built server bundle pull request watches", () => {
  it("keeps the watch decision rules out of the boot chunks", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    const boot = serve.chunks.map((chunk) => readFileSync(chunk, "utf8")).join("\n");
    // The decider and the shell use the small summary module (it is inlined without a region
    // marker, so the check names functions); only the watch sweep, which loads after the server
    // serves, needs the decision rules and the renderers.
    expect(boot).toContain("function summarizePullRequestWatches(");
    expect(boot).not.toContain("function decidePullRequestWatch(");
    expect(boot).not.toContain("function renderPullRequestWatchWake(");
  });

  it("keeps the carried fork checks and acceptance out of the boot chunks", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    for (const chunk of serve.chunks) {
      expect(readFileSync(chunk, "utf8")).not.toMatch(
        /^\/\/#region (?:src\/threadFork\/carriedFork|\.\.\/\.\.\/packages\/shared\/src\/carriedFork)\.ts$/mu,
      );
    }
  });

  it("keeps the command watch runner, rules, SQL and tools out of the boot chunks", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    for (const chunk of serve.chunks) {
      expect(readFileSync(chunk, "utf8")).not.toMatch(
        /^\/\/#region (?:src\/(?:commandWatch\/commandWatchRuntime|orchestration\/commandWatchUpdates|persistence\/commandWatchProjection|agentControl\/Mcp\/commandWatchTools)|\.\.\/\.\.\/packages\/shared\/src\/(?:commandWatch|untrustedText))\.ts$/mu,
      );
    }
  });

  it("keeps the watch sweep and its host-read adapters out of the boot chunks", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    for (const chunk of serve.chunks) {
      expect(readFileSync(chunk, "utf8")).not.toMatch(
        /^\/\/#region src\/(?:sourceControl\/(?:pullRequestWatchSweep|pullRequestWatchObservation)|persistence\/wakeStartDelivery)\.ts$/mu,
      );
    }
  });

  it("loads the Git writing style code with the first generated commit message", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    for (const chunk of serve.chunks) {
      const source = readFileSync(chunk, "utf8");
      expect(source).not.toMatch(/^\/\/#region src\/git\/gitWritingPolicy\.ts$/mu);
      expect(source).not.toMatch(/^\/\/#region src\/textGeneration\/TextGenerationPresets\.ts$/mu);
      // The example reader's output carries no region marker of its own; its log line is unique.
      expect(source).not.toContain("repository writing examples: commit subjects unavailable");
    }
  });

  it("loads the pull request template reader on first use", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    for (const chunk of serve.chunks) {
      const source = readFileSync(chunk, "utf8");
      expect(source).not.toMatch(/^\/\/#region src\/sourceControl\/changeRequestTemplates\.ts$/mu);
      // In case the module carries no region marker of its own: its log line is unique.
      expect(source).not.toContain("change request templates: read failed");
    }
  });
});

describe.skipIf(!hasCurrentBuild)("built thread git metadata chunks", () => {
  it("keeps the thread git metadata sync out of the boot chunks", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    for (const chunk of serve.chunks) {
      const source = readFileSync(chunk, "utf8");
      expect(source).not.toMatch(
        /^\/\/#region src\/orchestration\/threadGitMetadataRuntime\.ts$/mu,
      );
      expect(source).not.toMatch(/^\/\/#region src\/orchestration\/threadGitMetadata\.ts$/mu);
      expect(source).not.toMatch(
        /^\/\/#region \.\.\/\.\.\/packages\/shared\/src\/vcsCommand\.ts$/mu,
      );
    }
  });
});

/** Every specifier the built chunks import, statically or through `import()`. */
function builtImports(): ReadonlySet<string> {
  const distDir = path.join(serverRoot, "dist");
  const imports = new Set<string>();
  for (const file of readdirSync(distDir)) {
    if (!file.endsWith(".mjs")) continue;
    const source = readFileSync(path.join(distDir, file), "utf8");
    for (const match of source.matchAll(CHUNK_STATIC_IMPORT)) imports.add((match[1] ?? match[2])!);
    for (const match of source.matchAll(DYNAMIC_IMPORT)) imports.add(match[1]!);
  }
  return imports;
}

describe.skipIf(!hasCurrentBuild)("built server bundle imports", () => {
  it("leaves no import of a patch-added export to the installed package", () => {
    const patchAdded = patchAddedExports();
    expect([...builtImports()].filter((specifier) => patchAdded.has(specifier))).toEqual([]);
  });

  it("bundles the OpenCode 2 client instead of importing the package", () => {
    // `@opencode/*` are build-time dependencies: the published package does not install them.
    expect([...builtImports()].filter((specifier) => specifier.startsWith("@opencode/"))).toEqual(
      [],
    );
  });
});

// Recoverable Git actions: the service and its layer are on the boot path, the runner
// itself loads with the first recoverable action.
describe("recoverable git action boundaries", () => {
  it("keeps the runner off the serve path's static imports", () => {
    const graph = staticGraph("src/cliMain.ts");
    expect(graph.files).toContain("apps/server/src/git/GitActionRunner.ts");
    expect(graph.files).not.toContain("apps/server/src/git/gitActionRunnerCore.ts");
  });

  it.skipIf(!hasCurrentBuild)("keeps the runner out of the built boot chunks", () => {
    const cliChunk = readFileSync(builtEntry, "utf8").match(/import\("(\.\/cliMain[^"]+)"\)/u)?.[1];
    const serve = builtStaticClosure(path.resolve(serverRoot, "dist", cliChunk!));
    for (const chunk of serve.chunks) {
      expect(readFileSync(chunk, "utf8")).not.toMatch(
        /^\/\/#region src\/git\/gitActionRunnerCore\.ts$/mu,
      );
    }
  });
});
