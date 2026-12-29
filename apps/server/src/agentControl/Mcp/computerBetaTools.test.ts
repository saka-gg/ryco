import { afterEach, expect, it, vi } from "vitest";
import { NO_DELEGATION_LIMITS } from "../../orchestration/delegationLimits.ts";
import { Effect, Option } from "effect";
import {
  AGENT_CONTROL_CAPABILITIES,
  ProviderInstanceId,
  type RuntimeMode,
  RuntimeSessionId,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readComputerAppConsentReply,
  readComputerConsentReply,
  withComputerBetaTools,
} from "./computerBetaTools.ts";
import {
  stageComputerTurn,
  retireComputerTurn,
  bindComputerTurn,
} from "../../computer/computerTurnLifecycle.ts";
import { CuaComputerBackend } from "../../computer/CuaComputerBackend.ts";
import { ComputerManager } from "../../computer/ComputerManager.ts";
import type { AgentControlSessionRecord } from "../Services/AgentControlSessionRegistry.ts";
import type { AgentControlMcpTools } from "./tools.ts";
const session: AgentControlSessionRecord = {
  sessionId: "session",
  threadId: ThreadId.make("beta-tool-test"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  runtimeSessionId: RuntimeSessionId.make("runtime"),
  grantedCapabilities: [AGENT_CONTROL_CAPABILITIES.controlComputer],
  issuedAt: "2026-09-26T00:00:00Z",
  injectionMode: "codex-http",
};
const authority = {
  sessionId: session.sessionId,
  threadId: session.threadId,
  turnId: TurnId.make("turn"),
  boundAt: session.issuedAt,
};
const base: AgentControlMcpTools = {
  descriptors: [],
  descriptorsFor: () => Effect.succeed([]),
  hasTool: () => false,
  isWriteTool: () => false,
  callTool: () => Effect.succeed({ content: [] }),
};
const stateDirs: string[] = [];
afterEach(() => {
  for (const directory of stateDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
  stageComputerTurn(session.threadId, undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function fixture(
  getThreadCheckpointContext: (threadId: ThreadId) => Effect.Effect<Option.Option<unknown>> = () =>
    Effect.succeed(Option.none()),
) {
  let current = Option.some(authority);
  const requests: Record<string, unknown>[] = [];
  const stateDir = mkdtempSync(join(tmpdir(), "ryco-computer-beta-test-"));
  stateDirs.push(stateDir);
  vi.spyOn(CuaComputerBackend.prototype, "dispose").mockResolvedValue();
  vi.spyOn(CuaComputerBackend.prototype, "endTask").mockResolvedValue();
  const fetcher = vi.fn(async (_url: unknown, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)));
    return Response.json({ ready: true });
  });
  vi.stubGlobal("fetch", fetcher);
  const runtime = withComputerBetaTools(base, {
    config: {
      url: "http://127.0.0.1:12345/control",
      token: "a".repeat(43),
      native: { endpoint: "/tmp/not-a-live-computer.sock", capability: "private" },
    },
    stateDir,
    policy: {
      isEnabled: Effect.succeed(true),
      delegationLimits: Effect.succeed(NO_DELEGATION_LIMITS),
      requireEnabled: () => Effect.void,
      requiredCapabilityForAction: () => AGENT_CONTROL_CAPABILITIES.controlComputer,
      authorize: () => Effect.void,
    },
    registry: { getTurnAuthority: () => Effect.sync(() => current) } as never,
    projections: { getThreadCheckpointContext } as never,
  });
  const stage = (
    runtimeMode: "full-access" | "approval-required" = "full-access",
    text = "Inspect Calculator",
    turnId: TurnId = authority.turnId,
  ) => {
    current = Option.some({ ...authority, turnId });
    stageComputerTurn(session.threadId, {
      text,
      intent: { mode: "request", generation: "epoch:0" },
      runtimeMode,
      label: "Calculator",
    });
    bindComputerTurn(session.threadId, turnId);
  };
  return {
    ...runtime,
    stateDir,
    requests,
    fetcher,
    stage,
    retire: () => {
      current = Option.none();
      retireComputerTurn(session.threadId, authority.turnId);
    },
  };
}
it("advertises native tools only on enabled turns with a computer capability", async () => {
  const runtime = fixture();
  try {
    expect(await Effect.runPromise(runtime.tools.descriptorsFor(session))).toEqual([]);
    runtime.stage();
    const names = (await Effect.runPromise(runtime.tools.descriptorsFor(session))).map(
      (tool) => tool.name,
    );
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        "computer_help",
        "computer_click",
        "computer_scroll",
        "computer_drag",
        "computer_move_cursor",
        "computer_type_text",
        "computer_press_key",
        "computer_invoke_menu",
        "computer_zoom",
        "computer_set_window_frame",
        "computer_get_cursor_position",
        "computer_browser_pointer",
      ]),
    );
    expect(names).not.toContain("computer_run_script");
    expect(
      await Effect.runPromise(
        runtime.tools.descriptorsFor({ ...session, grantedCapabilities: [] }),
      ),
    ).toEqual([]);
  } finally {
    await runtime.dispose();
  }
});
it("ends the thread's previous turn when a newer turn begins", async () => {
  const runtime = fixture();
  try {
    runtime.stage();
    await Effect.runPromise(runtime.tools.callTool(session, "computer_help", {}));
    runtime.stage("full-access", "Inspect Calculator again", TurnId.make("turn-2"));
    await Effect.runPromise(runtime.tools.callTool(session, "computer_help", {}));
    await vi.waitFor(() =>
      expect(runtime.requests).toContainEqual({
        operation: "end",
        threadId: session.threadId,
        turnId: "turn",
      }),
    );
    expect(runtime.requests.filter((request) => request.operation === "begin")).toEqual([
      expect.objectContaining({ turnId: "turn" }),
      expect.objectContaining({ turnId: "turn-2" }),
    ]);
    // The new turn stays live: nothing ended it.
    expect(runtime.requests).not.toContainEqual(
      expect.objectContaining({ operation: "end", turnId: "turn-2" }),
    );
  } finally {
    await runtime.dispose();
  }
});
it("resolves the workspace through thread projections for native file paste", async () => {
  const getThreadCheckpointContext = vi.fn((_threadId: ThreadId) => Effect.succeed(Option.none()));
  const runtime = fixture(getThreadCheckpointContext);
  try {
    runtime.stage();
    const result = await Effect.runPromise(
      runtime.tools.callTool(session, "computer_paste", { image_path: "/tmp/ryco-image.png" }),
    );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      "No canonical workspace is available for native file paste",
    );
    expect(getThreadCheckpointContext).toHaveBeenCalledWith(session.threadId);
  } finally {
    await runtime.dispose();
  }
});
it("rejects calls before native bridge access when turn authority is absent", async () => {
  const runtime = fixture();
  try {
    runtime.stage();
    runtime.retire();
    expect(
      (await Effect.runPromise(runtime.tools.callTool(session, "computer_help", {}))).isError,
    ).toBe(true);
    expect(runtime.requests).toEqual([]);
  } finally {
    await runtime.dispose();
  }
});
it("rechecks turn authority after asynchronous desktop admission", async () => {
  const runtime = fixture();
  try {
    runtime.stage();
    runtime.fetcher.mockImplementationOnce(async (_url, options) => {
      runtime.requests.push(JSON.parse(String(options.body)));
      runtime.retire();
      return Response.json({ ready: true });
    });
    expect(
      (
        await Effect.runPromise(
          runtime.tools.callTool(session, "computer_help", {
            threadId: "forged",
            turnId: "forged",
          }),
        )
      ).isError,
    ).toBe(true);
    expect(runtime.requests[0]).toMatchObject({
      operation: "begin",
      threadId: session.threadId,
      turnId: "turn",
      intent: { generation: "epoch:0" },
    });
  } finally {
    await runtime.dispose();
  }
});
it.each([
  ["approves only an accept", { approved: true, outcome: "accept", retryable: false }, true],
  ["refuses a decline", { approved: false, outcome: "decline", retryable: false }, false],
  ["refuses a stopped task", { approved: false, outcome: "stopped", retryable: false }, false],
] as const)("%s", (_label, reply, approved) => {
  expect(readComputerConsentReply(reply)).toBe(approved);
});
it.each([
  ["an open dialog", { approved: false, outcome: "pending", retryable: true }, "approval_pending"],
  ["an expiry", { approved: false, outcome: "expired", retryable: true }, "approval_expired"],
  [
    "a missing window",
    { approved: false, outcome: "unavailable", retryable: true },
    "approval_unavailable",
  ],
  [
    "a full prompt queue",
    { approved: false, outcome: "busy", retryable: true },
    "approval_queue_full",
  ],
] as const)("refuses this call without binding the turn for %s", (_label, reply, code) => {
  expect(() => readComputerConsentReply(reply)).toThrow(
    expect.objectContaining({ code, effect: "not-dispatched", retryable: true }),
  );
});
it.each([
  ["the turn's re-request also expired", "expired", "approval_expired"],
  ["the dialog could not be shown again", "unavailable", "approval_unavailable"],
  ["other dialogs kept it from showing again", "busy", "approval_queue_full"],
] as const)("passes on that %s", (_label, outcome, code) => {
  expect(() => readComputerConsentReply({ approved: false, outcome, retryable: false })).toThrow(
    expect.objectContaining({
      code,
      retryable: false,
      message: expect.stringContaining("Do not ask again in this turn"),
    }),
  );
});
it.each([
  ["a bare approval without an outcome", { approved: true }],
  [
    "an approval that contradicts its outcome",
    { approved: false, outcome: "accept", retryable: false },
  ],
  ["a decline that claims approval", { approved: true, outcome: "decline", retryable: false }],
  ["an unknown outcome", { approved: false, outcome: "maybe", retryable: true }],
  ["a non-object reply", "approved"],
  ["no reply", null],
] as const)("fails closed on %s", (_label, reply) => {
  expect(() => readComputerConsentReply(reply)).toThrow(
    expect.objectContaining({ code: "approval_unavailable", retryable: true }),
  );
});
it("returns an open consent dialog to the agent as approval_pending without native input", async () => {
  const runtime = fixture();
  const pressKey = vi.spyOn(CuaComputerBackend.prototype, "pressKey");
  vi.spyOn(CuaComputerBackend.prototype, "missingPermissions").mockResolvedValue([]);
  const audit = vi
    .spyOn(ComputerManager.prototype, "recordComputerAudit")
    .mockImplementation(() => undefined);
  runtime.fetcher.mockImplementation(async (_url, options) => {
    const body = JSON.parse(String(options.body)) as Record<string, unknown>;
    runtime.requests.push(body);
    return Response.json(
      body.operation === "consent"
        ? { approved: false, outcome: "pending", retryable: true }
        : { ready: true },
    );
  });
  try {
    runtime.stage("approval-required");
    const result = await Effect.runPromise(
      runtime.tools.callTool(session, "computer_press_key", {
        key: "enter",
        include_screenshot: false,
      }),
    );
    expect(result.isError).toBe(true);
    const text = result.content.find((part) => part.type === "text");
    expect(JSON.parse(text?.type === "text" ? text.text : "{}")).toMatchObject({
      error: { code: "approval_pending", effect: "not-dispatched", retryable: true },
    });
    // A key press without a window names no app, so it asks about the Mac for this chat.
    expect(runtime.requests).toContainEqual({
      operation: "consent",
      threadId: session.threadId,
      turnId: "turn",
      app: { key: "\u0000mac", name: "your Mac", canAlwaysAllow: false },
    });
    expect(pressKey).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ effect: "refused", code: "approval_pending" }),
    );
  } finally {
    await runtime.dispose();
  }
});

it.each([
  [
    "Always allow",
    { approved: true, outcome: "accept", retryable: false, scope: "always" },
    "always",
  ],
  [
    "Allow for this chat",
    { approved: true, outcome: "accept", retryable: false, scope: "chat" },
    "chat",
  ],
  ["Don't allow", { approved: false, outcome: "decline", retryable: false }, "deny"],
  ["a stopped task", { approved: false, outcome: "stopped", retryable: false }, "deny"],
] as const)("reads an app answer: %s", (_label, reply, answer) => {
  expect(readComputerAppConsentReply(reply)).toBe(answer);
});
it("fails closed on an app accept without a scope and passes refusals on", () => {
  expect(() =>
    readComputerAppConsentReply({ approved: true, outcome: "accept", retryable: false }),
  ).toThrow(expect.objectContaining({ code: "approval_unavailable" }));
  expect(() =>
    readComputerAppConsentReply({ approved: false, outcome: "pending", retryable: true }),
  ).toThrow(expect.objectContaining({ code: "approval_pending" }));
});
it("asks once per app, stores Always allow for the desktop to list, and refuses denylisted apps without asking", async () => {
  const runtime = fixture();
  vi.spyOn(CuaComputerBackend.prototype, "missingPermissions").mockResolvedValue([]);
  vi.spyOn(CuaComputerBackend.prototype, "pressKey").mockRejectedValue(new Error("no driver"));
  vi.spyOn(ComputerManager.prototype, "recordComputerAudit").mockImplementation(() => undefined);
  const names = vi
    .spyOn(ComputerManager.prototype, "approvalAppNames")
    .mockResolvedValue({ names: ["Safari"], unresolved: false });
  runtime.fetcher.mockImplementation(async (_url, options) => {
    const body = JSON.parse(String(options.body)) as Record<string, unknown>;
    runtime.requests.push(body);
    return Response.json(
      body.operation === "consent"
        ? { approved: true, outcome: "accept", retryable: false, scope: "always" }
        : { ready: true },
    );
  });
  const consents = () => runtime.requests.filter((request) => request.operation === "consent");
  try {
    runtime.stage("approval-required");
    await Effect.runPromise(
      runtime.tools.callTool(session, "computer_press_key", { key: "enter", window_id: "w1" }),
    );
    expect(names).toHaveBeenCalledWith({ windowIds: ["w1"], pids: [], apps: [] });
    expect(consents()).toEqual([
      {
        operation: "consent",
        threadId: session.threadId,
        turnId: "turn",
        app: { key: "safari", name: "Safari", canAlwaysAllow: true },
      },
    ]);
    expect(
      JSON.parse(readFileSync(join(runtime.stateDir, "computer-app-approvals.json"), "utf8")).apps,
    ).toEqual([expect.objectContaining({ key: "safari", name: "Safari" })]);
    await Effect.runPromise(
      runtime.tools.callTool(session, "computer_press_key", { key: "tab", window_id: "w1" }),
    );
    expect(consents()).toHaveLength(1);

    names.mockResolvedValue({ names: ["System Settings"], unresolved: false });
    const refused = await Effect.runPromise(
      runtime.tools.callTool(session, "computer_press_key", { key: "tab", window_id: "w2" }),
    );
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("denylist");
    expect(consents()).toHaveLength(1);
  } finally {
    await runtime.dispose();
  }
});

it.each([
  ["Input Monitoring is not granted", { granted: false, listener: { ready: true } }, true],
  [
    "the listener failed",
    { granted: true, listener: { ready: false, error: "input_monitor_unavailable" } },
    true,
  ],
  ["no report came back", undefined, true],
  [
    "the listener starts on demand",
    { granted: true, listener: { ready: false, error: "input_monitor_idle" } },
    false,
  ],
  ["the listener is ready", { granted: true, listener: { ready: true } }, false],
] as const)(
  "foreground use the user asked for needs the Escape stop: %s",
  async (_label, escapeStop, refused) => {
    const runtime = fixture();
    vi.spyOn(CuaComputerBackend.prototype, "missingPermissions").mockResolvedValue([]);
    vi.spyOn(ComputerManager.prototype, "recordComputerAudit").mockImplementation(() => undefined);
    const raise = vi
      .spyOn(CuaComputerBackend.prototype, "raiseWindow")
      .mockRejectedValue(new Error("no driver"));
    runtime.fetcher.mockImplementation(async (_url, options) => {
      const body = JSON.parse(String(options.body)) as Record<string, unknown>;
      runtime.requests.push(body);
      return Response.json(
        body.operation === "state"
          ? { visibleThreads: [], ...(escapeStop ? { escapeStop } : {}) }
          : { ready: true },
      );
    });
    try {
      runtime.stage("full-access", "Show me the Calculator window.");
      const result = await Effect.runPromise(
        runtime.tools.callTool(session, "computer_activate_window", { window_id: "w1" }),
      );
      const text = JSON.stringify(result.content);
      if (refused) {
        expect(result.isError).toBe(true);
        expect(text).toContain("foreground_needs_input_monitoring");
        expect(text).toContain("Settings → Computer Use");
        expect(raise).not.toHaveBeenCalled();
      } else {
        expect(text).not.toContain("foreground_needs_input_monitoring");
      }
    } finally {
      await runtime.dispose();
    }
  },
);
it("does not ask the desktop about the Escape stop for background-only turns", async () => {
  const runtime = fixture();
  vi.spyOn(CuaComputerBackend.prototype, "missingPermissions").mockResolvedValue([]);
  vi.spyOn(ComputerManager.prototype, "recordComputerAudit").mockImplementation(() => undefined);
  try {
    runtime.stage("full-access", "Inspect Calculator in the background");
    const result = await Effect.runPromise(
      runtime.tools.callTool(session, "computer_activate_window", { window_id: "w1" }),
    );
    expect(JSON.stringify(result.content)).toContain("foreground_not_requested");
    expect(runtime.requests.some((request) => request.operation === "state")).toBe(false);
  } finally {
    await runtime.dispose();
  }
});
it("asks nothing to launch the isolated browser, then names the real browser", async () => {
  const runtime = fixture();
  vi.spyOn(CuaComputerBackend.prototype, "missingPermissions").mockResolvedValue([]);
  vi.spyOn(ComputerManager.prototype, "recordComputerAudit").mockImplementation(() => undefined);
  const names = vi
    .spyOn(ComputerManager.prototype, "approvalAppNames")
    .mockResolvedValue({ names: ["Google Chrome"], unresolved: false });
  runtime.fetcher.mockImplementation(async (_url, options) => {
    const body = JSON.parse(String(options.body)) as Record<string, unknown>;
    runtime.requests.push(body);
    return Response.json(
      body.operation === "consent"
        ? { approved: false, outcome: "decline", retryable: false }
        : { ready: true },
    );
  });
  const consents = () => runtime.requests.filter((request) => request.operation === "consent");
  try {
    runtime.stage("approval-required");
    await Effect.runPromise(
      runtime.tools.callTool(session, "computer_browser_prepare", {
        allow_launch: true,
        profile: { mode: "isolated_new" },
      }),
    );
    expect(consents()).toEqual([]);
    await Effect.runPromise(
      runtime.tools.callTool(session, "computer_browser_prepare", {
        pid: 4242,
        allow_launch: false,
      }),
    );
    expect(names).toHaveBeenLastCalledWith({ windowIds: [], pids: [4242], apps: [] });
    expect(consents()).toEqual([
      expect.objectContaining({
        app: { key: "google chrome", name: "Google Chrome", canAlwaysAllow: true },
      }),
    ]);
  } finally {
    await runtime.dispose();
  }
});

it("routes original Cua tools with the authorized Auto or Full Access mode and drops retired turns", async () => {
  const f = fixture();
  const native = { name: "click", description: "Cua click", inputSchema: { type: "object" } };
  const calls: Record<string, unknown>[] = [];
  f.fetcher.mockImplementation(async (_url, options) => {
    const call = JSON.parse(String(options.body));
    calls.push(call);
    return Response.json(
      call.operation === "originalCatalog"
        ? { tools: [native] }
        : call.operation === "originalCall"
          ? { content: [{ type: "text", text: "sent" }] }
          : { ready: true },
    );
  });
  const enable = (mode: "chat" | "request", runtimeMode: RuntimeMode, temporary = false) => {
    stageComputerTurn(session.threadId, {
      intent: { mode, generation: "active", originalCua: true },
      runtimeMode,
      temporary,
      label: "Test",
      text: "Click",
    });
    bindComputerTurn(session.threadId, authority.turnId);
  };
  try {
    for (const mode of ["approval-required", "auto-accept-edits"] as const) {
      enable("request", mode);
      const tools = await Effect.runPromise(f.tools.descriptorsFor(session));
      expect(tools.some((tool) => tool.name === "click")).toBe(false);
      expect(tools.some((tool) => tool.name === "computer_click")).toBe(true);
    }
    enable("request", "full-access");
    expect(
      await Effect.runPromise(f.tools.descriptorsFor({ ...session, grantedCapabilities: [] })),
    ).toEqual([]);
    expect(await Effect.runPromise(f.tools.descriptorsFor(session))).toEqual([native]);
    expect(f.tools.hasTool("click")).toBe(true);
    expect(f.tools.isWriteTool("click")).toBe(true);
    const args = { pid: 123, window_id: 12, x: 24, y: 16 };
    expect(
      (await Effect.runPromise(f.tools.callTool(session, "computer_click", args))).isError,
    ).toBe(true);
    expect(
      (await Effect.runPromise(f.tools.callTool(session, "click", args))).content[0]?.text,
    ).toBe("sent");
    expect(calls).toContainEqual(
      expect.objectContaining({
        operation: "begin",
        original: true,
        runtimeMode: "full-access",
        label: "Test",
      }),
    );
    expect(calls).toContainEqual({
      operation: "originalCall",
      threadId: session.threadId,
      turnId: authority.turnId,
      name: "click",
      args,
    });
    enable("chat", "full-access");
    expect(
      (await Effect.runPromise(f.tools.callTool(session, "click", args))).content[0]?.text,
    ).toBe("sent");
    enable("chat", "auto", true);
    expect(await Effect.runPromise(f.tools.descriptorsFor(session))).toEqual([native]);
    expect(
      (
        await Effect.runPromise(
          f.tools.callTool(session, "click", { ...args, runtimeMode: "full-access" }),
        )
      ).content[0]?.text,
    ).toBe("sent");
    const auto = calls.filter((item) => item.operation === "begin").at(-1);
    expect(auto).toMatchObject({
      original: true,
      runtimeMode: "auto",
      temporary: true,
    });
    expect(auto).not.toHaveProperty("label");
    enable("chat", "approval-required");
    expect((await Effect.runPromise(f.tools.callTool(session, "click", args))).isError).toBe(true);
    enable("chat", "full-access");
    f.retire();
    expect((await Effect.runPromise(f.tools.callTool(session, "click", args))).isError).toBe(true);
    expect(calls.filter((item) => item.operation === "originalCall")).toHaveLength(3);
  } finally {
    await f.dispose();
  }
});
