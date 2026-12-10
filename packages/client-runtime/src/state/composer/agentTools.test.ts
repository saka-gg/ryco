import { CommandId, ProjectId, ProviderDriverKind, ThreadId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  agentToolEnabled,
  agentToolsDriverSupport,
  agentToolsListInput,
  threadToolOverridesSetCommand,
  toggleAgentToolOverride,
} from "./agentTools.ts";

describe("agentToolEnabled", () => {
  it("reads a thread's switch over the default", () => {
    expect(agentToolEnabled(undefined, "mcpServers", "github", true)).toBe(true);
    expect(agentToolEnabled({ mcpServers: { github: false } }, "mcpServers", "github", true)).toBe(
      false,
    );
    expect(agentToolEnabled({ mcpServers: { other: false } }, "mcpServers", "github", true)).toBe(
      true,
    );
  });

  it("matches skills ignoring case", () => {
    expect(agentToolEnabled({ skills: { Review: false } }, "skills", "review", true)).toBe(false);
    expect(agentToolEnabled({ skills: { review: true } }, "skills", "Review", false)).toBe(true);
    expect(agentToolEnabled(undefined, "skills", "review", false)).toBe(false);
  });
});

describe("toggleAgentToolOverride", () => {
  it("drops a switch equal to the default and clears empty switches", () => {
    const off = toggleAgentToolOverride(undefined, "mcpServers", "github", false, true);
    expect(off).toEqual({ mcpServers: { github: false } });
    expect(toggleAgentToolOverride(off, "mcpServers", "github", true, true)).toBeUndefined();
  });

  it("keeps the other kind's switches", () => {
    expect(
      toggleAgentToolOverride({ skills: { review: false } }, "mcpServers", "github", false, true),
    ).toEqual({ skills: { review: false }, mcpServers: { github: false } });
  });
});

describe("threadToolOverridesSetCommand", () => {
  it("sends empty switches when the thread inherits again", () => {
    expect(
      threadToolOverridesSetCommand({
        commandId: CommandId.make("command-1"),
        threadId: ThreadId.make("thread-1"),
        toolOverrides: undefined,
        createdAt: "2026-12-09T10:00:00.000Z",
      }),
    ).toEqual({
      type: "thread.tool-overrides.set",
      commandId: "command-1",
      threadId: "thread-1",
      toolOverrides: {},
      createdAt: "2026-12-09T10:00:00.000Z",
    });
  });
});

describe("agentToolsListInput", () => {
  it("asks for the thread, else the project, else the settings alone", () => {
    expect(
      agentToolsListInput({ threadId: ThreadId.make("t"), projectId: ProjectId.make("p") }),
    ).toEqual({ threadId: "t" });
    expect(agentToolsListInput({ threadId: null, projectId: ProjectId.make("p") })).toEqual({
      projectId: "p",
    });
    expect(agentToolsListInput({})).toEqual({});
  });
});

describe("agentToolsDriverSupport", () => {
  it("prefers the node's answer and falls back to the shared table", () => {
    expect(agentToolsDriverSupport(null, "opencode").mcpServers).toBe("unsupported");
    expect(
      agentToolsDriverSupport(
        {
          drivers: [
            {
              driver: ProviderDriverKind.make("opencode"),
              mcpServers: "session",
              skills: "session",
            },
          ],
        },
        "opencode",
      ).mcpServers,
    ).toBe("session");
  });
});
