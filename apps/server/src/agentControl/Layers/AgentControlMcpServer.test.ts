import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_DELEGATION_MCP_TOOLS,
  AGENT_CONTROL_LOCAL_TASK_MCP_TOOLS,
  AGENT_CONTROL_MCP_TOOLS,
  AGENT_CONTROL_QUEUE_MCP_TOOLS,
  AGENT_CONTROL_SECRET_REQUEST_MCP_TOOL,
  AgentControlProposalId,
  AgentControlRequestId,
  ProviderInstanceId,
  RuntimeSessionId,
  ServerSettings,
  ThreadId,
  TurnId,
  type AgentControlCapability,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type AgentControlProposal,
  type AgentControlProposalStreamProposalEvent,
} from "@ryco/contracts";
import { assert, it } from "@effect/vitest";
import { vi } from "vitest";
import {
  Context,
  Effect,
  Exit,
  Fiber,
  Latch,
  Layer,
  Option,
  PubSub,
  Redacted,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect";

import type { ProjectionSnapshotQueryShape } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import { DeviceManager } from "../../device/DeviceManager.ts";
import { FakeDeviceBackend } from "../../device/FakeDeviceBackend.ts";
import { DeviceService } from "../../device/Services/DeviceService.ts";

/** Counts loads of `ryco_device`'s module, which must never load at boot. */
const deviceRoutineModule = vi.hoisted(() => ({ loads: 0 }));
vi.mock("../Mcp/deviceRoutineTools.ts", async (importOriginal) => {
  deviceRoutineModule.loads += 1;
  return await importOriginal();
});
import { CompletionReturnRepositoryLive } from "../../persistence/Layers/AgentControlCompletionReturns.ts";
import { AgentControlProposalRepositoryLive } from "../../persistence/Layers/AgentControlProposals.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ServerSettingsService, type ServerSettingsShape } from "../../serverSettings.ts";
import { describeStartupPhasesOverlapping } from "../../startupStallMonitor.ts";
import { ServerConfig, type ServerConfigShape } from "../../config.ts";
import { HtmlRender } from "../../htmlRender/HtmlRender.ts";
import { LocalTaskService, type LocalTaskServiceShape } from "../../tasks/LocalTaskService.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../../orchestration/Services/OrchestrationEngine.ts";
import {
  WorkspaceAccessPolicy,
  type WorkspaceAccessPolicyShape,
} from "../../workspace/Services/WorkspaceAccessPolicy.ts";
import {
  AGENT_CONTROL_MCP_MAX_BODY_BYTES,
  AGENT_CONTROL_MCP_PATH,
  AGENT_CONTROL_PRIVATE_MCP_MAX_BODY_BYTES,
} from "../Mcp/transportGuard.ts";
import { withHtmlRenderTools } from "../Mcp/htmlRenderTools.ts";
import { makeAgentControlMcpListener } from "../Mcp/listener.ts";
import { makeAgentControlMcpTools, type AgentControlMcpToolDeps } from "../Mcp/tools.ts";
import {
  AgentControlPolicy,
  type AgentControlPolicyShape,
} from "../Services/AgentControlPolicy.ts";
import { AgentControlProposalEvents } from "../Services/AgentControlProposalEvents.ts";
import { AgentControlProposalService } from "../Services/AgentControlProposalService.ts";
import {
  AgentControlSessionRegistry,
  type AgentControlIssuedLease,
  type AgentControlSessionRegistryShape,
} from "../Services/AgentControlSessionRegistry.ts";
import { AgentControlMcpServerLive } from "./AgentControlMcpServer.ts";
import { AgentControlPolicyLive } from "./AgentControlPolicy.ts";
import { AgentControlSessionRegistryLive } from "./AgentControlSessionRegistry.ts";

const callerThreadId = ThreadId.make("thread-caller");
const codexInstance = ProviderInstanceId.make("codex");
const runtime1 = RuntimeSessionId.make("runtime-1");

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);

const die = (name: string) => (): never => {
  throw new Error(`${name} not stubbed`);
};

const projectionsStub: ProjectionSnapshotQueryShape = {
  getCommandReadModel: die("getCommandReadModel"),
  getSnapshot: die("getSnapshot"),
  getShellSnapshot: () =>
    Effect.succeed({ snapshotSequence: 0, projects: [], threads: [], updatedAt: T0 }),
  getSnapshotSequence: die("getSnapshotSequence"),
  getCounts: die("getCounts"),
  getActiveProjectByWorkspaceRoot: die("getActiveProjectByWorkspaceRoot"),
  getProjectShellById: () => Effect.succeed(Option.none()),
  getFirstActiveThreadIdByProjectId: die("getFirstActiveThreadIdByProjectId"),
  getThreadCheckpointContext: die("getThreadCheckpointContext"),
  getThreadShellById: () => Effect.succeed(Option.none()),
  getThreadDetailById: die("getThreadDetailById"),
  searchThreadMessages: die("searchThreadMessages"),
};

const T0 = "2026-08-18T00:00:00.000Z";

const pendingProposal: AgentControlProposal = {
  proposalId: AgentControlProposalId.make("proposal-wait"),
  requestId: AgentControlRequestId.make("request-wait"),
  principal: {
    kind: "provider-session",
    threadId: callerThreadId,
    providerInstanceId: codexInstance,
  },
  planVersion: 1,
  plan: {
    kind: "sendMessage",
    threadId: ThreadId.make("thread-other"),
    text: "Queued message.",
    delivery: "queue",
  },
  planDigest: "a".repeat(64),
  riskTags: [],
  promptSummary: null,
  status: "pending-user-approval",
  createdAt: T0,
  updatedAt: T0,
  expiresAt: "2099-01-01T00:00:00.000Z",
  decidedAt: null,
  result: null,
};

const makeToolDeps = (
  policy: AgentControlPolicyShape,
  events: Effect.Effect<
    PubSub.Subscription<AgentControlProposalStreamProposalEvent>,
    never,
    Scope.Scope
  >,
): AgentControlMcpToolDeps => ({
  policy,
  proposals: {
    getProposal: (proposalId) =>
      Effect.succeed(
        proposalId === pendingProposal.proposalId ? Option.some(pendingProposal) : Option.none(),
      ),
  },
  proposalEvents: { subscribe: events },
  projections: projectionsStub,
  getProviders: Effect.succeed([]),
});

/**
 * Boot a real registry (enabled feature gate) plus the real loopback
 * listener, publish the endpoint, and hand the test a leased credential.
 */
const withListener = <A, E>(
  run: (input: {
    readonly origin: string;
    readonly url: string;
    readonly registry: AgentControlSessionRegistryShape;
    readonly lease: AgentControlIssuedLease;
  }) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const registryContext = yield* Layer.build(
        AgentControlSessionRegistryLive.pipe(
          Layer.provideMerge(AgentControlPolicyLive),
          Layer.provideMerge(ServerSettingsService.layerTest({ agentControl: { enabled: true } })),
        ),
      );
      const registry = Context.get(registryContext, AgentControlSessionRegistry);
      const policy = Context.get(registryContext, AgentControlPolicy);
      const waitPubsub = yield* PubSub.unbounded<AgentControlProposalStreamProposalEvent>();
      const tools = makeAgentControlMcpTools(makeToolDeps(policy, PubSub.subscribe(waitPubsub)));

      const handle = yield* makeAgentControlMcpListener({ registry, tools: Effect.succeed(tools) });
      yield* registry.publishEndpoint({ url: handle.url });

      const lease = yield* registry.issueLease({
        threadId: callerThreadId,
        providerInstanceId: codexInstance,
        runtimeSessionId: runtime1,
        capabilities: [
          AGENT_CONTROL_CAPABILITIES.read,
          AGENT_CONTROL_CAPABILITIES.createProject,
          AGENT_CONTROL_CAPABILITIES.updateProject,
          AGENT_CONTROL_CAPABILITIES.removeProject,
          AGENT_CONTROL_CAPABILITIES.readSettings,
          AGENT_CONTROL_CAPABILITIES.changeSettings,
        ],
        injectionMode: "codex-http",
      });
      assert.isTrue(Option.isSome(lease));

      return yield* run({
        origin: `http://127.0.0.1:${handle.port}`,
        url: handle.url,
        registry,
        lease: (lease as Option.Some<AgentControlIssuedLease>).value,
      });
    }),
  );

interface McpHttpResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
}

const post = (
  url: string,
  input: {
    readonly body?: string;
    readonly bearer?: string;
    readonly headers?: Record<string, string>;
    readonly method?: string;
  },
): Effect.Effect<McpHttpResponse> =>
  Effect.promise(async () => {
    const response = await fetch(url, {
      method: input.method ?? "POST",
      headers: {
        "content-type": "application/json",
        ...(input.bearer === undefined ? {} : { authorization: `Bearer ${input.bearer}` }),
        ...input.headers,
      },
      ...(input.method === "GET" ? {} : { body: input.body ?? "{}" }),
    });
    return { status: response.status, headers: response.headers, body: await response.text() };
  });

const rpc = (
  url: string,
  bearer: string,
  method: string,
  params?: unknown,
  id: number | null = 1,
) =>
  post(url, {
    bearer,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      ...(params === undefined ? {} : { params }),
    }),
  });

const parseBody = (response: McpHttpResponse): Record<string, unknown> =>
  JSON.parse(response.body) as Record<string, unknown>;

it.live("speaks the MCP protocol: initialize, ping, tools/list, tools/call", () =>
  withListener(({ url, lease }) =>
    Effect.gen(function* () {
      const bearer = Redacted.value(lease.credential);

      const initialize = yield* rpc(url, bearer, "initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "codex", version: "1" },
      });
      assert.strictEqual(initialize.status, 200);
      assert.isNull(initialize.headers.get("access-control-allow-origin"));
      const initializeResult = parseBody(initialize).result as Record<string, unknown>;
      assert.strictEqual(initializeResult.protocolVersion, "2025-03-26");
      assert.deepStrictEqual(initializeResult.capabilities, { tools: { listChanged: false } });
      assert.include(initializeResult.instructions as string, "user approval");

      const initialized = yield* post(url, {
        bearer,
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      assert.strictEqual(initialized.status, 202);

      const ping = yield* rpc(url, bearer, "ping");
      assert.deepStrictEqual(parseBody(ping).result, {});

      const toolsList = yield* rpc(url, bearer, "tools/list");
      const tools = (parseBody(toolsList).result as { tools: ReadonlyArray<{ name: string }> })
        .tools;
      assert.deepStrictEqual(
        tools.map((tool) => tool.name).toSorted(),
        [
          AGENT_CONTROL_MCP_TOOLS.context,
          AGENT_CONTROL_MCP_TOOLS.capabilities,
          AGENT_CONTROL_MCP_TOOLS.listProjects,
          AGENT_CONTROL_MCP_TOOLS.listThreads,
          AGENT_CONTROL_MCP_TOOLS.listWorkspaces,
          AGENT_CONTROL_MCP_TOOLS.readWorkspace,
          AGENT_CONTROL_MCP_TOOLS.planWorkspace,
          AGENT_CONTROL_MCP_TOOLS.readThread,
          AGENT_CONTROL_MCP_TOOLS.readControlRequest,
          AGENT_CONTROL_MCP_TOOLS.waitForControlRequest,
          AGENT_CONTROL_MCP_TOOLS.settingsSummary,
          AGENT_CONTROL_MCP_TOOLS.proposeProjectCreate,
          AGENT_CONTROL_MCP_TOOLS.proposeProjectUpdate,
          AGENT_CONTROL_MCP_TOOLS.proposeProjectRemove,
          AGENT_CONTROL_MCP_TOOLS.proposeSettingsChange,
        ].toSorted(),
      );

      const contextCall = yield* rpc(url, bearer, "tools/call", {
        name: AGENT_CONTROL_MCP_TOOLS.context,
        arguments: {},
      });
      const callResult = parseBody(contextCall).result as {
        readonly isError?: boolean;
        readonly structuredContent: { readonly threadId: string };
      };
      assert.isUndefined(callResult.isError);
      assert.strictEqual(callResult.structuredContent.threadId, "thread-caller");
    }),
  ),
);

it.live("exchanges an ACP stdio bootstrap exactly once on the private listener", () =>
  withListener(({ url, registry }) =>
    Effect.gen(function* () {
      const issued = yield* registry.issueStdioBootstrap({
        threadId: callerThreadId,
        providerInstanceId: ProviderInstanceId.make("cursor"),
        runtimeSessionId: runtime1,
        capabilities: [AGENT_CONTROL_CAPABILITIES.read],
        injectionMode: "acp-stdio-proxy",
      });
      assert.isTrue(Option.isSome(issued));
      if (Option.isNone(issued)) return;
      const bootstrapUrl = url.replace(/\/mcp$/, "/_agent-control/bootstrap");
      const token = Redacted.value(issued.value.bootstrapToken);
      const first = yield* post(bootstrapUrl, { body: JSON.stringify({ token }) });
      assert.strictEqual(first.status, 200);
      const payload = JSON.parse(first.body) as { authorization: string; endpointUrl: string };
      assert.match(payload.authorization, /^Bearer rycoac_/);
      assert.strictEqual(payload.endpointUrl, url);
      const second = yield* post(bootstrapUrl, { body: JSON.stringify({ token }) });
      assert.strictEqual(second.status, 401);
    }),
  ),
);

it.live("rejects missing, malformed, unknown, and revoked credentials with 401", () =>
  withListener(({ url, registry, lease }) =>
    Effect.gen(function* () {
      const noAuth = yield* post(url, { body: "{}" });
      assert.strictEqual(noAuth.status, 401);
      assert.strictEqual(noAuth.headers.get("www-authenticate"), "Bearer");
      assert.isNull(noAuth.headers.get("access-control-allow-origin"));

      const malformed = yield* post(url, { bearer: "hub-session-token", body: "{}" });
      assert.strictEqual(malformed.status, 401);

      const external = yield* post(url, { bearer: `rycoext_${"A".repeat(43)}`, body: "{}" });
      assert.strictEqual(external.status, 401);

      const unknown = yield* post(url, { bearer: `rycoac_${"B".repeat(43)}`, body: "{}" });
      assert.strictEqual(unknown.status, 401);

      const bearer = Redacted.value(lease.credential);
      const before = yield* rpc(url, bearer, "ping");
      assert.strictEqual(before.status, 200);
      yield* registry.revokeLeases({ threadId: callerThreadId, reason: "runtime-teardown" });
      const revoked = yield* rpc(url, bearer, "ping");
      assert.strictEqual(revoked.status, 401);
    }),
  ),
);

it.live("refuses browser, hub, and desktop-control transport surfaces", () =>
  withListener(({ origin, url, lease }) =>
    Effect.gen(function* () {
      const bearer = Redacted.value(lease.credential);

      const withOrigin = yield* post(url, {
        bearer,
        headers: { origin: "https://evil.example" },
      });
      assert.strictEqual(withOrigin.status, 403);
      assert.isNull(withOrigin.headers.get("access-control-allow-origin"));

      const withCookie = yield* post(url, { bearer, headers: { cookie: "ryco_session=abc" } });
      assert.strictEqual(withCookie.status, 403);

      const withDesktopControl = yield* post(url, {
        bearer,
        headers: { "x-ryco-desktop-control": "token" },
      });
      assert.strictEqual(withDesktopControl.status, 403);

      const get = yield* post(url, { bearer, method: "GET" });
      assert.strictEqual(get.status, 405);

      const wrongPath = yield* post(`${origin}/rpc`, { bearer });
      assert.strictEqual(wrongPath.status, 404);
      assert.strictEqual(url, `${origin}${AGENT_CONTROL_MCP_PATH}`);
    }),
  ),
);

it.live("bounds request bodies, refuses batches, and answers protocol errors", () =>
  withListener(({ url, lease }) =>
    Effect.gen(function* () {
      const bearer = Redacted.value(lease.credential);

      const batch = yield* post(url, {
        bearer,
        body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }]),
      });
      assert.strictEqual(batch.status, 400);
      assert.strictEqual((parseBody(batch).error as { code: number }).code, -32600);

      const invalidJson = yield* post(url, { bearer, body: "{nope" });
      assert.strictEqual(invalidJson.status, 400);
      assert.strictEqual((parseBody(invalidJson).error as { code: number }).code, -32700);

      // Authenticated sessions may send a whole HTML page; only past the private cap is a 413.
      const pageSized = yield* rpc(url, bearer, "ping", {
        padding: "y".repeat(AGENT_CONTROL_MCP_MAX_BODY_BYTES * 8),
      });
      assert.strictEqual(pageSized.status, 200);
      assert.deepStrictEqual(parseBody(pageSized).result, {});
      const oversized = yield* post(url, {
        bearer,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "ping",
          params: { padding: "y".repeat(AGENT_CONTROL_PRIVATE_MCP_MAX_BODY_BYTES + 1) },
        }),
      });
      assert.strictEqual(oversized.status, 413);

      // The unauthenticated bootstrap exchange keeps the small bound.
      const bootstrap = yield* post(url.replace(/\/mcp$/, "/_agent-control/bootstrap"), {
        body: JSON.stringify({ token: "x".repeat(AGENT_CONTROL_MCP_MAX_BODY_BYTES + 1) }),
      });
      assert.strictEqual(bootstrap.status, 413);

      const unknownMethod = yield* rpc(url, bearer, "resources/list");
      assert.strictEqual((parseBody(unknownMethod).error as { code: number }).code, -32601);

      const unknownTool = yield* rpc(url, bearer, "tools/call", {
        name: "ryco_create_threads",
        arguments: {},
      });
      const denied = parseBody(unknownTool).result as {
        readonly isError: boolean;
        readonly content: ReadonlyArray<{ readonly text: string }>;
      };
      assert.isTrue(denied.isError);
      assert.include(denied.content[0]?.text ?? "", "Exact active-turn");
    }),
  ),
);

it.live("carries a page-sized ryco_html_render call through the private listener", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const registryContext = yield* Layer.build(
        AgentControlSessionRegistryLive.pipe(
          Layer.provideMerge(AgentControlPolicyLive),
          Layer.provideMerge(ServerSettingsService.layerTest({ agentControl: { enabled: true } })),
        ),
      );
      const registry = Context.get(registryContext, AgentControlSessionRegistry);
      const policy = Context.get(registryContext, AgentControlPolicy);
      const waitPubsub = yield* PubSub.unbounded<AgentControlProposalStreamProposalEvent>();
      const attachmentsDir = yield* Effect.promise(() =>
        mkdtemp(join(tmpdir(), "ryco-mcp-html-listener-")),
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => rm(attachmentsDir, { recursive: true, force: true })),
      );
      const dispatched: Array<OrchestrationCommand> = [];
      const tools = yield* withHtmlRenderTools(
        makeAgentControlMcpTools(makeToolDeps(policy, PubSub.subscribe(waitPubsub))),
        {
          attachmentsDir,
          registry,
          policy,
          projections: {
            listThreadMessagesByTurn: () => Effect.succeed([]),
            getThreadCheckpointContext: () => Effect.succeed(Option.none()),
          },
          workspaceAccess: { assertExistingPath: die("assertExistingPath") },
          engine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command);
                return { sequence: dispatched.length };
              }),
          },
          htmlRender: {
            prepare: (input) => Effect.succeed(input.html),
            measure: () => Effect.succeed(undefined),
            preview: die("preview"),
          },
          tempDirectories: [],
        },
      );
      const handle = yield* makeAgentControlMcpListener({ registry, tools: Effect.succeed(tools) });
      yield* registry.publishEndpoint({ url: handle.url });
      const lease = yield* registry.issueLease({
        threadId: callerThreadId,
        providerInstanceId: codexInstance,
        runtimeSessionId: runtime1,
        capabilities: [AGENT_CONTROL_CAPABILITIES.renderHtml],
        injectionMode: "codex-http",
      });
      const issued = (lease as Option.Some<AgentControlIssuedLease>).value;
      yield* registry.bindTurnAuthority({
        sessionId: issued.sessionId,
        turnId: TurnId.make("turn-html"),
      });
      // Near the 512,000-character limit: about 550 KiB on the wire, far over the 128 KiB bound.
      const html = `<p>${"Umsatz ü ".repeat(56_000)}</p>`;
      const response = yield* rpc(handle.url, Redacted.value(issued.credential), "tools/call", {
        name: "ryco_html_render",
        arguments: { html, title: "Large page", height: 600 },
      });
      assert.strictEqual(response.status, 200);
      const result = parseBody(response).result as {
        readonly isError?: boolean;
        readonly content: ReadonlyArray<{ readonly text: string }>;
      };
      assert.isUndefined(result.isError, result.content[0]?.text);
      assert.strictEqual(dispatched.length, 1);
      const [command] = dispatched;
      assert.strictEqual(command?.type, "thread.message.assistant.complete");
      if (command?.type !== "thread.message.assistant.complete") return;
      assert.strictEqual(command.attachments?.[0]?.sizeBytes, Buffer.byteLength(html, "utf8"));
    }),
  ),
);

it.live("lease revocation aborts an in-flight wait request", () =>
  withListener(({ url, registry, lease }) =>
    Effect.gen(function* () {
      const bearer = Redacted.value(lease.credential);
      const fiber = yield* Effect.forkChild(
        rpc(url, bearer, "tools/call", {
          name: AGENT_CONTROL_MCP_TOOLS.waitForControlRequest,
          arguments: { proposalId: "proposal-wait", timeoutMs: 30_000 },
        }),
      );
      yield* Effect.sleep("150 millis");
      yield* registry.revokeLeases({ threadId: callerThreadId, reason: "runtime-teardown" });
      const response = yield* Fiber.join(fiber);
      assert.strictEqual(response.status, 200);
      assert.strictEqual((parseBody(response).error as { code: number }).code, -32603);
    }),
  ),
);

// ── Lifecycle layer ───────────────────────────────────────────────────

const proposalServiceStub = Layer.succeed(AgentControlProposalService, {
  submit: die("submit"),
  getQueue: die("getQueue"),
  getProposal: () => Effect.succeed(Option.none()),
  accept: die("accept"),
  reject: die("reject"),
  expireOverdue: die("expireOverdue"),
  subscribeQueue: die("subscribeQueue"),
});

const proposalEventsStub = Layer.effect(
  AgentControlProposalEvents,
  Effect.gen(function* () {
    const pubsub = yield* PubSub.unbounded<AgentControlProposalStreamProposalEvent>();
    return {
      publish: die("publish"),
      currentRevision: Effect.succeed(0),
      subscribe: PubSub.subscribe(pubsub),
      get changes() {
        return Stream.fromPubSub(pubsub);
      },
    };
  }),
);

const providerRegistryStub = Layer.succeed(ProviderRegistry, {
  getProviders: Effect.succeed([]),
  revalidateStale: Effect.succeed([]),
  refresh: die("refresh"),
  refreshInstance: die("refreshInstance"),
  getProviderMaintenanceCapabilitiesForInstance: die(
    "getProviderMaintenanceCapabilitiesForInstance",
  ),
  setProviderMaintenanceActionState: die("setProviderMaintenanceActionState"),
  streamChanges: Stream.empty,
});

/** An engine double whose domain event feed never publishes unless a test passes its own. */
const engineStub = (events?: PubSub.PubSub<OrchestrationEvent>) =>
  Layer.effect(
    OrchestrationEngineService,
    Effect.gen(function* () {
      const feed = events ?? (yield* PubSub.unbounded<OrchestrationEvent>());
      return {
        dispatch: die("dispatch"),
        subscribeDomainEvents: Effect.map(PubSub.subscribe(feed), Stream.fromSubscription),
      } as unknown as OrchestrationEngineShape;
    }),
  );

const makeMcpServerLayer = (
  settingsLayer: Layer.Layer<ServerSettingsService>,
  options: {
    readonly projections?: ProjectionSnapshotQueryShape;
    readonly events?: PubSub.PubSub<OrchestrationEvent>;
  } = {},
) =>
  AgentControlMcpServerLive.pipe(
    Layer.provideMerge(AgentControlSessionRegistryLive),
    Layer.provideMerge(AgentControlPolicyLive),
    Layer.provideMerge(proposalServiceStub),
    Layer.provideMerge(proposalEventsStub),
    Layer.provideMerge(
      Layer.succeed(ProjectionSnapshotQuery, options.projections ?? projectionsStub),
    ),
    Layer.provideMerge(engineStub(options.events)),
    Layer.provideMerge(providerRegistryStub),
    Layer.provideMerge(settingsLayer),
  );

it.live("feature-disabled mode starts no listener and issues no leases", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(makeMcpServerLayer(ServerSettingsService.layerTest({})));
      const registry = Context.get(context, AgentControlSessionRegistry);
      assert.isTrue(Option.isNone(yield* registry.currentEndpoint));
      const lease = yield* registry.issueLease({
        threadId: callerThreadId,
        providerInstanceId: codexInstance,
        runtimeSessionId: runtime1,
        capabilities: [AGENT_CONTROL_CAPABILITIES.read],
        injectionMode: "codex-http",
      });
      assert.isTrue(Option.isNone(lease));
    }),
  ),
);

it.live("enabled mode starts a loopback listener and publishes its endpoint", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(
        makeMcpServerLayer(ServerSettingsService.layerTest({ agentControl: { enabled: true } })),
      );
      const registry = Context.get(context, AgentControlSessionRegistry);
      const endpoint = yield* registry.currentEndpoint;
      assert.isTrue(Option.isSome(endpoint));
      const url = (endpoint as Option.Some<{ url: string }>).value.url;
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);

      // The listener is really up: an unauthenticated probe gets 401.
      const probe = yield* post(url, { body: "{}" });
      assert.strictEqual(probe.status, 401);
    }),
  ),
);

it.live("attributes the initial listener start as a named startup phase", () =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* Layer.build(
        makeMcpServerLayer(ServerSettingsService.layerTest({ agentControl: { enabled: true } })),
      );
      assert.isTrue(
        describeStartupPhasesOverlapping(Date.now(), 60_000).some((phase) =>
          phase.startsWith("agent-control.listener.start ("),
        ),
      );
    }),
  ),
);

it.live("wakes a private ryco_wait_threads on the engine's events for the waited thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const events = yield* PubSub.unbounded<OrchestrationEvent>();
      const waitedThreadId = ThreadId.make("thread-waited");
      let reads = 0;
      const firstRead = yield* Latch.make(false);
      const busyShell = {
        id: waitedThreadId,
        projectId: "project-1",
        title: "Waited",
        modelSelection: { instanceId: "codex", model: "gpt-5.6" },
        runtimeMode: "auto",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        latestTurn: null,
        createdAt: T0,
        updatedAt: T0,
        archivedAt: null,
        session: null,
        latestUserMessageAt: null,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        hasActionableProposedPlan: false,
        backgroundLiveness: "working",
      };
      const projections: ProjectionSnapshotQueryShape = {
        ...projectionsStub,
        getThreadShellById: () =>
          Effect.sync(() => {
            reads += 1;
            return Option.some(busyShell as never);
          }).pipe(Effect.tap(() => firstRead.open)),
      };
      const context = yield* Layer.build(
        makeMcpServerLayer(ServerSettingsService.layerTest({ agentControl: { enabled: true } }), {
          projections,
          events,
        }),
      );
      const registry = Context.get(context, AgentControlSessionRegistry);
      const endpoint = yield* registry.currentEndpoint;
      const url = (endpoint as Option.Some<{ url: string }>).value.url;
      const lease = yield* registry.issueLease({
        threadId: callerThreadId,
        providerInstanceId: codexInstance,
        runtimeSessionId: RuntimeSessionId.make("runtime-wait"),
        capabilities: [AGENT_CONTROL_CAPABILITIES.read],
        injectionMode: "codex-http",
      });
      const bearer = Redacted.value(
        (lease as Option.Some<AgentControlIssuedLease>).value.credential,
      );
      const call = yield* Effect.forkChild(
        rpc(url, bearer, "tools/call", {
          name: "ryco_wait_threads",
          arguments: { threadIds: [waitedThreadId], timeoutMs: 1_200 },
        }),
      );
      // The wait subscribes before its first read.
      yield* firstRead.await;
      yield* PubSub.publish(events, {
        type: "thread.session-set",
        aggregateKind: "thread",
        aggregateId: waitedThreadId,
        payload: { threadId: waitedThreadId },
      } as unknown as OrchestrationEvent);
      const response = yield* Fiber.join(call);
      const result = parseBody(response).result as {
        readonly isError?: boolean;
        readonly structuredContent: { readonly timedOut: boolean };
      };
      assert.isUndefined(result.isError);
      assert.isTrue(result.structuredContent.timedOut);
      // The first check, the woken check and the final check at the deadline, then the result
      // read. Without the engine's events the wait reads 3 times, the old 500 ms poll 5 times.
      assert.strictEqual(reads, 4);
    }),
  ),
);

it.live("installs the delegated-task tools when the completion-return ledger is available", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(
        makeMcpServerLayer(
          ServerSettingsService.layerTest({ agentControl: { enabled: true } }),
        ).pipe(
          Layer.provideMerge(
            Layer.mergeAll(CompletionReturnRepositoryLive, AgentControlProposalRepositoryLive).pipe(
              Layer.provideMerge(SqlitePersistenceMemory),
            ),
          ),
        ),
      );
      const registry = Context.get(context, AgentControlSessionRegistry);
      const endpoint = yield* registry.currentEndpoint;
      const url = (endpoint as Option.Some<{ url: string }>).value.url;
      const listFor = (capabilities: ReadonlyArray<AgentControlCapability>) =>
        Effect.gen(function* () {
          const lease = yield* registry.issueLease({
            threadId: callerThreadId,
            providerInstanceId: codexInstance,
            runtimeSessionId: RuntimeSessionId.make(`runtime-${capabilities.length}`),
            capabilities,
            injectionMode: "codex-http",
          });
          const bearer = Redacted.value(
            (lease as Option.Some<AgentControlIssuedLease>).value.credential,
          );
          const response = yield* rpc(url, bearer, "tools/list");
          return (
            parseBody(response).result as { tools: ReadonlyArray<{ name: string }> }
          ).tools.map((tool) => tool.name);
        });
      const granted = yield* listFor([
        AGENT_CONTROL_CAPABILITIES.read,
        AGENT_CONTROL_CAPABILITIES.interruptThread,
      ]);
      assert.include(granted, AGENT_CONTROL_DELEGATION_MCP_TOOLS.taskStatus);
      assert.include(granted, AGENT_CONTROL_DELEGATION_MCP_TOOLS.taskCancel);
      const readOnly = yield* listFor([AGENT_CONTROL_CAPABILITIES.read]);
      assert.include(readOnly, AGENT_CONTROL_DELEGATION_MCP_TOOLS.taskStatus);
      assert.notInclude(readOnly, AGENT_CONTROL_DELEGATION_MCP_TOOLS.taskCancel);
    }),
  ),
);

const htmlRenderStub = Layer.succeed(HtmlRender, {
  prepare: (input) => Effect.succeed(input.html),
  measure: () => Effect.succeed(undefined),
  preview: die("preview"),
});

const makeDeliveryLayer = (settingsLayer: Layer.Layer<ServerSettingsService>) =>
  makeMcpServerLayer(settingsLayer).pipe(
    Layer.provideMerge(
      Layer.succeed(ServerConfig, {
        attachmentsDir: "/nonexistent/attachments",
      } as unknown as ServerConfigShape),
    ),
    Layer.provideMerge(
      Layer.succeed(WorkspaceAccessPolicy, {
        assertExistingPath: die("assertExistingPath"),
      } as unknown as WorkspaceAccessPolicyShape),
    ),
  );

it.live("installs the HTML render tools on the private listener when the service exists", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const listFor = (
        context: Context.Context<AgentControlSessionRegistry>,
        capabilities: ReadonlyArray<AgentControlCapability>,
        runtime: string,
      ) =>
        Effect.gen(function* () {
          const registry = Context.get(context, AgentControlSessionRegistry);
          const endpoint = yield* registry.currentEndpoint;
          const url = (endpoint as Option.Some<{ url: string }>).value.url;
          const lease = yield* registry.issueLease({
            threadId: callerThreadId,
            providerInstanceId: codexInstance,
            runtimeSessionId: RuntimeSessionId.make(runtime),
            capabilities,
            injectionMode: "codex-http",
          });
          const bearer = Redacted.value(
            (lease as Option.Some<AgentControlIssuedLease>).value.credential,
          );
          const response = yield* rpc(url, bearer, "tools/list");
          const listed = (
            parseBody(response).result as { tools: ReadonlyArray<{ name: string }> }
          ).tools.map((tool) => tool.name);
          const catalog = yield* rpc(url, bearer, "tools/call", {
            name: AGENT_CONTROL_MCP_TOOLS.capabilities,
            arguments: {},
          });
          const advertised = (
            parseBody(catalog).result as { structuredContent?: { tools?: ReadonlyArray<string> } }
          ).structuredContent?.tools;
          return { listed, advertised };
        });
      const settings = ServerSettingsService.layerTest({ agentControl: { enabled: true } });
      const withRender = yield* Layer.build(
        makeDeliveryLayer(settings).pipe(Layer.provideMerge(htmlRenderStub)),
      );
      const granted = yield* listFor(
        withRender,
        [AGENT_CONTROL_CAPABILITIES.read, AGENT_CONTROL_CAPABILITIES.renderHtml],
        "runtime-html-granted",
      );
      for (const name of ["ryco_html_preview", "ryco_html_render"]) {
        assert.include(granted.listed, name);
        assert.include(granted.advertised ?? [], name);
      }
      const ungranted = yield* listFor(
        withRender,
        [AGENT_CONTROL_CAPABILITIES.read, AGENT_CONTROL_CAPABILITIES.attachFile],
        "runtime-html-ungranted",
      );
      assert.include(ungranted.listed, "ryco_attach_file");
      assert.notInclude(ungranted.listed, "ryco_html_render");
      // `ryco_request_secret` loads lazily and is offered only with its own grant.
      assert.notInclude(ungranted.listed, AGENT_CONTROL_SECRET_REQUEST_MCP_TOOL);
      const asker = yield* listFor(
        withRender,
        [AGENT_CONTROL_CAPABILITIES.read, AGENT_CONTROL_CAPABILITIES.requestSecrets],
        "runtime-secret-granted",
      );
      assert.include(asker.listed, AGENT_CONTROL_SECRET_REQUEST_MCP_TOOL);
      assert.include(asker.advertised ?? [], AGENT_CONTROL_SECRET_REQUEST_MCP_TOOL);

      const withoutRender = yield* Layer.build(makeDeliveryLayer(settings));
      const missing = yield* listFor(
        withoutRender,
        [AGENT_CONTROL_CAPABILITIES.read, AGENT_CONTROL_CAPABILITIES.renderHtml],
        "runtime-html-missing",
      );
      assert.include(missing.listed, AGENT_CONTROL_MCP_TOOLS.context);
      assert.notInclude(missing.listed, "ryco_html_render");
      // The node's Tasks: the tools exist only where the service does, offered by grant.
      assert.notInclude(missing.listed, AGENT_CONTROL_LOCAL_TASK_MCP_TOOLS.list);
      const withTasks = yield* Layer.build(
        makeDeliveryLayer(settings).pipe(
          Layer.provideMerge(
            Layer.succeed(LocalTaskService, {
              list: die("list"),
            } as unknown as LocalTaskServiceShape),
          ),
        ),
      );
      const reader = yield* listFor(
        withTasks,
        [AGENT_CONTROL_CAPABILITIES.read, AGENT_CONTROL_CAPABILITIES.readLocalTasks],
        "runtime-tasks-read",
      );
      assert.include(reader.listed, AGENT_CONTROL_LOCAL_TASK_MCP_TOOLS.list);
      assert.include(reader.advertised ?? [], AGENT_CONTROL_LOCAL_TASK_MCP_TOOLS.read);
      assert.notInclude(reader.listed, AGENT_CONTROL_LOCAL_TASK_MCP_TOOLS.update);
      const manager = yield* listFor(
        withTasks,
        [
          AGENT_CONTROL_CAPABILITIES.read,
          AGENT_CONTROL_CAPABILITIES.readLocalTasks,
          AGENT_CONTROL_CAPABILITIES.manageLocalTasks,
          AGENT_CONTROL_CAPABILITIES.createThreads,
        ],
        "runtime-tasks-manage",
      );
      for (const name of Object.values(AGENT_CONTROL_LOCAL_TASK_MCP_TOOLS)) {
        assert.include(manager.listed, name);
        assert.include(manager.advertised ?? [], name);
      }
    }),
  ),
);

it.live("installs ryco_device where devices exist, for sessions that may drive them", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const listFor = (
        context: Context.Context<AgentControlSessionRegistry>,
        capabilities: ReadonlyArray<AgentControlCapability>,
        runtime: string,
      ) =>
        Effect.gen(function* () {
          const registry = Context.get(context, AgentControlSessionRegistry);
          const endpoint = yield* registry.currentEndpoint;
          const url = (endpoint as Option.Some<{ url: string }>).value.url;
          const lease = yield* registry.issueLease({
            threadId: callerThreadId,
            providerInstanceId: codexInstance,
            runtimeSessionId: RuntimeSessionId.make(runtime),
            capabilities,
            injectionMode: "codex-http",
          });
          const bearer = Redacted.value(
            (lease as Option.Some<AgentControlIssuedLease>).value.credential,
          );
          const listed = (
            parseBody(yield* rpc(url, bearer, "tools/list")).result as {
              tools: ReadonlyArray<{ name: string }>;
            }
          ).tools.map((tool) => tool.name);
          const catalog = yield* rpc(url, bearer, "tools/call", {
            name: AGENT_CONTROL_MCP_TOOLS.capabilities,
            arguments: {},
          });
          const advertised = (
            parseBody(catalog).result as { structuredContent?: { tools?: ReadonlyArray<string> } }
          ).structuredContent?.tools;
          return { listed, advertised };
        });
      const settings = ServerSettingsService.layerTest({ agentControl: { enabled: true } });
      const manager = new DeviceManager({ backend: new FakeDeviceBackend() });
      yield* Effect.addFinalizer(() => Effect.promise(() => manager.dispose()));
      const deviceGrants = [
        AGENT_CONTROL_CAPABILITIES.read,
        AGENT_CONTROL_CAPABILITIES.readDevices,
        AGENT_CONTROL_CAPABILITIES.readDeviceContent,
        AGENT_CONTROL_CAPABILITIES.controlDevices,
      ];

      const withDevices = yield* Layer.build(
        makeMcpServerLayer(settings).pipe(
          Layer.provideMerge(Layer.succeed(DeviceService, { supported: true, manager })),
        ),
      );
      // The listener runs, and the module still has not loaded (no other test in this
      // file provides a device service, so nothing before this point can have loaded it).
      assert.strictEqual(deviceRoutineModule.loads, 0);
      const reader = yield* listFor(
        withDevices,
        [AGENT_CONTROL_CAPABILITIES.read, AGENT_CONTROL_CAPABILITIES.readDeviceContent],
        "runtime-device-reader",
      );
      assert.notInclude(reader.listed, "ryco_device");
      // A session that cannot drive devices never loads it either.
      assert.strictEqual(deviceRoutineModule.loads, 0);
      const driver = yield* listFor(withDevices, deviceGrants, "runtime-device-driver");
      assert.include(driver.listed, "ryco_device");
      assert.include(driver.advertised ?? [], "ryco_device");
      assert.strictEqual(deviceRoutineModule.loads, 1);
      // The device tools wrap the queue tools: both are there, with devices or without.
      for (const listing of [reader, driver]) {
        assert.include(listing.listed, AGENT_CONTROL_QUEUE_MCP_TOOLS.queueList);
      }

      const unsupported = yield* Layer.build(
        makeMcpServerLayer(settings).pipe(
          Layer.provideMerge(Layer.succeed(DeviceService, { supported: false, manager })),
        ),
      );
      const nowhere = yield* listFor(unsupported, deviceGrants, "runtime-device-unsupported");
      assert.notInclude(nowhere.listed, "ryco_device");
      assert.notInclude(nowhere.advertised ?? [], "ryco_device");
      assert.include(nowhere.listed, AGENT_CONTROL_QUEUE_MCP_TOOLS.queueList);
    }),
  ),
);

const makeFlippableSettings = Effect.gen(function* () {
  const pubsub = yield* PubSub.unbounded<ServerSettings>();
  const ref = yield* Ref.make(decodeSettings({ agentControl: { enabled: true } }));
  const shape: ServerSettingsShape = {
    withSettingsSnapshot: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
    start: Effect.void,
    ready: Effect.void,
    getSettings: Ref.get(ref),
    updateSettings: die("updateSettings"),
    get streamChanges() {
      return Stream.fromPubSub(pubsub);
    },
  };
  return {
    layer: Layer.succeed(ServerSettingsService, shape),
    setEnabled: (enabled: boolean) =>
      Effect.gen(function* () {
        const next = decodeSettings({ agentControl: { enabled } });
        yield* Ref.set(ref, next);
        yield* PubSub.publish(pubsub, next);
      }),
  };
});

const awaitEndpointState = (
  registry: AgentControlSessionRegistryShape,
  expected: "present" | "absent",
) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const endpoint = yield* registry.currentEndpoint;
      if ((expected === "present") === Option.isSome(endpoint)) return endpoint;
      yield* Effect.sleep("20 millis");
    }
    return yield* Effect.die(`endpoint never became ${expected}`);
  });

it.live("disabling the setting at runtime stops the listener and revokes leases", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const settings = yield* makeFlippableSettings;
      const context = yield* Layer.build(makeMcpServerLayer(settings.layer));
      const registry = Context.get(context, AgentControlSessionRegistry);

      const endpoint = yield* awaitEndpointState(registry, "present");
      const url = (endpoint as Option.Some<{ url: string }>).value.url;
      const lease = yield* registry.issueLease({
        threadId: callerThreadId,
        providerInstanceId: codexInstance,
        runtimeSessionId: runtime1,
        capabilities: [AGENT_CONTROL_CAPABILITIES.read],
        injectionMode: "codex-http",
      });
      assert.isTrue(Option.isSome(lease));
      const bearer = Redacted.value(
        (lease as Option.Some<AgentControlIssuedLease>).value.credential,
      );

      // The watcher fiber subscribes asynchronously after layer build; a
      // single publish could land before its subscription exists. Re-emit
      // the falling edge until the listener converges.
      yield* Effect.gen(function* () {
        for (let attempt = 0; attempt < 100; attempt += 1) {
          yield* settings.setEnabled(false);
          const endpoint = yield* registry.currentEndpoint;
          if (Option.isNone(endpoint)) return;
          yield* Effect.sleep("20 millis");
        }
        return yield* Effect.die("endpoint never became absent");
      });
      assert.strictEqual(yield* registry.activeSessionCount, 0);
      const rejected = yield* Effect.flip(registry.authenticate(`Bearer ${bearer}`));
      assert.strictEqual(rejected.reason, "unknown");

      // The socket is closed; a request now fails at the network layer.
      const attempt = yield* Effect.promise(() =>
        fetch(url, { method: "POST" }).then(
          () => "reachable" as const,
          () => "unreachable" as const,
        ),
      );
      assert.strictEqual(attempt, "unreachable");
    }),
  ),
);

it.live("server shutdown closes the listener and invalidates credentials", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make("sequential");
    const context = yield* Layer.build(
      makeMcpServerLayer(ServerSettingsService.layerTest({ agentControl: { enabled: true } })),
    ).pipe(Scope.provide(scope));
    const registry = Context.get(context, AgentControlSessionRegistry);
    const endpoint = yield* registry.currentEndpoint;
    assert.isTrue(Option.isSome(endpoint));
    const url = (endpoint as Option.Some<{ url: string }>).value.url;
    const lease = yield* registry.issueLease({
      threadId: callerThreadId,
      providerInstanceId: codexInstance,
      runtimeSessionId: runtime1,
      capabilities: [AGENT_CONTROL_CAPABILITIES.read],
      injectionMode: "codex-http",
    });
    assert.isTrue(Option.isSome(lease));
    const bearer = Redacted.value((lease as Option.Some<AgentControlIssuedLease>).value.credential);

    yield* Scope.close(scope, Exit.void);

    const rejected = yield* Effect.flip(registry.authenticate(`Bearer ${bearer}`));
    assert.strictEqual(rejected.reason, "unknown");
    const attempt = yield* Effect.promise(() =>
      fetch(url, { method: "POST" }).then(
        () => "reachable" as const,
        () => "unreachable" as const,
      ),
    );
    assert.strictEqual(attempt, "unreachable");
  }),
);
