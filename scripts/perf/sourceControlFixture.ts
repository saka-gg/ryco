import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { devNull } from "node:os";
import { pathToFileURL } from "node:url";
import { performanceServerEnv } from "./serverLifecycle.ts";

export const ACTIVE_SOURCE_CONTROL_PROJECT_TITLE = "External Performance Fixture";
export const ACTIVE_SOURCE_CONTROL_REMOTE_URL =
  "git@github.com:ryco-perf/external-performance-fixture.git";

export interface ActiveSourceControlFixture {
  readonly binDir: string;
  readonly projectTitle: typeof ACTIVE_SOURCE_CONTROL_PROJECT_TITLE;
  readonly workspaceRoot: string;
}

/** Keep the synthetic host away from local logins, Git rewrites and SSH overrides. */
export function sourceControlFixtureEnv(binDir: string): NodeJS.ProcessEnv {
  const env = {
    ...process.env,
    PATH: [binDir, process.env.PATH].join(path.delimiter),
    HOME: path.join(binDir, "home"),
    SHELL: "/bin/bash",
    GH_CONFIG_DIR: path.join(binDir, "gh-config"),
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
  for (const key of [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GIT_SSH",
    "GIT_SSH_COMMAND",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_PARAMETERS",
    "GIT_DIR",
    "GIT_WORK_TREE",
  ]) {
    Reflect.deleteProperty(env, key);
  }
  return env;
}

/** The server looks up a branch's PR in its own process before sending Git
 * status. Browser RPC fixtures cannot answer that lookup. Limit the mock to
 * the disposable node and fail all commands outside the read-only fixture. */
function prepareFixtureCli(binDir: string): void {
  mkdirSync(binDir, { recursive: true });
  // Server startup hydrates PATH from a login shell. A fixture-local home
  // keeps that probe independent of the operator's profile and gh login.
  mkdirSync(path.join(binDir, "home"), { recursive: true });
  writeFileSync(
    path.join(binDir, "home", ".bash_profile"),
    `export PATH=${shellQuote(binDir)}:"$PATH"\n`,
  );
  const cli = path.join(binDir, "gh");
  writeFileSync(
    cli,
    `#!/bin/sh
case "$1 $2" in
  "repo view") echo '{"nameWithOwner":"ryco-perf/external-performance-fixture","url":"https://github.com/ryco-perf/external-performance-fixture"}' ;;
  "api graphql") cat >/dev/null; echo '{"data":{"viewer":{"login":"ryco-perf"},"repository":{"pullRequests":{"nodes":[],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}' ;;
  "pr list") echo '[]' ;;
  *) exit 1 ;;
esac
`,
  );
  chmodSync(cli, 0o755);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function registerFixtureProject(input: {
  readonly binDir: string;
  readonly repoRoot: string;
  readonly home: string;
  readonly workspaceRoot: string;
}): void {
  const serverBin = path.join(input.repoRoot, "apps/server/dist/bin.mjs");
  execFileSync(
    process.env.RYCO_PERF_NODE_BINARY || "node",
    [
      serverBin,
      "project",
      "add",
      input.workspaceRoot,
      "--title",
      ACTIVE_SOURCE_CONTROL_PROJECT_TITLE,
      "--base-dir",
      input.home,
    ],
    {
      cwd: input.repoRoot,
      env: performanceServerEnv(sourceControlFixtureEnv(input.binDir), input.home),
      stdio: "ignore",
    },
  );
}

/**
 * Creates a credential-free repository with a public-looking fetch URL and a
 * local bare push URL. The pending commit gives the production UI a real push
 * to perform without network access while preserving GitHub provider detection.
 */
export function prepareActiveSourceControlFixture(input: {
  readonly repoRoot: string;
  readonly home: string;
  readonly freshHome: boolean;
  readonly fixtureRoot: string;
  readonly registerProject?: (fixture: ActiveSourceControlFixture) => void;
}): ActiveSourceControlFixture {
  if (input.freshHome) {
    // External CLI update probes can put a persistent notification over the
    // Checks tab. Keep this isolated run deterministic and respect copied homes.
    const state = path.join(input.home, "userdata");
    mkdirSync(state, { recursive: true });
    writeFileSync(
      path.join(state, "settings.json"),
      JSON.stringify({ enableProviderUpdateChecks: false }),
      { flag: "wx" },
    );
  }
  const binDir = path.join(input.fixtureRoot, "bin");
  prepareFixtureCli(binDir);
  const env = sourceControlFixtureEnv(binDir);
  function git(cwd: string, args: readonly string[]): void {
    execFileSync("git", args, { cwd, env, stdio: "ignore" });
  }
  const workspaceRoot = path.join(input.fixtureRoot, "workspace");
  const bareRemote = path.join(input.fixtureRoot, "remote.git");
  const localSshTransport = path.join(input.fixtureRoot, "local-ssh-transport.sh");
  mkdirSync(workspaceRoot, { recursive: true });
  mkdirSync(bareRemote, { recursive: true });

  writeFileSync(localSshTransport, `#!/bin/sh\nexec git-upload-pack ${shellQuote(bareRemote)}\n`);
  chmodSync(localSshTransport, 0o755);

  git(bareRemote, ["init", "--bare", "--initial-branch=main"]);
  git(workspaceRoot, ["init", "--initial-branch=main"]);
  git(workspaceRoot, ["config", "user.name", "Ryco Performance Fixture"]);
  git(workspaceRoot, ["config", "user.email", "perf-fixture@example.invalid"]);
  git(workspaceRoot, ["config", "commit.gpgsign", "false"]);
  git(workspaceRoot, ["config", "protocol.file.allow", "always"]);
  git(workspaceRoot, ["config", "core.sshCommand", shellQuote(localSshTransport)]);
  git(workspaceRoot, ["remote", "add", "origin", ACTIVE_SOURCE_CONTROL_REMOTE_URL]);
  git(workspaceRoot, ["config", "remote.origin.pushurl", pathToFileURL(bareRemote).href]);

  writeFileSync(path.join(workspaceRoot, "README.md"), "# External performance fixture\n");
  git(workspaceRoot, ["add", "README.md"]);
  git(workspaceRoot, ["commit", "-m", "Initialize performance fixture"]);
  git(workspaceRoot, ["push", "--set-upstream", "origin", "main"]);

  writeFileSync(
    path.join(workspaceRoot, "active-source-control.txt"),
    "Deterministic pending push for the external performance harness.\n",
  );
  git(workspaceRoot, ["add", "active-source-control.txt"]);
  git(workspaceRoot, ["commit", "-m", "Add active source-control workload"]);

  const fixture: ActiveSourceControlFixture = {
    binDir,
    projectTitle: ACTIVE_SOURCE_CONTROL_PROJECT_TITLE,
    workspaceRoot,
  };
  if (input.registerProject) {
    input.registerProject(fixture);
  } else {
    registerFixtureProject({
      binDir,
      repoRoot: input.repoRoot,
      home: input.home,
      workspaceRoot,
    });
  }
  return fixture;
}
