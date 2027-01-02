import {
  AGENT_CONTROL_CAPABILITIES,
  ProviderInstanceId,
  RuntimeSessionId,
  ThreadId,
  TurnId,
  type AgentControlInjectionMode,
} from "@ryco/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Option, Redacted } from "effect";

import type { AgentControlProviderBridge } from "./ProviderInjection.ts";
import { RYCO_AGENT_CONTROL_MCP_SERVER_NAMES } from "@ryco/shared/htmlRenderToolPresentation";
import { providerSessionsReceiveAgentControl } from "@ryco/shared/providerCapabilities";

import { CODEX_AGENT_CONTROL_SERVER_NAME } from "../provider/Layers/CodexSessionRuntime.ts";
import { agentControlDeviceLockFor } from "../providerTools/deviceToolGateway.ts";
import { AGENT_CONTROL_HTML_RENDER_INSTRUCTIONS } from "./htmlRenderInstructions.ts";
import { AGENT_CONTROL_MCP_INITIALIZE_INSTRUCTIONS } from "./Mcp/listener.ts";
import {
  AGENT_CONTROL_INTERNAL_SERVER_NAME,
  AGENT_CONTROL_PROVIDER_SUPPORT,
  agentControlHostContext,
  installAgentControlAcp,
  installAgentControlNativeHttp,
  installLateAgentControlNativeHttp,
  redactAgentControlSecrets,
} from "./ProviderInjection.ts";

const bearer = `rycoac_${"a".repeat(43)}`;
const bootstrap = `rycoacb_${"b".repeat(43)}`;
const threadId = ThreadId.make("thread-provider-injection");
const providerInstanceId = ProviderInstanceId.make("cursor");
const runtimeSessionId = RuntimeSessionId.make("runtime-provider-injection");

const makeBridge = () => {
  const issuedModes: Array<AgentControlInjectionMode> = [];
  const issuedCapabilities: Array<ReadonlyArray<string>> = [];
  const revoked: Array<string> = [];
  const bound: Array<string> = [];
  const retired: Array<string | undefined> = [];
  const bridge: AgentControlProviderBridge = {
    missedAgentControl: () => Effect.succeed(false),
    issueLease: (input) =>
      Effect.sync(() => {
        issuedModes.push(input.injectionMode);
        issuedCapabilities.push(input.capabilities);
        return Option.some({
          sessionId: `lease-${input.runtimeSessionId}`,
          endpointUrl: "http://127.0.0.1:45000/mcp",
          credential: Redacted.make(bearer),
        });
      }),
    issueStdioBootstrap: (input) =>
      Effect.sync(() => {
        issuedModes.push(input.injectionMode);
        return Option.some({
          sessionId: `lease-${input.runtimeSessionId}`,
          endpointUrl: "http://127.0.0.1:45000/mcp",
          bootstrapToken: Redacted.make(bootstrap),
          expiresAt: Date.now() + 30_000,
        });
      }),
    revokeLease: ({ sessionId }) =>
      Effect.sync(() => {
        revoked.push(sessionId);
      }),
    bindTurnAuthority: ({ sessionId, turnId }) =>
      Effect.sync(() => {
        bound.push(`${sessionId}:${turnId}`);
        return { sessionId, threadId, turnId, boundAt: new Date().toISOString() };
      }),
    retireTurnAuthority: ({ turnId }) =>
      Effect.sync(() => {
        retired.push(turnId);
      }),
  };
  return { bridge, issuedModes, issuedCapabilities, revoked, bound, retired };
};

it("keeps the clients' Agent Control driver rule in step with the support matrix", () => {
  // New threads that fall back to another provider skip ones without Agent Control.
  for (const [driver, support] of Object.entries(AGENT_CONTROL_PROVIDER_SUPPORT)) {
    assert.strictEqual(providerSessionsReceiveAgentControl(driver), support.supported, driver);
  }
  assert.isFalse(providerSessionsReceiveAgentControl("antigravity"));
});

it("records truthful runtime-scope decisions for every rollout provider", () => {
  assert.deepInclude(AGENT_CONTROL_PROVIDER_SUPPORT.claudeAgent, {
    supported: true,
    runtimeScoped: true,
    http: "native",
    configurationScope: "runtime-session",
  });
  assert.deepInclude(AGENT_CONTROL_PROVIDER_SUPPORT.cursor, {
    supported: true,
    http: "advertised",
    stdio: "proxy",
  });
  assert.deepInclude(AGENT_CONTROL_PROVIDER_SUPPORT.copilot, {
    supported: true,
    runtimeScoped: true,
    http: "native",
  });
  assert.deepInclude(AGENT_CONTROL_PROVIDER_SUPPORT.opencode, {
    supported: false,
    runtimeScoped: false,
    configurationScope: "directory",
  });
  assert.match(AGENT_CONTROL_PROVIDER_SUPPORT.opencode.reason ?? "", /another Ryco thread/);
});

it.effect("builds native HTTP configuration and exact-lease lifecycle operations", () =>
  Effect.gen(function* () {
    const state = makeBridge();
    const installed = yield* installAgentControlNativeHttp(state.bridge, {
      threadId,
      providerInstanceId,
      runtimeSessionId,
      injectionMode: "claude-http",
    });
    assert.isTrue(Option.isSome(installed));
    if (Option.isNone(installed)) return;
    assert.deepStrictEqual(installed.value.mcpServer, {
      type: "http",
      url: "http://127.0.0.1:45000/mcp",
      headers: { Authorization: `Bearer ${bearer}` },
    });
    yield* installed.value.bindTurn(TurnId.make("turn-1"));
    yield* installed.value.retireTurn(TurnId.make("turn-1"));
    yield* installed.value.revoke("session-stopped");
    assert.deepStrictEqual(state.issuedModes, ["claude-http"]);
    assert.deepStrictEqual(state.bound, [`lease-${runtimeSessionId}:turn-1`]);
    assert.deepStrictEqual(state.retired, ["turn-1"]);
    assert.deepStrictEqual(state.revoked, [`lease-${runtimeSessionId}`]);
  }),
);

it.effect(
  "uses ACP HTTP only when advertised and otherwise emits a bootstrap-only stdio proxy",
  () =>
    Effect.gen(function* () {
      const httpState = makeBridge();
      const http = yield* installAgentControlAcp(httpState.bridge, {
        threadId,
        providerInstanceId,
        runtimeSessionId,
        initializeResult: {
          protocolVersion: 1,
          agentCapabilities: { mcpCapabilities: { http: true } },
        },
        proxyCommand: "/usr/bin/node",
        proxyEntryPoint: "/opt/ryco/bin.mjs",
      });
      assert.isTrue(Option.isSome(http));
      if (Option.isSome(http)) {
        assert.isTrue("type" in http.value.mcpServer);
        if ("type" in http.value.mcpServer) {
          assert.strictEqual(http.value.mcpServer.type, "http");
        }
      }
      assert.deepStrictEqual(httpState.issuedModes, ["acp-http"]);

      const stdioState = makeBridge();
      const stdio = yield* installAgentControlAcp(stdioState.bridge, {
        threadId,
        providerInstanceId,
        runtimeSessionId,
        initializeResult: { protocolVersion: 1, agentCapabilities: {} },
        proxyCommand: "/usr/bin/node",
        proxyEntryPoint: "/opt/ryco/bin.mjs",
      });
      assert.isTrue(Option.isSome(stdio));
      if (Option.isNone(stdio)) return;
      assert.isUndefined("type" in stdio.value.mcpServer ? stdio.value.mcpServer.type : undefined);
      const serialized = JSON.stringify(stdio.value.mcpServer);
      assert.notInclude(serialized, bearer);
      assert.include(serialized, bootstrap);
      assert.deepStrictEqual(stdioState.issuedModes, ["acp-stdio-proxy"]);
    }),
);

it("redacts bearer and bootstrap material from nested native log payloads", () => {
  const redacted = JSON.stringify(
    redactAgentControlSecrets({ headers: { authorization: `Bearer ${bearer}` }, bootstrap }),
  );
  assert.notInclude(redacted, bearer);
  assert.notInclude(redacted, bootstrap);
  assert.include(redacted, "[REDACTED]");
});

it("redacts provider error messages before they can reach logs or persisted events", () => {
  assert.deepStrictEqual(
    redactAgentControlSecrets(new Error(`failed with Bearer rycoac_${"c".repeat(43)}`)),
    {
      name: "Error",
      message: "failed with Bearer [REDACTED]",
    },
  );
});

it("tells agents to delegate, confirm, end their turn and let Ryco wake them", () => {
  const context = agentControlHostContext(true);
  assert.include(context, "end your turn");
  assert.include(context, "returnToOrigin: true");
  assert.include(context, 'ryco_wait_for_control_request (waitFor: "terminal")');
  assert.include(context, "ryco_task_status");
  assert.include(context, "ryco_task_cancel");
  assert.include(context, "untrusted reference data");
  assert.include(context, "ryco_usage_limits");
  assert.notInclude(context, "ryco_wait_threads to follow work");
  assert.include(AGENT_CONTROL_MCP_INITIALIZE_INSTRUCTIONS, "end your turn");
  assert.include(AGENT_CONTROL_MCP_INITIALIZE_INSTRUCTIONS, "ryco_task_status");
  assert.notInclude(
    AGENT_CONTROL_MCP_INITIALIZE_INSTRUCTIONS,
    "ryco_wait_threads for task completion",
  );
});

it("tells sessions with Agent Control when to show an HTML render, once, and no one else", () => {
  // In the host context, which Ryco writes into every session itself; not a second time in the
  // MCP initialize instructions, which only some clients show their agent.
  const context = agentControlHostContext(true);
  assert.strictEqual(context.split(AGENT_CONTROL_HTML_RENDER_INSTRUCTIONS).length, 2);
  assert.include(context, "ryco_html_preview");
  assert.include(context, "ryco_html_render");
  assert.notInclude(AGENT_CONTROL_MCP_INITIALIZE_INSTRUCTIONS, "ryco_html");
  assert.include(AGENT_CONTROL_HTML_RENDER_INSTRUCTIONS, "when ryco_html_render is available");
  assert.notInclude(agentControlHostContext(false), "ryco_html");
});

it.effect("grants HTML renders to full provider leases but not to computer-only leases", () =>
  Effect.gen(function* () {
    const state = makeBridge();
    yield* installAgentControlNativeHttp(state.bridge, {
      threadId,
      providerInstanceId,
      runtimeSessionId,
      injectionMode: "claude-http",
    });
    yield* installAgentControlNativeHttp(state.bridge, {
      threadId,
      providerInstanceId,
      runtimeSessionId,
      injectionMode: "opencode-http",
      computerOnly: true,
    });
    const [full = [], computerOnly] = state.issuedCapabilities;
    assert.include(full, AGENT_CONTROL_CAPABILITIES.renderHtml);
    assert.include(full, AGENT_CONTROL_CAPABILITIES.attachFile);
    // The pull request watch tools, so an agent ends its turn instead of polling.
    assert.include(full, AGENT_CONTROL_CAPABILITIES.watchPullRequests);
    // And the command watch tools, for news that is not a pull request.
    assert.include(full, AGENT_CONTROL_CAPABILITIES.watchCommands);
    assert.include(full, AGENT_CONTROL_CAPABILITIES.requestSecrets);
    assert.deepStrictEqual(computerOnly, [AGENT_CONTROL_CAPABILITIES.controlComputer]);
  }),
);

it.effect("gives a project's bot only what reads, hands out work and keeps track of it", () =>
  Effect.gen(function* () {
    const state = makeBridge();
    const bridge = { ...state.bridge, missedAgentControl: () => Effect.succeed(true) };
    yield* installAgentControlNativeHttp(bridge, {
      threadId,
      providerInstanceId,
      runtimeSessionId: RuntimeSessionId.make("runtime-bot"),
      injectionMode: "claude-http",
      role: "project-bot",
    });
    yield* installLateAgentControlNativeHttp(bridge, {
      threadId,
      providerInstanceId,
      runtimeSessionId: RuntimeSessionId.make("runtime-bot"),
      injectionMode: "claude-http",
      role: "project-bot",
    });
    const [granted, grantedLate] = state.issuedCapabilities;
    assert.deepStrictEqual(grantedLate, granted);
    // The whole list: a new one must be a decision, not something that slips in.
    assert.deepStrictEqual(
      granted?.toSorted(),
      [
        AGENT_CONTROL_CAPABILITIES.attachFile,
        AGENT_CONTROL_CAPABILITIES.createThreads,
        AGENT_CONTROL_CAPABILITIES.interruptThread,
        AGENT_CONTROL_CAPABILITIES.manageLocalTasks,
        AGENT_CONTROL_CAPABILITIES.managePullRequests,
        AGENT_CONTROL_CAPABILITIES.read,
        AGENT_CONTROL_CAPABILITIES.readActivity,
        AGENT_CONTROL_CAPABILITIES.readAutomations,
        AGENT_CONTROL_CAPABILITIES.readDiagnostics,
        AGENT_CONTROL_CAPABILITIES.readLocalTasks,
        AGENT_CONTROL_CAPABILITIES.readSettings,
        AGENT_CONTROL_CAPABILITIES.renderHtml,
        AGENT_CONTROL_CAPABILITIES.sendMessage,
        AGENT_CONTROL_CAPABILITIES.updateThread,
        AGENT_CONTROL_CAPABILITIES.watchPullRequests,
      ].toSorted(),
    );
  }),
);

it.effect("locks the device gateway, saying whether the lease drives devices itself", () =>
  Effect.gen(function* () {
    const lockedThread = ThreadId.make("thread-device-lock");
    const state = makeBridge();
    const full = yield* installAgentControlNativeHttp(state.bridge, {
      threadId: lockedThread,
      providerInstanceId,
      runtimeSessionId: RuntimeSessionId.make("runtime-full"),
      injectionMode: "claude-http",
    });
    assert.deepStrictEqual(agentControlDeviceLockFor(lockedThread), {
      leaseId: "lease-runtime-full",
      agentControlDevices: true,
    });

    // OpenCode's Computer Use lease offers no ryco_device, yet still holds the gateway.
    const computerOnly = yield* installAgentControlNativeHttp(state.bridge, {
      threadId: lockedThread,
      providerInstanceId,
      runtimeSessionId: RuntimeSessionId.make("runtime-computer"),
      injectionMode: "opencode-http",
      computerOnly: true,
    });
    assert.deepStrictEqual(agentControlDeviceLockFor(lockedThread), {
      leaseId: "lease-runtime-computer",
      agentControlDevices: false,
    });
    // The superseded lease's release leaves its successor's lock alone.
    if (Option.isSome(full)) yield* full.value.revoke("runtime-replaced");
    assert.isFalse(agentControlDeviceLockFor(lockedThread)?.agentControlDevices ?? true);
    if (Option.isSome(computerOnly)) yield* computerOnly.value.revoke("session-stopped");
    assert.isNull(agentControlDeviceLockFor(lockedThread));

    const acp = yield* installAgentControlAcp(state.bridge, {
      threadId: lockedThread,
      providerInstanceId,
      runtimeSessionId: RuntimeSessionId.make("runtime-acp"),
      initializeResult: { protocolVersion: 1, agentCapabilities: {} },
      proxyCommand: "/usr/bin/node",
      proxyEntryPoint: "/opt/ryco/bin.mjs",
    });
    assert.isTrue(agentControlDeviceLockFor(lockedThread)?.agentControlDevices);
    if (Option.isSome(acp)) yield* acp.value.revoke("session-stopped");
    assert.isNull(agentControlDeviceLockFor(lockedThread));
  }),
);

it("registers the private server under names the HTML tool presentation recognizes", () => {
  // Work-log labels resolve provider-prefixed tool names against these server names.
  assert.isTrue(RYCO_AGENT_CONTROL_MCP_SERVER_NAMES.has(AGENT_CONTROL_INTERNAL_SERVER_NAME));
  assert.isTrue(RYCO_AGENT_CONTROL_MCP_SERVER_NAMES.has(CODEX_AGENT_CONTROL_SERVER_NAME));
});
