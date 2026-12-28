import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DEFAULT_SERVER_SETTINGS } from "@ryco/contracts/settings";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { rtkHookRemovalCommands } from "./opinionatedPlugins.ts";

describe("RTK's own hook", () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-rtk-"));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file: string, value: unknown) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), JSON.stringify(value));
  };
  const hook = (command: string) => ({
    hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command }] }] },
  });
  const settings = () => ({
    ...DEFAULT_SERVER_SETTINGS,
    providers: {
      ...DEFAULT_SERVER_SETTINGS.providers,
      claudeAgent: {
        ...DEFAULT_SERVER_SETTINGS.providers.claudeAgent,
        homePath: path.join(root, "claude"),
      },
      codex: {
        ...DEFAULT_SERVER_SETTINGS.providers.codex,
        homePath: path.join(root, "codex"),
      },
    },
  });

  it("names the command that removes it from each agent it is in, and changes nothing", () => {
    write("claude/.claude/settings.json", { hooks: {} });
    expect(rtkHookRemovalCommands(settings())).toEqual([]);

    write("claude/.claude/settings.json", hook("rtk hook claude"));
    write("codex/hooks.json", hook("rtk hook codex"));
    const before = fs.readFileSync(path.join(root, "codex/hooks.json"), "utf8");
    expect(rtkHookRemovalCommands(settings())).toEqual([
      `CODEX_HOME=${path.join(root, "codex")} rtk init -g --codex --uninstall`,
      `HOME=${path.join(root, "claude")} rtk init -g --uninstall`,
    ]);
    expect(fs.readFileSync(path.join(root, "codex/hooks.json"), "utf8")).toBe(before);
  });
});
