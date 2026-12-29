import { join } from "node:path";
import {
  AGENT_CONTROL_CAPABILITIES,
  ComputerConsentReply,
  ThreadId,
  type ComputerUseBridgeConfig,
} from "@ryco/contracts";
import { Effect, Option, Schema } from "effect";
import { ComputerManager } from "../../computer/ComputerManager.ts";
import { CuaComputerBackend } from "../../computer/CuaComputerBackend.ts";
import {
  usesOriginalCua,
  computerTurnPlan,
  computerTurnPlanForAuthority,
  onComputerTurnRetired,
  type ComputerTurnPlan,
} from "../../computer/computerTurnLifecycle.ts";
import { makeAgentGatewayComputerTools } from "../../computer/tools/computerTools.ts";
import { makeAgentGatewayComputerBrowserTools } from "../../computer/tools/computerBrowserTools.ts";
import { GatewayToolError, type ToolContext } from "../../computer/tools/toolRuntime.ts";
import {
  ComputerApprovalExpiredError,
  ComputerApprovalPendingError,
  ComputerApprovalQueueFullError,
  ComputerApprovalUnavailableError,
  computerApprovalGate,
  type ComputerAlwaysAllowedApps,
  type ComputerAppAnswer,
} from "../../computer/ComputerApprovalGate.ts";
import {
  COMPUTER_FOREGROUND_NOT_AUTHORIZED,
  computerForegroundEscapeStopBlock,
  type ComputerEscapeStopState,
  type ComputerForegroundAuthorization,
} from "../../computer/computerVisibleUse.ts";
import {
  computerApprovalAppsFor,
  computerApprovalTargetsEmpty,
  type ComputerApprovalTargets,
} from "../../computer/computerApprovalTargets.ts";
import {
  addComputerAppApproval,
  computerAppApprovalsPath,
  readComputerAppApprovals,
} from "@ryco/shared/computerAppApprovals";

/**
 * One app-dialog bridge request. The desktop answers within its own 30 s wait (then reports
 * `pending`), so this only bounds a wedged desktop.
 */
const COMPUTER_APP_CONSENT_REQUEST_TIMEOUT_MS = 60_000;
import type {
  AgentControlMcpToolDescriptor,
  AgentControlMcpTools,
  AgentControlMcpToolResult,
} from "./tools.ts";
import type { AgentControlSessionPolicyShape } from "../Services/AgentControlPolicy.ts";
import type { AgentControlSessionRegistryShape } from "../Services/AgentControlSessionRegistry.ts";
import type { ProjectionSnapshotQueryShape } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";

export function withComputerBetaTools(
  base: AgentControlMcpTools,
  deps: {
    config: ComputerUseBridgeConfig;
    stateDir: string;
    registry: AgentControlSessionRegistryShape;
    policy: AgentControlSessionPolicyShape;
    projections: ProjectionSnapshotQueryShape;
  },
): { tools: AgentControlMcpTools; dispose(): Promise<void> } {
  if (!deps.config.native) return { tools: base, dispose: async () => {} };
  const endpoint = new URL(deps.config.url);
  if (
    endpoint.protocol !== "http:" ||
    endpoint.hostname !== "127.0.0.1" ||
    endpoint.pathname !== "/control" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  )
    throw new Error("Invalid private Computer bridge.");
  endpoint.pathname = "/beta";
  const post = async (input: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${deps.config.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
      signal: signal ?? AbortSignal.timeout(120_000),
      redirect: "error",
    });
    if (!response.ok)
      throw new Error(
        "Computer task expired, permission was revoked, or desktop is unavailable. Send a new request after checking setup.",
      );
    return (await response.json()) as Record<string, unknown>;
  };
  // Keep the original MCP registry isolated from Ryco's guarded tools.
  const nativeNames = new Set<string>();
  const catalog = async (threadId: string, plan: ComputerTurnPlan) => {
    const { tools } = await post(
      { operation: "originalCatalog", threadId, generation: plan.intent.generation },
      AbortSignal.timeout(30000),
    );
    if (!Array.isArray(tools) || computerTurnPlan(threadId) !== plan) return [];
    const result: AgentControlMcpToolDescriptor[] = [];
    for (const entry of tools) {
      const tool = entry as AgentControlMcpToolDescriptor;
      if (
        !tool ||
        typeof tool.name !== "string" ||
        !/^[a-z][a-z0-9_]{0,80}$/.test(tool.name) ||
        typeof tool.description !== "string" ||
        !tool.inputSchema ||
        base.hasTool(tool.name) ||
        byName.has(tool.name)
      )
        continue;
      nativeNames.add(tool.name);
      result.push(tool);
    }
    return result;
  };
  const backend = new CuaComputerBackend(deps.config.native);
  const manager = new ComputerManager({
    backend,
    auditLogPath: join(deps.stateDir, "computer-audit.jsonl"),
  });
  const active = new Map<string, { turnId: string; plan: ComputerTurnPlan }>();
  const end = (threadId: string, turnId: string) => {
    if (active.get(threadId)?.turnId !== turnId) return;
    active.delete(threadId);
    // The turn's "Don't allow" answers and open app dialogs end with it.
    computerApprovalGate.cancelThread(threadId, turnId);
    void manager.releaseDesktopControl(threadId, turnId).catch(() => undefined);
    void post({ operation: "end", threadId, turnId }).catch(() => undefined);
  };
  let previewPending = false;
  let disposed = false;
  let sequence = 0;
  const previewTimer = setInterval(() => {
    if (disposed || previewPending || active.size === 0) return;
    previewPending = true;
    void (async () => {
      const state = await post({ operation: "state" });
      const visible = new Set(
        Array.isArray(state.visibleThreads)
          ? state.visibleThreads.filter(
              (id): id is string =>
                typeof id === "string" && active.has(id) && !usesOriginalCua(active.get(id)?.plan),
            )
          : [],
      );
      if (visible.size === 0 || disposed) return;
      const startedAt = Date.now();
      const preview = await backend.readPreview(visible);
      if (!preview || disposed || active.get(preview.task.threadId)?.turnId !== preview.task.turnId)
        return;
      await post({
        operation: "frame",
        threadId: preview.task.threadId,
        turnId: preview.task.turnId,
        targetId: preview.targetId,
        startedAt,
        sequence: ++sequence,
        mimeType: preview.bytes[0] === 0xff ? "image/jpeg" : "image/png",
        data: Buffer.from(preview.bytes).toString("base64"),
      });
    })()
      .catch(() => undefined)
      .finally(() => {
        previewPending = false;
      });
  }, 1000);
  previewTimer.unref();
  const removeRetirement = onComputerTurnRetired(end);
  const eventQueue: Array<{
    threadId: string;
    turnId: string;
    event: import("@ryco/contracts").ComputerEvent;
  }> = [];
  let publishingEvents = false;
  const publishEvents = async () => {
    if (publishingEvents || disposed) return;
    publishingEvents = true;
    try {
      while (eventQueue.length) {
        if (disposed) break;
        const item = eventQueue.shift()!;
        if (active.get(item.threadId)?.turnId !== item.turnId) continue;
        await post({ operation: "event", ...item }).catch(() => undefined);
      }
    } finally {
      publishingEvents = false;
    }
  };
  const removeEvents = manager.onEvent((event) => {
    const threadId =
      event.type === "computer.thread-state"
        ? event.state.threadId
        : "threadId" in event
          ? event.threadId
          : undefined;
    if (!threadId) return;
    const task = active.get(threadId);
    if (!task) return;
    if (eventQueue.length >= 128) eventQueue.shift();
    eventQueue.push({ threadId, turnId: task.turnId, event });
    void publishEvents();
  });
  const approvalsPath = computerAppApprovalsPath(deps.stateDir);
  const alwaysAllowed: ComputerAlwaysAllowedApps = {
    has: async (key) =>
      (await readComputerAppApprovals(approvalsPath)).some((app) => app.key === key),
    add: async (app) => {
      await addComputerAppApproval(approvalsPath, app.name);
    },
  };
  const authorizeAction = async (
    name: string,
    _args: Record<string, unknown>,
    context: ToolContext,
    signal: AbortSignal,
    targets?: ComputerApprovalTargets,
  ) => {
    const task = active.get(context.callerThreadId);
    if (!task || task.turnId !== context.callerTurnId) return false;
    const threadId = context.callerThreadId;
    const turnId = task.turnId;
    // Clipboard access keeps its own dialog for every call.
    if (name.includes("clipboard")) {
      const response = await post(
        { operation: "consent", threadId, turnId, clipboard: true },
        signal,
      );
      await Effect.runPromise(context.assertCallerTurnActive());
      return readComputerConsentReply(response);
    }
    if (task.plan.runtimeMode === "full-access") return true;
    // Per-app approval, decided here; the desktop only shows the dialog.
    const named = targets ?? { windowIds: [], pids: [], apps: [] };
    // Launching the driver's isolated browser touches no app yet; its first action asks.
    if (name === "computer_browser_prepare" && computerApprovalTargetsEmpty(named)) return true;
    const apps = computerApprovalAppsFor(await manager.approvalAppNames(named));
    for (const app of apps) {
      const allowed = await computerApprovalGate.requestApp({
        threadId,
        turnId,
        app,
        signal,
        alwaysAllowed,
        present: async () =>
          readComputerAppConsentReply(
            await post(
              {
                operation: "consent",
                threadId,
                turnId,
                app: { key: app.key, name: app.name, canAlwaysAllow: app.canAlwaysAllow },
              },
              AbortSignal.timeout(COMPUTER_APP_CONSENT_REQUEST_TIMEOUT_MS),
            ),
          ),
      });
      if (!allowed) return false;
    }
    await Effect.runPromise(context.assertCallerTurnActive());
    return true;
  };
  // Visible use needs the user's request and, on top, the Escape stop (Input Monitoring).
  // The desktop reports the grant and its listener; the rule is decided here.
  const resolveForegroundAuthorization = async (
    context: ToolContext,
  ): Promise<ComputerForegroundAuthorization> => {
    if (active.get(context.callerThreadId)?.plan.foregroundAuthorized !== true)
      return COMPUTER_FOREGROUND_NOT_AUTHORIZED;
    const state = await post({ operation: "state" }).catch(() => undefined);
    if (state?.backgroundOnly === true) return COMPUTER_FOREGROUND_NOT_AUTHORIZED;
    const blocked = computerForegroundEscapeStopBlock(readEscapeStopState(state?.escapeStop));
    return { userRequestedVisibleUse: true, ...(blocked ? { blocked } : {}) };
  };
  // The caller thread's worktree, else its project root: the one boundary for
  // browser file transfer and native image/file paste.
  const resolveWorkspaceRoot = (context: ToolContext): Effect.Effect<string | null> =>
    deps.projections.getThreadCheckpointContext(ThreadId.make(context.callerThreadId)).pipe(
      Effect.map(
        Option.match({
          onNone: () => null,
          onSome: (value) => value.worktreePath ?? value.workspaceRoot,
        }),
      ),
      Effect.catch(() => Effect.succeed(null)),
    );
  const browserTools = makeAgentGatewayComputerBrowserTools({
    manager,
    authorizeAction,
    resolveForegroundAuthorization,
    resolveWorkspaceRoot,
  });
  const entries = [
    ...makeAgentGatewayComputerTools({
      manager,
      authorizeAction,
      resolveForegroundAuthorization,
      relatedTools: browserTools,
      advertiseAll: true,
      resolveWorkspaceRoot,
    }),
    ...browserTools,
  ];
  const byName = new Map(entries.map((entry) => [entry.definition.name, entry]));
  const descriptors = entries
    .filter((entry) => !entry.discoveryOnly)
    .map((entry) => entry.definition);
  const failure = (message: string): AgentControlMcpToolResult => ({
    isError: true,
    content: [{ type: "text", text: message }],
  });
  return {
    tools: {
      ...base,
      descriptors: [...base.descriptors, ...descriptors],
      descriptorsFor: (session) =>
        base.descriptorsFor(session).pipe(
          Effect.flatMap((existing) => {
            const plan = computerTurnPlan(session.threadId);
            if (
              !plan ||
              !session.grantedCapabilities.includes(AGENT_CONTROL_CAPABILITIES.controlComputer)
            )
              return Effect.succeed(existing);
            if (!usesOriginalCua(plan)) return Effect.succeed([...existing, ...descriptors]);
            return Effect.promise(async () => [
              ...existing,
              ...(await catalog(session.threadId, plan).catch(() => [])),
            ]);
          }),
        ),
      hasTool: (name) => nativeNames.has(name) || byName.has(name) || base.hasTool(name),
      isWriteTool: (name) => nativeNames.has(name) || byName.has(name) || base.isWriteTool(name),
      callTool: (session, name, args) => {
        const entry = byName.get(name);
        const direct = nativeNames.has(name);
        if (!entry && !direct) return base.callTool(session, name, args);
        return Effect.gen(function* () {
          const authority = yield* deps.registry.getTurnAuthority(session.sessionId);
          const plan = Option.isSome(authority)
            ? computerTurnPlanForAuthority(session.threadId, authority.value.turnId)
            : undefined;
          if (Option.isNone(authority) || authority.value.threadId !== session.threadId || !plan)
            return failure(
              "Computer Use is not enabled for this exact turn. Start a task with /computer-use.",
            );
          if (direct !== usesOriginalCua(plan))
            return failure(
              "This tool belongs to a different Computer Use mode. Refresh the tool list.",
            );
          const turnId = authority.value.turnId;
          yield* deps.policy.authorize({
            principal: {
              kind: "provider-session",
              threadId: session.threadId,
              runtimeSessionId: session.runtimeSessionId,
              providerInstanceId: session.providerInstanceId,
              turnId,
            },
            requiredCapability: AGENT_CONTROL_CAPABILITIES.controlComputer,
            grantedCapabilities: session.grantedCapabilities,
            operation: `mcp:${name}`,
          });
          const assertCallerTurnActive = () =>
            deps.registry
              .getTurnAuthority(session.sessionId)
              .pipe(
                Effect.flatMap((current) =>
                  Option.isSome(current) &&
                  current.value.turnId === turnId &&
                  computerTurnPlan(session.threadId) === plan
                    ? Effect.void
                    : Effect.fail(
                        new GatewayToolError("turn_retired", "This Computer turn has ended."),
                      ),
                ),
              );
          // A newer turn of the thread replaces the one before it: that turn ends here, so the
          // desktop does not keep its task (and menu-bar entry) until the task limit.
          const previous = active.get(session.threadId);
          if (previous && previous.turnId !== turnId) end(session.threadId, previous.turnId);
          active.set(session.threadId, { turnId, plan });
          yield* Effect.tryPromise((signal) =>
            post(
              {
                operation: "begin",
                threadId: session.threadId,
                turnId,
                intent: plan.intent,
                // Only the accepted turn determines access, never the tool arguments or intent.
                ...(direct
                  ? {
                      original: true,
                      runtimeMode: plan.runtimeMode,
                      temporary: plan.temporary === true,
                      ...(plan.temporary ? {} : { label: plan.label }),
                    }
                  : {}),
              },
              signal,
            ),
          ).pipe(Effect.onError(() => Effect.sync(() => end(session.threadId, turnId))));
          yield* assertCallerTurnActive().pipe(
            Effect.onError(() => Effect.sync(() => end(session.threadId, turnId))),
          );
          if (!entry) {
            const response = yield* Effect.tryPromise((signal) =>
              post(
                {
                  operation: "originalCall",
                  threadId: session.threadId,
                  turnId,
                  name,
                  args: args ?? {},
                },
                signal,
              ),
            ).pipe(Effect.onError(() => Effect.sync(() => end(session.threadId, turnId))));
            yield* assertCallerTurnActive();
            if (!Array.isArray(response.content))
              return failure("Invalid driver reply. Check the last action before retrying.");
            return response as unknown as AgentControlMcpToolResult;
          }
          if (
            !(yield* Effect.tryPromise(() =>
              manager.admitControl(
                session.threadId,
                plan.intent.mode,
                0,
                plan.intent.mode === "request",
              ),
            ))
          )
            return failure("Computer control admission was revoked.");
          const context: ToolContext = {
            principal: {
              kind: "provider-session",
              sessionKey: session.sessionId,
              threadId: session.threadId,
              provider: "ryco",
              turnId,
            },
            callerThreadId: session.threadId,
            callerThreadLabel: plan.label,
            callerSessionKey: session.sessionId,
            callerProvider: "ryco",
            callerCapabilities: new Set(["computer:control"]),
            callerTurnId: turnId,
            assertCallerTurnActive,
            jsonRpcRequestId: 0,
          };
          return (yield* entry.handler(
            args && typeof args === "object" && !Array.isArray(args)
              ? (args as Record<string, unknown>)
              : {},
            context,
          )) as AgentControlMcpToolResult;
        }).pipe(
          Effect.catch(() =>
            Effect.succeed(
              failure(
                "Computer Use is unavailable or this task was stopped. Check desktop setup and send a new task.",
              ),
            ),
          ),
        );
      },
    },
    async dispose() {
      disposed = true;
      clearInterval(previewTimer);
      removeRetirement();
      removeEvents();
      for (const [threadId, task] of active) end(threadId, task.turnId);
      await manager.dispose();
    },
  };
}

/** The desktop's report of its Escape stop; anything malformed reads as unknown. */
export function readEscapeStopState(value: unknown): ComputerEscapeStopState | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { granted, listener } = value as Record<string, unknown>;
  if (typeof granted !== "boolean" || !listener || typeof listener !== "object") return undefined;
  const { ready, error } = listener as Record<string, unknown>;
  if (typeof ready !== "boolean") return undefined;
  return { granted, listener: { ready, ...(typeof error === "string" ? { error } : {}) } };
}

/**
 * The server's reading of the desktop's reply to an app dialog: the user's answer, or a
 * refusal that is not an answer (still open, expired, not shown), thrown as for any consent.
 */
export function readComputerAppConsentReply(response: unknown): ComputerAppAnswer {
  const decoded = Schema.decodeUnknownOption(ComputerConsentReply)(response);
  if (Option.isSome(decoded) && decoded.value.outcome === "accept" && decoded.value.approved) {
    const scope = decoded.value.scope;
    if (scope === "always" || scope === "chat") return scope;
    throw new ComputerApprovalUnavailableError();
  }
  return readComputerConsentReply(response) ? "chat" : "deny";
}

/**
 * The server's reading of the desktop's consent reply. Only a reply that decodes
 * and says `accept` with `approved: true` approves. Decline and Stop are the
 * user's answer for the turn (`approval_denied`); every other outcome refuses
 * just this call with a typed, retryable-or-not error. The desktop and this
 * backend always ship together, so there is no older reply shape to accept.
 */
export function readComputerConsentReply(response: unknown): boolean {
  const decoded = Schema.decodeUnknownOption(ComputerConsentReply)(response);
  if (Option.isNone(decoded) || decoded.value.approved !== (decoded.value.outcome === "accept"))
    throw new ComputerApprovalUnavailableError();
  const reply = decoded.value;
  switch (reply.outcome) {
    case "accept":
      return true;
    case "pending":
      throw new ComputerApprovalPendingError();
    case "expired":
      throw new ComputerApprovalExpiredError(reply.retryable);
    case "unavailable":
      throw new ComputerApprovalUnavailableError(reply.retryable);
    case "busy":
      throw new ComputerApprovalQueueFullError(reply.retryable);
    case "decline":
    case "stopped":
      return false;
  }
}
