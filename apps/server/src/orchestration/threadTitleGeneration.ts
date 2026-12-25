/**
 * What first-turn titles (ProviderCommandReactor) and on-demand regeneration
 * (`ThreadTitleRegeneration`) share: which selection generates, which titles a generated one may
 * replace, the conversation a regenerated title reads, and the guarded write that never puts a
 * generated title over a rename made while it was generated.
 *
 * @module threadTitleGeneration
 */
import type { ModelSelection, ThreadId } from "@ryco/contracts";
import { Effect, Option } from "effect";

import type { ProviderRegistryShape } from "../provider/Services/ProviderRegistry.ts";
import { resolveReadyTextGenerationSelection } from "../serverSettings.ts";
import { serverCommandId } from "./commandOrigin.ts";
import { isTitlePreconditionFailure } from "./commandInvariants.ts";
import type { OrchestrationDispatchError } from "./Errors.ts";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine.ts";

/** The title of a thread nobody named yet. */
export const DEFAULT_THREAD_TITLE = "New thread";

/**
 * Whether a first-turn title may replace the thread's title: only the default one, or the
 * provisional title the client derived from the first message (`titleSeed`).
 */
export function canReplaceThreadTitle(currentTitle: string, titleSeed?: string): boolean {
  const trimmedCurrentTitle = currentTitle.trim();
  if (trimmedCurrentTitle === DEFAULT_THREAD_TITLE) {
    return true;
  }

  const trimmedTitleSeed = titleSeed?.trim();
  return trimmedTitleSeed !== undefined && trimmedTitleSeed.length > 0
    ? trimmedCurrentTitle === trimmedTitleSeed
    : false;
}

/**
 * The selection background text generation runs with: the setting's, unless the provider's last
 * status says it cannot run (then a ready provider's, or null to skip). Without provider
 * snapshots the setting's selection stands.
 */
export const readyTextGenerationSelection = (
  providerRegistry: Option.Option<Pick<ProviderRegistryShape, "getProviders">>,
  selection: ModelSelection,
): Effect.Effect<ModelSelection | null> =>
  Option.isSome(providerRegistry)
    ? providerRegistry.value.getProviders.pipe(
        Effect.map((providers) => resolveReadyTextGenerationSelection(selection, providers)),
      )
    : Effect.succeed(selection);

/** At most this many of a thread's latest user messages name a regenerated title. */
export const TITLE_CONTEXT_LATEST_USER_MESSAGES = 3;
/** Each message a regenerated title reads is cut to this many characters. */
export const TITLE_CONTEXT_MESSAGE_CHARS = 2_000;

/**
 * The conversation a regenerated title is named from: the user's first message and their latest
 * ones, oldest first. Null when none has text. One message reads like a first turn's.
 */
export function buildThreadTitleConversation(
  userMessages: ReadonlyArray<string>,
): { readonly message: string; readonly conversation: boolean } | null {
  const texts = userMessages
    .map((text) => text.trim().slice(0, TITLE_CONTEXT_MESSAGE_CHARS).trim())
    .filter((text) => text.length > 0);
  const [first, ...rest] = texts;
  if (first === undefined) return null;
  const latest = rest.slice(-TITLE_CONTEXT_LATEST_USER_MESSAGES);
  if (latest.length === 0) return { message: first, conversation: false };
  return {
    message: [
      "First message:",
      first,
      "",
      `Latest messages, oldest first (${latest.length}):`,
      ...latest.map((text) => `- ${text.replace(/\s*\n\s*/g, " ")}`),
    ].join("\n"),
    conversation: true,
  };
}

/** At most this many threads, beside the one a group starts from, name it. */
export const WORK_GROUP_TITLE_THREADS = 8;
/** Each other thread's text is cut to this many characters. */
const WORK_GROUP_TITLE_THREAD_CHARS = 600;

export interface WorkGroupTitleThread {
  readonly title: string;
  /** What it was asked to do, or the message it was sent. */
  readonly text: string;
}

/** What a work group is named from: the thread it starts from, then what the others do. */
export function buildWorkGroupTitleMessage(
  root: { readonly title: string; readonly userMessages: ReadonlyArray<string> },
  others: ReadonlyArray<WorkGroupTitleThread>,
): string {
  const conversation = buildThreadTitleConversation(root.userMessages);
  return [
    `Main thread: ${root.title}`,
    ...(conversation === null ? [] : [conversation.message]),
    ...others
      .slice(0, WORK_GROUP_TITLE_THREADS)
      .flatMap((other) => [
        "",
        `Thread: ${other.title}`,
        other.text.trim().slice(0, WORK_GROUP_TITLE_THREAD_CHARS).trim(),
      ]),
  ].join("\n");
}

/**
 * Writes a generated title only while the thread still has `expectedTitle`, checked in the same
 * engine step as the write. False when a rename got there first: that rename stands.
 */
export const applyGeneratedThreadTitle = (
  engine: Pick<OrchestrationEngineShape, "dispatch">,
  input: {
    readonly threadId: ThreadId;
    readonly title: string;
    readonly expectedTitle: string;
  },
): Effect.Effect<boolean, OrchestrationDispatchError> =>
  engine
    .dispatch({
      type: "thread.meta.update",
      commandId: serverCommandId("thread-title-rename"),
      threadId: input.threadId,
      title: input.title,
      expectedTitle: input.expectedTitle,
    })
    .pipe(
      Effect.as(true),
      Effect.catchIf(isTitlePreconditionFailure, () => Effect.succeed(false)),
    );
