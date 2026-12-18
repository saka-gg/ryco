import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vite-plus/test";
import { externalMcpConfiguration, validMcpSshTarget } from "./externalMcpSetup.ts";

const setup = {
  serveCommand: { command: "printf", args: ["%s", "/Volumes/Ryco's files/$HOME/$(echo wrong)"] },
  electron: true,
};

describe("remote Ryco MCP entries", () => {
  it("uses a separate server name and runs the bridge only on the chosen host", () => {
    const entry = JSON.parse(externalMcpConfiguration("claude-desktop", setup, "dev@my.mac"))
      .mcpServers["ryco-dev-my-mac"];
    expect(entry.command).toBe("ssh");
    expect(entry.env).toBeUndefined();
    expect(entry.args.slice(-3, -1)).toEqual(["--", "dev@my.mac"]);
    expect(entry.args.at(-1)).toContain("ELECTRON_RUN_AS_NODE=1");
    const codex = externalMcpConfiguration("codex", setup, "builder");
    expect(codex).toContain("[mcp_servers.ryco-builder]");
    expect(codex).toContain('command = "ssh"');
    expect(codex).not.toContain("env =");
  });
  it.skipIf(process.platform === "win32")(
    "preserves remote argv through the SSH login shell",
    () => {
      const server = JSON.parse(externalMcpConfiguration("generic-mcp", setup, "build")).mcpServers[
        "ryco-build"
      ];
      expect(execFileSync("/bin/sh", ["-c", server.args.at(-1)], { encoding: "utf8" })).toBe(
        setup.serveCommand.args[1],
      );
    },
  );
  it.each(["", "-oProxyCommand=foo", "--", "user@-host", "foo;bar", "x\ny", "a b", "a:22"])(
    "refuses %j as a destination",
    (host) => {
      expect(validMcpSshTarget(host)).toBe(false);
      expect(() => externalMcpConfiguration("codex", setup, host)).toThrow();
    },
  );
});
