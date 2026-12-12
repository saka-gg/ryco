import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, it } from "@effect/vitest";

import {
  ACTIVE_SOURCE_CONTROL_PROJECT_TITLE,
  ACTIVE_SOURCE_CONTROL_REMOTE_URL,
  prepareActiveSourceControlFixture,
  sourceControlFixtureEnv,
} from "./sourceControlFixture.ts";

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

describe("active source-control performance fixture", () => {
  it("creates a local-only remote and one deterministic pending push", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ryco-source-control-perf-test-"));
    try {
      let registeredTitle: string | null = null;
      const fixture = prepareActiveSourceControlFixture({
        repoRoot: root,
        home: path.join(root, "home"),
        freshHome: true,
        fixtureRoot: path.join(root, "fixture"),
        registerProject: (value) => {
          registeredTitle = value.projectTitle;
        },
      });

      assert.equal(registeredTitle, ACTIVE_SOURCE_CONTROL_PROJECT_TITLE);
      assert.deepEqual(
        JSON.parse(readFileSync(path.join(root, "home", "userdata", "settings.json"), "utf8")),
        { enableProviderUpdateChecks: false },
      );
      const env = sourceControlFixtureEnv(fixture.binDir);
      assert.equal(env.GH_TOKEN, undefined);
      assert.equal(env.GITHUB_TOKEN, undefined);
      assert.equal(env.GIT_SSH_COMMAND, undefined);
      assert.equal(env.GIT_TERMINAL_PROMPT, "0");
      assert.equal(env.HOME, path.join(fixture.binDir, "home"));
      // Exercise exactly the isolated PATH used by the fixture server.
      assert.equal(
        JSON.parse(execFileSync("gh", ["repo", "view"], { env, encoding: "utf8" })).url,
        "https://github.com/ryco-perf/external-performance-fixture",
      );
      assert.throws(() => execFileSync("gh", ["unsupported"], { env, stdio: "ignore" }));
      assert.equal(
        git(fixture.workspaceRoot, ["remote", "get-url", "origin"]),
        ACTIVE_SOURCE_CONTROL_REMOTE_URL,
      );
      assert.match(
        git(fixture.workspaceRoot, ["remote", "get-url", "--push", "origin"]),
        /^file:\/\//,
      );
      git(fixture.workspaceRoot, ["fetch", "origin"]);
      assert.equal(git(fixture.workspaceRoot, ["rev-list", "--count", "origin/main..HEAD"]), "1");
      assert.equal(git(fixture.workspaceRoot, ["status", "--porcelain=v1"]), "");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
