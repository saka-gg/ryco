import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";

const repoFile = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("toolchain pins", () => {
  // package.json is authoritative: CI installs Bun and Node from it (setup-ryco's
  // `bun-version-file` and `node-version-file`). mise cannot read it, so its copy must match.
  it("keeps .mise.toml on the versions package.json gives CI", () => {
    const manifest = JSON.parse(repoFile("package.json")) as {
      packageManager: string;
      engines: { node: string };
    };
    const mise = repoFile(".mise.toml");
    const pinned = (tool: string) => new RegExp(`^${tool} = "([^"]+)"$`, "mu").exec(mise)?.[1];
    expect(`bun@${pinned("bun")}`).toBe(manifest.packageManager);
    expect(`^${pinned("node")}`).toBe(manifest.engines.node);
  });
});
