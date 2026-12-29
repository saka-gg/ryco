import {
  reviewClaudeResumeBeforeSend,
  revalidateClaudeResumeBeforeCommit,
  type ClaudeCacheReviewPresentation,
  type SubscribedClaudeReviewState,
} from "./claudeCacheReview.ts";
import type {
  ClaudeResumeGuard,
  ComputerTurnIntent,
  ModelSwitchBlockedByBackgroundWork,
  LocalTaskDelegateInput,
  OptionalQuestionTurnAnswer,
  OrchestrationProposedPlanId,
  UsageLimitResumeGuard,
} from "@ryco/contracts";
import { rejectRetiredProjectMemory } from "@ryco/shared/retiredFeatures";
import { normalizeAgentToolOverrides } from "@ryco/shared/agentToolOverrides";
import type {
  EnvironmentApi,
  AgentTokenMode,
  AgentToolOverrides,
  ModelSelection,
  ProviderInteractionMode,
  RuntimeMode,
  ProviderDriverKind,
  ComposerSourceControlContext,
  ThreadGoalUpdate,
} from "@ryco/contracts";
import {
  CommandId,
  type MessageId,
  type ProjectId,
  type ThreadId,
} from "@ryco/contracts/base-schemas";
import { DEFAULT_MODEL } from "@ryco/contracts/model";
import type { TemporaryThreadRule } from "@ryco/contracts/temporary-thread";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@ryco/contracts/orchestration";
import { buildTemporaryWorktreeBranchName } from "@ryco/shared/git";
import { createModelSelection } from "@ryco/shared/model";
import { expandQuoteCitations } from "@ryco/shared/quoteCitations";
import type { ComposerAttachment } from "../../platform/index.ts";
import { startTurnPastBackgroundWork } from "./backgroundWorkModelSwitch.ts";
import { isChatProjectRetiredError } from "./chatDrafts.ts";
import { buildBrowserElementBlock } from "./browserElementReference.ts";
import { type ComposerReference, splitComposerReferences } from "./composerReference.ts";
import { buildFileReferenceBlock } from "./fileReference.ts";
import {
  buildTerminalContextBlock,
  materializeInlineTerminalContextPrompt,
  type TerminalContextSelection,
} from "./terminalContext.ts";
import { trackThreadBootstrapSend } from "./threadBootstrapSends.ts";
import { extractThreadReferences } from "./threadMentions.ts";

export interface SendTurnBootstrapInput {
  readonly requireWorktree?: boolean;
  readonly isLocalDraftThread: boolean;
  readonly fetchOrigin?: boolean | undefined;
  readonly runSetupScript?: boolean | undefined;
  readonly worktreeBranchName?: string | null | undefined;
  readonly worktreeBranchPrefix?: string | undefined;
  readonly baseBranchForWorktree: string | null;
  readonly shouldMaterializeLegacyBranchWorktree: boolean;
  readonly projectId: ProjectId;
  readonly projectCwd: string;
  readonly title: string;
  readonly threadCreateModelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly tokenMode: AgentTokenMode;
  /** The draft's tool switches, written with the thread it creates. Absent or empty: inherit. */
  readonly toolOverrides?: AgentToolOverrides | undefined;
  /** Present for a temporary chat: the rule its node deletes it by. */
  readonly temporary?: TemporaryThreadRule | undefined;
  readonly activeThreadBranch: string | null;
  readonly worktreePath: string | null;
  readonly threadCreatedAt: string;
  /**
   * First send of a "No project" chat draft: the server creates the chat
   * project (`projectId` must be the draft's) before creating the thread.
   */
  readonly createChatProject?: SendTurnChatProjectBootstrap | null | undefined;
}

export interface SendTurnChatProjectBootstrap {
  readonly projectId: ProjectId;
  readonly titleSeed: string;
}

export type SendTurnBootstrap =
  | {
      readonly requireWorktree?: boolean;
      readonly createChatProject?: SendTurnChatProjectBootstrap;
      readonly createThread?: {
        readonly projectId: ProjectId;
        readonly title: string;
        readonly modelSelection: ModelSelection;
        readonly runtimeMode: RuntimeMode;
        readonly interactionMode: ProviderInteractionMode;
        readonly tokenMode: AgentTokenMode;
        readonly toolOverrides?: AgentToolOverrides;
        readonly temporary?: TemporaryThreadRule;
        readonly branch: string | null;
        readonly worktreePath: string | null;
        readonly createdAt: string;
      };
      readonly prepareWorktree?: {
        readonly projectCwd: string;
        readonly baseBranch: string;
        readonly fetchOrigin?: boolean;
        readonly branch?: string;
      };
      readonly runSetupScript?: boolean;
    }
  | undefined;

/** Older nodes refuse unknown keys, so switches are sent only when there are some. */
function toolOverridesField(overrides: AgentToolOverrides | undefined): {
  readonly toolOverrides?: AgentToolOverrides;
} {
  const normalized = normalizeAgentToolOverrides(overrides);
  return normalized === undefined ? {} : { toolOverrides: normalized };
}

/**
 * Builds the provider-independent command bootstrap. UI concerns (optimistic
 * messages, toasts, focus, preview URLs, and undo presentation) remain in the
 * web caller around this deterministic send-engine step.
 */
export function buildSendTurnBootstrap(input: SendTurnBootstrapInput): SendTurnBootstrap {
  if (input.createChatProject && input.isLocalDraftThread) {
    // A chat folder is a plain directory: never a worktree, always the
    // draft's own (not yet created) project.
    if (input.requireWorktree) {
      throw new Error("A chat without a project cannot run in an isolated Git worktree.");
    }
    return {
      createChatProject: {
        projectId: input.createChatProject.projectId,
        titleSeed: input.createChatProject.titleSeed,
      },
      createThread: {
        projectId: input.createChatProject.projectId,
        title: input.title,
        modelSelection: input.threadCreateModelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        tokenMode: input.tokenMode,
        ...toolOverridesField(input.toolOverrides),
        ...(input.temporary ? { temporary: input.temporary } : {}),
        branch: null,
        worktreePath: null,
        createdAt: input.threadCreatedAt,
      },
    };
  }
  if (input.requireWorktree && (!input.isLocalDraftThread || !input.baseBranchForWorktree)) {
    throw new Error("This launch requires a new thread and an isolated Git worktree.");
  }
  if (!input.isLocalDraftThread && !input.baseBranchForWorktree) return undefined;

  return {
    ...(input.requireWorktree ? { requireWorktree: true } : {}),
    ...(input.isLocalDraftThread
      ? {
          createThread: {
            projectId: input.projectId,
            title: input.title,
            modelSelection: input.threadCreateModelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            tokenMode: input.tokenMode,
            ...toolOverridesField(input.toolOverrides),
            ...(input.temporary ? { temporary: input.temporary } : {}),
            branch: input.activeThreadBranch,
            worktreePath: input.worktreePath,
            createdAt: input.threadCreatedAt,
          },
        }
      : {}),
    ...(input.baseBranchForWorktree
      ? {
          prepareWorktree: {
            projectCwd: input.projectCwd,
            baseBranch: input.baseBranchForWorktree,
            ...(input.fetchOrigin !== undefined ? { fetchOrigin: input.fetchOrigin } : {}),
            ...(input.shouldMaterializeLegacyBranchWorktree
              ? {}
              : {
                  branch:
                    input.worktreeBranchName ||
                    buildTemporaryWorktreeBranchName(input.worktreeBranchPrefix),
                }),
          },
          ...(input.runSetupScript === undefined ? {} : { runSetupScript: input.runSetupScript }),
        }
      : {}),
  };
}

/**
 * The same chat first-send bootstrap aimed at another project id: the chat
 * project and its thread always name the same project, so both move together.
 * Anything that is not a chat bootstrap is returned unchanged.
 */
export function retargetChatProjectBootstrap(
  bootstrap: SendTurnBootstrap,
  projectId: ProjectId,
): SendTurnBootstrap {
  if (!bootstrap?.createChatProject) return bootstrap;
  return {
    ...bootstrap,
    createChatProject: { ...bootstrap.createChatProject, projectId },
    ...(bootstrap.createThread ? { createThread: { ...bootstrap.createThread, projectId } } : {}),
  };
}

// ---------------------------------------------------------------------------
// Send-turn resolution and dispatch assembly
// ---------------------------------------------------------------------------

/** Prompt substituted when a user sends attachments without typed text. */
export const ATTACHMENT_ONLY_BOOTSTRAP_PROMPT =
  "[User attached one or more files without additional text. Respond using the conversation context and the attachment(s).]";

export interface OutgoingPromptInput {
  readonly prompt: string;
  /**
   * The draft's reference chips: file lines and picked page elements. The
   * name predates page elements.
   */
  readonly fileReferences?: ReadonlyArray<ComposerReference> | undefined;
  readonly terminalContexts?: ReadonlyArray<TerminalContextSelection> | undefined;
}

/**
 * The text a prompt is sent as: the user's text with its quote tokens
 * expanded into the `<assistant_quotes>` block, then the `<browser_context>`
 * block, then the `<file_context>` block, then the `<terminal_context>` block,
 * which stays last. The page-element block goes first so a client from before
 * it still reads the file and terminal blocks after it (and shows only it as
 * text). It travels in the ordinary text payload so every provider, the queue
 * and send retries see the same context; `extractTrailingPromptContexts` reads
 * it back. Inline terminal placeholders are resolved in the user's own text
 * only: a file excerpt, a page element or a quote keeps a U+FFFC it contains.
 * Every send composes here, once: web, desktop and mobile alike.
 */
export function composeOutgoingPrompt(input: OutgoingPromptInput): string {
  const terminalContexts = input.terminalContexts ?? [];
  const references = splitComposerReferences(input.fileReferences ?? []);
  return [
    expandQuoteCitations(
      materializeInlineTerminalContextPrompt(input.prompt, terminalContexts).trim(),
    ),
    buildBrowserElementBlock(references.browserElements),
    buildFileReferenceBlock(references.fileReferences),
    buildTerminalContextBlock(terminalContexts),
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}

/**
 * How many characters the prompt runs over what one turn may carry, as it is
 * dispatched: composed, then formatted for the provider (an effort prefix);
 * 0 within the limit. A quote chip counts as the quote and comment it sends.
 */
export function outgoingPromptOverflow(
  input: OutgoingPromptInput & {
    /** The provider's formatting of the composed text, as the send applies it. */
    readonly format?: ((text: string) => string) | undefined;
  },
  limit: number = PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
): number {
  const composed = composeOutgoingPrompt(input);
  return Math.max(0, (input.format ? input.format(composed) : composed).length - limit);
}

/**
 * Resolves the model selection recorded on a freshly created thread's
 * bootstrap: the composer's selection with its slug backfilled from the
 * global default when the composer has no explicit model.
 * Pure — the UI supplies the raw selections.
 */
export function resolveThreadCreateModelSelection(input: {
  readonly selectedModelSelection: ModelSelection;
  readonly selectedModel: string;
}): ModelSelection {
  return createModelSelection(
    input.selectedModelSelection.instanceId,
    input.selectedModel || DEFAULT_MODEL,
    input.selectedModelSelection.options,
  );
}

/** Neutral, already-encoded attachment carried on the outgoing turn message. */
export interface SendTurnDispatchAttachment {
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  /** Inline bytes (images and legacy file attach). */
  readonly dataUrl?: string;
  /** Single-use token for a file already streamed to the server. */
  readonly uploadToken?: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Encodes a neutral composer attachment to the `dataUrl` the outgoing turn
 * message carries. A `bytes`-backed attachment becomes a base64 data URL
 * (byte-identical to `FileReader.readAsDataURL`); a `uri`-backed one passes its
 * uri through. No DOM `File`/`Blob` — the attachment is already neutral.
 */
export function encodeComposerAttachmentDataUrl(attachment: ComposerAttachment): string {
  if ("uri" in attachment) {
    return attachment.uri;
  }
  return `data:${attachment.mime};base64,${bytesToBase64(attachment.bytes)}`;
}

/**
 * Builds the outgoing turn attachment from a neutral `ComposerAttachment` and
 * its filename. This is the attachment-neutral send path: the web boundary
 * encodes `File → ComposerAttachment` via the `AttachmentCodec` and the package
 * consumes only the union fields (`mime`, `size`, `bytes | uri`).
 */
export function buildSendTurnDispatchAttachment(input: {
  readonly attachment: ComposerAttachment;
  readonly name: string;
  readonly type?: "image" | "file";
}): SendTurnDispatchAttachment {
  return {
    type: input.type ?? "image",
    name: input.name,
    mimeType: input.attachment.mime,
    sizeBytes: input.attachment.size,
    dataUrl: encodeComposerAttachmentDataUrl(input.attachment),
  };
}

/**
 * Builds the dispatch attachment for a file whose bytes were already streamed
 * to the server: the dispatch carries the single-use upload token and no
 * inline bytes.
 */
export function buildSendTurnUploadTokenDispatchAttachment(input: {
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly uploadToken: string;
}): SendTurnDispatchAttachment {
  return {
    type: "file",
    name: input.name,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    uploadToken: input.uploadToken,
  };
}

export interface CommitSendTurnDispatchInput {
  readonly claudeCacheReview?: ClaudeCacheReviewPresentation;
  /**
   * Asked when the node refuses this send's model switch while the thread's
   * background tasks run: true sends again so the switch ends them, false
   * cancels (see `startTurnPastBackgroundWork`). Absent, the refusal is the
   * send's outcome.
   */
  readonly confirmStopBackgroundWork?: (
    blocked: ModelSwitchBlockedByBackgroundWork,
  ) => Promise<boolean>;
  /**
   * The thread as the client's live subscription holds it (undefined when it is not live or
   * not loaded). The Claude resume review is assessed from it first: a send that needs no
   * review then skips the review's thread read.
   */
  readonly readSubscribedClaudeReviewState?: () => SubscribedClaudeReviewState | undefined;
  /**
   * True when the user turned the Claude resume review off on this device ("Don't ask
   * again"): the send continues unguarded, like one the review cleared, even without a
   * presentation. Read when the review would run, so a change applies to the next send.
   */
  readonly skipClaudeResumeReview?: (() => boolean) | undefined;
  readonly providerDriver?: ProviderDriverKind | null;
  /** Known source session; null means no session, undefined means unavailable. */
  readonly sourceProviderDriver?: ProviderDriverKind | null | undefined;
  readonly assertMutationReady?: () => void;
  readonly computerUse?: ComputerTurnIntent;
  readonly api: EnvironmentApi;
  readonly threadId: ThreadId;
  readonly isFirstMessage: boolean;
  readonly isServerThread: boolean;
  readonly title: string;
  readonly messageId: MessageId;
  /** Overrides the default `composer-send:<threadId>:<messageId>` turn-start command id. */
  readonly commandId?: CommandId;
  /** Fences a usage-limit resume to the limit it continues (see the decider). */
  readonly usageLimitResumeGuard?: UsageLimitResumeGuard;
  readonly outgoingMessageText: string;
  readonly turnAttachments: readonly SendTurnDispatchAttachment[];
  /** The composer's staged target, committed atomically by `thread.turn.start`. */
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly tokenMode: AgentTokenMode;
  readonly goal?: ThreadGoalUpdate;
  readonly bootstrap: SendTurnBootstrap;
  /**
   * A chat first send whose project id the node retired
   * (`isChatProjectRetiredError`): returns a fresh project id, already
   * persisted into the chat draft, and the same message is sent once more
   * under it with a new command id. Absent, that failure surfaces as is.
   */
  readonly renewChatProjectId?: () => ProjectId;
  readonly sourceControlContexts: readonly ComposerSourceControlContext[];
  readonly createdAt: string;
  readonly newCommandId: () => CommandId;
  readonly beginLocalDispatch: (options: { readonly preparingWorktree: boolean }) => void;
  /**
   * Closes the local dispatch window while the Claude resume review or the
   * "Stop tasks and switch" choice holds the send, so the settled previous turn
   * does not read as running behind the dialog. `beginLocalDispatch` reopens it
   * right before the turn starts.
   */
  readonly endLocalDispatch?: () => void;
  /**
   * Runs immediately before the final `thread.turn.start`: after the Claude
   * resume review (including any `/compact` turn and its wait), the settings
   * writes and the readiness asserts, and again before a turn start sent again
   * past background work. Not called when those throw, nor for a call that
   * joins a pending send of the same message id.
   */
  readonly onBeforeTurnStart?: () => void;
  readonly persistThreadSettingsForNextTurn: (input: {
    threadId: ThreadId;
    createdAt: string;
    runtimeMode: RuntimeMode;
    interactionMode: ProviderInteractionMode;
    tokenMode: AgentTokenMode;
  }) => Promise<void>;
  /**
   * A task draft's first send: the turn start goes to `delegate` instead of a
   * plain dispatch, which starts it as the task's chat
   * (`server.delegateLocalTask`), so the node records the chat under the task
   * and attaches the task's files in the same step. It rejects like a dispatch.
   */
  readonly localTask?: {
    readonly delegate: (command: LocalTaskDelegateInput["command"]) => Promise<void>;
  };
  /**
   * The message answers a Codex optional question whose turn ended: the node records the
   * question answered with it, or refuses the send when it already was.
   */
  readonly optionalAnswer?: OptionalQuestionTurnAnswer;
}

/**
 * Provider-independent dispatch assembly over `EnvironmentApi`: the ordered
 * server writes that commit a send turn — the first-message title update, the
 * next-turn settings persistence, and the `thread.turn.start` command. UI
 * concerns (optimistic messages, toasts, focus, the undo window, preview URLs)
 * remain in the web caller, which invokes this only once the turn commits.
 */
const pendingSends = new WeakMap<EnvironmentApi, Map<MessageId, Promise<void>>>();
export function commitSendTurnDispatch(input: CommitSendTurnDispatchInput): Promise<void> {
  let sends = pendingSends.get(input.api);
  if (!sends) {
    sends = new Map();
    pendingSends.set(input.api, sends);
  }
  const pending = sends.get(input.messageId);
  if (pending) return pending;
  const result = commitSendTurnDispatchOnce(input).finally(() => sends.delete(input.messageId));
  sends.set(input.messageId, result);
  return result;
}

async function commitSendTurnDispatchOnce(sendInput: CommitSendTurnDispatchInput): Promise<void> {
  rejectRetiredProjectMemory(sendInput);
  const reviewed = await reviewClaudeResumeBeforeSend(sendInput);
  // The turn's start time is the command's `createdAt`, so a reviewed resume is
  // restamped: the time spent in the dialog (and any compaction) is not work.
  const input = reviewed ? { ...sendInput, createdAt: new Date().toISOString() } : sendInput;
  // Server-side writes derived from this message must only run once the send
  // commits; otherwise an undone first send leaves orphan title/settings. The
  // title and the next-turn settings are independent: one round trip, not two.
  if (input.isServerThread) {
    await Promise.all([
      input.isFirstMessage
        ? input.api.orchestration.dispatchCommand({
            type: "thread.meta.update",
            commandId: input.newCommandId(),
            threadId: input.threadId,
            title: input.title,
          })
        : undefined,
      input.persistThreadSettingsForNextTurn({
        threadId: input.threadId,
        createdAt: input.createdAt,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        tokenMode: input.tokenMode,
      }),
    ]);
  }

  if (reviewed) {
    await revalidateClaudeResumeBeforeCommit(input, reviewed.guard);
  }
  if (reviewed || input.bootstrap?.requireWorktree) input.assertMutationReady?.();
  // A worktree bootstrap prepares the checkout inside the command itself, so
  // the send stays "preparing" until the node answers.
  input.beginLocalDispatch({ preparingWorktree: Boolean(input.bootstrap?.prepareWorktree) });
  input.onBeforeTurnStart?.();
  const startTurn = (bootstrap: SendTurnBootstrap, commandId: CommandId) => {
    const send = () =>
      startTurnPastBackgroundWork(input, (retry) =>
        dispatchTurnStart(input, reviewed?.guard, bootstrap, commandId, retry),
      );
    // A send that creates its thread stays unconfirmed until the node answers:
    // the node deletes that thread again when the send fails, and the draft
    // that sent must outlive that rollback (see `threadBootstrapSends.ts`).
    return bootstrap?.createThread ? trackThreadBootstrapSend(input.threadId, send) : send();
  };
  try {
    await startTurn(
      input.bootstrap,
      input.commandId ?? CommandId.make(`composer-send:${input.threadId}:${input.messageId}`),
    );
  } catch (error) {
    if (
      !input.bootstrap?.createChatProject ||
      !input.renewChatProjectId ||
      !isChatProjectRetiredError(error)
    ) {
      throw error;
    }
    // The node refused before creating anything, so the same thread id and
    // attachments go out again; a second failure is the send's own outcome.
    const projectId = input.renewChatProjectId();
    await startTurn(retargetChatProjectBootstrap(input.bootstrap, projectId), input.newCommandId());
  }
}

export interface TurnStartCommandInput {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  /** The composed message text (`composeOutgoingPrompt`). */
  readonly text: string;
  readonly attachments: readonly SendTurnDispatchAttachment[];
  readonly modelSelection: ModelSelection;
  /** The prompt-derived title; the node may give a thread still titled so a generated one. */
  readonly titleSeed: string;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  /** Absent keeps the thread's own. */
  readonly tokenMode?: AgentTokenMode | undefined;
  readonly goal?: ThreadGoalUpdate | undefined;
  readonly bootstrap?: SendTurnBootstrap;
  readonly sourceControlContexts?: readonly ComposerSourceControlContext[] | undefined;
  readonly computerUse?: ComputerTurnIntent | undefined;
  readonly claudeResumeGuard?: ClaudeResumeGuard | undefined;
  readonly usageLimitResumeGuard?: UsageLimitResumeGuard | undefined;
  /** A turn start sent again past background work (see `startTurnPastBackgroundWork`). */
  readonly retryPastBackgroundWork?: { readonly createdAt: string } | undefined;
  readonly optionalAnswer?: OptionalQuestionTurnAnswer | undefined;
  /** The proposed plan this turn implements (Implement, Implement in a new thread). */
  readonly sourceProposedPlan?:
    | { readonly threadId: ThreadId; readonly planId: OrchestrationProposedPlanId }
    | undefined;
  readonly createdAt: string;
}

/**
 * The `thread.turn.start` command every client sends: web, desktop and mobile through
 * `commitSendTurnDispatch`, and `ryco thread start|send`. Thread references are read from
 * the text here, so no sender assembles the command by hand.
 */
export function buildTurnStartCommand(
  input: TurnStartCommandInput,
): LocalTaskDelegateInput["command"] {
  const threadReferences = extractThreadReferences(input.text, input.threadId);
  const sourceControlContexts = input.sourceControlContexts ?? [];
  return {
    type: "thread.turn.start",
    ...(input.computerUse ? { computerUse: input.computerUse } : {}),
    commandId: input.commandId,
    ...(input.claudeResumeGuard ? { claudeResumeGuard: input.claudeResumeGuard } : {}),
    ...(input.usageLimitResumeGuard ? { usageLimitResumeGuard: input.usageLimitResumeGuard } : {}),
    threadId: input.threadId,
    message: {
      messageId: input.messageId,
      role: "user",
      text: input.text,
      attachments: input.attachments,
    },
    modelSelection: input.modelSelection,
    titleSeed: input.titleSeed,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    ...(input.tokenMode === undefined ? {} : { tokenMode: input.tokenMode }),
    ...(input.goal ? { goal: input.goal } : {}),
    ...(input.bootstrap ? { bootstrap: input.bootstrap } : {}),
    ...(sourceControlContexts.length > 0 ? { sourceControlContexts } : {}),
    ...(threadReferences.length > 0 ? { threadReferences } : {}),
    ...(input.optionalAnswer ? { optionalAnswer: input.optionalAnswer } : {}),
    ...(input.sourceProposedPlan ? { sourceProposedPlan: input.sourceProposedPlan } : {}),
    // Every caller handles the node's refusal (the choice, a held queue message, or a failed
    // send that keeps the draft), so each turn start asks for it until the user chose to stop.
    ...(input.retryPastBackgroundWork
      ? { stopBackgroundWork: true }
      : { keepBackgroundWork: true }),
    createdAt: input.retryPastBackgroundWork?.createdAt ?? input.createdAt,
  };
}

function dispatchTurnStart(
  input: CommitSendTurnDispatchInput,
  claudeResumeGuard: ClaudeResumeGuard | undefined,
  bootstrap: SendTurnBootstrap,
  commandId: CommandId,
  /** A turn start sent again past background work (see `startTurnPastBackgroundWork`). */
  retryPastBackgroundWork: { readonly createdAt: string } | undefined,
) {
  const command = buildTurnStartCommand({
    commandId,
    threadId: input.threadId,
    messageId: input.messageId,
    text: input.outgoingMessageText,
    attachments: input.turnAttachments,
    modelSelection: input.modelSelection,
    titleSeed: input.title,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    tokenMode: input.tokenMode,
    goal: input.goal,
    bootstrap,
    sourceControlContexts: input.sourceControlContexts,
    computerUse: input.computerUse,
    claudeResumeGuard,
    usageLimitResumeGuard: input.usageLimitResumeGuard,
    retryPastBackgroundWork,
    optionalAnswer: input.optionalAnswer,
    createdAt: input.createdAt,
  });
  return input.localTask
    ? input.localTask.delegate(command)
    : input.api.orchestration.dispatchCommand(command);
}
