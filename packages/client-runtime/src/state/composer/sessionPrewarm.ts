import { normalizeAgentToolOverrides } from "@ryco/shared/agentToolOverrides";
import type {
  AgentTokenMode,
  AgentToolOverrides,
  EnvironmentApi,
  ModelSelection,
  OrchestrationSessionStatus,
  ProjectId,
  ProviderSessionPrewarmInput,
  ProviderSessionPrewarmResult,
  RuntimeMode,
  ServerConfig,
  ThreadId,
} from "@ryco/contracts";

/**
 * A repeat of the same request within this window is not sent again. A repeat after it renews
 * the node's idle deadline for the prewarmed session (two minutes), so a draft typed for longer
 * keeps its session.
 */
export const SESSION_PREWARM_REPEAT_MS = 30_000;
/** Any request for one thread at most this often (a changed model may ask again sooner). */
export const SESSION_PREWARM_MIN_INTERVAL_MS = 3_000;
/**
 * How long the composer waits after the first keystroke before it asks: a stray key that is
 * deleted again, or a paste sent at once, boots nothing.
 */
export const SESSION_PREWARM_TYPING_DELAY_MS = 150;
/** How long the composer lets a model or mode pick settle before it prewarms the new choice. */
export const SESSION_PREWARM_SETTINGS_DELAY_MS = 300;

interface LastRequest {
  readonly key: string;
  readonly atMs: number;
}

const lastRequests = new WeakMap<EnvironmentApi, Map<string, LastRequest>>();

function requestKey(input: ProviderSessionPrewarmInput): string {
  return JSON.stringify([
    input.projectId ?? null,
    input.modelSelection ?? null,
    input.runtimeMode ?? null,
    input.tokenMode ?? null,
    input.toolOverrides ?? null,
  ]);
}

/**
 * Asks the node to start the provider session the composer's next send would start (on
 * composer focus or the first keystroke), so the send does not wait for the provider to boot.
 * Fire and forget: throttled per environment and thread, never throws, and a no-op unless
 * `supported` (the node advertises `providerSessionPrewarm`) and the transport has the method.
 * Returns whether a request was sent.
 */
export function requestProviderSessionPrewarm(input: {
  readonly api: EnvironmentApi | undefined;
  readonly supported: boolean;
  readonly request: ProviderSessionPrewarmInput;
  readonly nowMs?: number;
  readonly onResult?: (result: ProviderSessionPrewarmResult) => void;
}): boolean {
  const call = input.api?.server?.prewarmProviderSession;
  if (!input.supported || !input.api || !call) return false;
  const nowMs = input.nowMs ?? Date.now();
  let byThread = lastRequests.get(input.api);
  if (!byThread) {
    byThread = new Map();
    lastRequests.set(input.api, byThread);
  }
  const key = requestKey(input.request);
  const last = byThread.get(input.request.threadId);
  if (
    last !== undefined &&
    (nowMs - last.atMs < SESSION_PREWARM_MIN_INTERVAL_MS ||
      (last.key === key && nowMs - last.atMs < SESSION_PREWARM_REPEAT_MS))
  ) {
    return false;
  }
  send(byThread, call, input.request, key, nowMs, input.onResult);
  return true;
}

function send(
  byThread: Map<string, LastRequest>,
  call: NonNullable<NonNullable<EnvironmentApi["server"]>["prewarmProviderSession"]>,
  request: ProviderSessionPrewarmInput,
  key: string,
  nowMs: number,
  onResult?: (result: ProviderSessionPrewarmResult) => void,
) {
  byThread.set(request.threadId, { key, atMs: nowMs });
  void call(request).then(
    (result) => onResult?.(result),
    () => {
      // Best effort: the send starts the session itself.
    },
  );
}

/**
 * The composer's model, options, runtime or token mode changed after it prewarmed the thread:
 * asks at once for the session the send would now start, which the node starts in place of the
 * stale one (a send never adopts a session started with other settings). Sends nothing when no
 * prewarm was asked for the thread or the settings are the same. Returns whether it sent.
 */
export function updateProviderSessionPrewarm(input: {
  readonly api: EnvironmentApi | undefined;
  readonly supported: boolean;
  readonly request: ProviderSessionPrewarmInput;
  readonly nowMs?: number;
}): boolean {
  const call = input.api?.server?.prewarmProviderSession;
  if (!input.supported || !input.api || !call) return false;
  const byThread = lastRequests.get(input.api);
  const last = byThread?.get(input.request.threadId);
  const key = requestKey(input.request);
  if (byThread === undefined || last === undefined || last.key === key) return false;
  send(byThread, call, input.request, key, input.nowMs ?? Date.now());
  return true;
}

/**
 * The composer gave up the session it prewarmed for the thread (its draft was cleared, or the
 * user left the thread): the node stops it after a short grace, in which a send on its way
 * still adopts it. Forgets the thread's last request either way, so coming back asks again at
 * once. Sends nothing when no prewarm was asked for the thread, or the node does not advertise
 * `providerSessionPrewarmRelease` (its idle deadline stops the session instead). Returns whether
 * it sent.
 */
export function releaseProviderSessionPrewarm(input: {
  readonly api: EnvironmentApi | undefined;
  readonly supported: boolean;
  readonly threadId: ThreadId;
}): boolean {
  if (!input.api) return false;
  const byThread = lastRequests.get(input.api);
  if (byThread === undefined || !byThread.delete(input.threadId)) return false;
  const call = input.api.server?.releasePrewarmedProviderSession;
  if (!input.supported || !call) return false;
  void call({ threadId: input.threadId }).catch(() => {
    // Best effort: the node's idle deadline stops it.
  });
  return true;
}

/** Whether the node advertises `provider.prewarmSession`. */
export function selectProviderSessionPrewarmSupported(config: ServerConfig | null): boolean {
  return config?.environment.capabilities.providerSessionPrewarm === true;
}

/** Whether the node advertises `provider.releasePrewarmedSession`. */
export function selectProviderSessionPrewarmReleaseSupported(config: ServerConfig | null): boolean {
  return config?.environment.capabilities.providerSessionPrewarmRelease === true;
}

export interface ProviderSessionPrewarmContext {
  /** The composer's thread: a server thread, or a draft that has none yet. */
  readonly thread:
    | {
        readonly id: ThreadId;
        readonly projectId: ProjectId;
        readonly session: { readonly orchestrationStatus: OrchestrationSessionStatus } | null;
      }
    | null
    | undefined;
  readonly isServerThread: boolean;
  /** A chat whose folder its first send creates: there is no directory to start in yet. */
  readonly isPendingChat?: boolean;
  /** Whether this client may send to the thread now (connection, role, readiness). */
  readonly dispatchAllowed: boolean;
  /** A hosted draft whose target node is still being chosen. */
  readonly hostedTargetPending?: boolean;
  /**
   * The send's worktree plan. A send that first creates a worktree, or materializes a
   * legacy branch worktree, starts in a directory that does not exist yet.
   */
  readonly worktreePlan?: {
    readonly shouldCreateWorktree: boolean;
    readonly shouldMaterializeLegacyBranchWorktree: boolean;
  };
  /** What the composer would send with; the thread's settings when absent. */
  readonly modelSelection?: ModelSelection | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly tokenMode: AgentTokenMode;
  /** A draft's tool switches, which its first send creates the thread with. */
  readonly toolOverrides?: AgentToolOverrides | undefined;
}

/**
 * The prewarm request for the session the composer's next send would start, or null
 * when there is nothing to start: no thread, sending is not allowed now, the thread's
 * session is already live (anything but stopped), or the send first creates the
 * directory it runs in (a pending chat folder or a new worktree). Pure; pass the result
 * to {@link requestProviderSessionPrewarm}, which throttles and sends it.
 */
export function resolveProviderSessionPrewarmRequest(
  context: ProviderSessionPrewarmContext,
): ProviderSessionPrewarmInput | null {
  const thread = context.thread;
  if (
    !thread ||
    context.isPendingChat === true ||
    !context.dispatchAllowed ||
    context.hostedTargetPending === true ||
    (thread.session !== null && thread.session.orchestrationStatus !== "stopped")
  ) {
    return null;
  }
  if (
    context.worktreePlan?.shouldCreateWorktree === true ||
    context.worktreePlan?.shouldMaterializeLegacyBranchWorktree === true
  ) {
    return null;
  }
  return {
    threadId: thread.id,
    ...(context.isServerThread ? {} : { projectId: thread.projectId }),
    ...(context.modelSelection ? { modelSelection: context.modelSelection } : {}),
    runtimeMode: context.runtimeMode,
    tokenMode: context.tokenMode,
    ...draftToolOverridesField(context),
  };
}

/** Only a draft's switches: the node reads an existing thread's own. */
function draftToolOverridesField(context: ProviderSessionPrewarmContext): {
  readonly toolOverrides?: AgentToolOverrides;
} {
  if (context.isServerThread) return {};
  const toolOverrides = normalizeAgentToolOverrides(context.toolOverrides);
  return toolOverrides === undefined ? {} : { toolOverrides };
}
