/**
 * The provider session start a thread's turn makes, shared by the turn start
 * (`ProviderCommandReactor.ensureSessionForThread`) and the session prewarm, so a prewarmed
 * session is adopted only when it is exactly the start the turn would make.
 *
 * Pure module: no services, no I/O.
 *
 * @module threadProviderStart
 */
import type {
  AgentTokenMode,
  ModelSelection,
  OrchestrationProjectShell,
  ProviderDriverKind,
  ProviderSessionAgentTools,
  ProviderInstanceId,
  ProviderSessionResumePolicy,
  ProviderSessionRole,
  ProviderSessionStartInput,
  RuntimeMode,
  ThreadId,
} from "@ryco/contracts";

export interface ThreadProviderStart {
  readonly threadId: ThreadId;
  readonly provider: ProviderDriverKind;
  readonly providerInstanceId: ProviderInstanceId;
  readonly cwd: string | undefined;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  /** What `threadSessionRole` says; the session keeps to it in every runtime mode. */
  readonly role: ProviderSessionRole | undefined;
  /** The mode the session runs with: "off" whatever is stored while token saving is off. */
  readonly tokenMode: AgentTokenMode;
  /** The node's token saving (`@ryco/shared/tokenSaving`). */
  readonly tokenSaving: boolean;
  /** The project's custom system prompt, already trimmed (empty is absent). */
  readonly customSystemPrompt: string | undefined;
  /**
   * A Computer turn plan was staged for the thread. A session lists the Agent Control tools
   * once, when it connects, and offers the Computer tools (OpenCode: installs its Computer lease)
   * only while a plan is staged, so a session started without one cannot serve a Computer turn.
   */
  readonly computerTurn: boolean;
  /** That plan's instructions; adapters read them from the plan at session start. */
  readonly computerInstructions: string | undefined;
  /**
   * Ryco's MCP servers and hidden skills for the session (`agentTools/sessionAgentTools`),
   * with `agentToolsKey` standing for them in the start key: the values are `Redacted`.
   */
  readonly agentTools: ProviderSessionAgentTools | undefined;
  readonly agentToolsKey: string;
}

export function threadProviderStartInput(
  start: ThreadProviderStart,
  options?: {
    readonly resumeCursor?: unknown;
    readonly resumePolicy?: ProviderSessionResumePolicy;
  },
): ProviderSessionStartInput {
  return {
    threadId: start.threadId,
    provider: start.provider,
    providerInstanceId: start.providerInstanceId,
    ...(start.cwd ? { cwd: start.cwd } : {}),
    modelSelection: start.modelSelection,
    ...(options?.resumeCursor !== undefined ? { resumeCursor: options.resumeCursor } : {}),
    ...(options?.resumePolicy !== undefined ? { resumePolicy: options.resumePolicy } : {}),
    runtimeMode: start.runtimeMode,
    tokenMode: start.tokenMode,
    ...(start.role !== undefined ? { role: start.role } : {}),
    ...(start.tokenSaving ? {} : { tokenSaving: false }),
    ...(start.customSystemPrompt !== undefined
      ? { customSystemPrompt: start.customSystemPrompt }
      : {}),
    ...(start.agentTools !== undefined ? { agentTools: start.agentTools } : {}),
  };
}

/** The role a thread's session must have: its project's bot only reads the project. */
export function threadSessionRole(
  project: Pick<OrchestrationProjectShell, "bot"> | undefined,
  threadId: ThreadId,
): ProviderSessionRole | undefined {
  return project?.bot?.threadId === threadId ? "project-bot" : undefined;
}

/** `customSystemPrompt` as both starts pass it. */
export function projectStartSystemPrompt(
  project: { readonly customSystemPrompt?: string | null | undefined } | undefined,
): string | undefined {
  return project?.customSystemPrompt?.trim() || undefined;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .toSorted()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Equal for two starts that would configure the same provider session. */
export function threadProviderStartKey(start: ThreadProviderStart): string {
  return canonicalJson({
    threadId: start.threadId,
    providerInstanceId: start.providerInstanceId,
    cwd: start.cwd ?? null,
    modelSelection: start.modelSelection,
    runtimeMode: start.runtimeMode,
    role: start.role ?? null,
    tokenMode: start.tokenMode,
    tokenSaving: start.tokenSaving,
    customSystemPrompt: start.customSystemPrompt ?? null,
    computerTurn: start.computerTurn,
    computerInstructions: start.computerInstructions ?? null,
    agentTools: start.agentToolsKey,
  });
}
