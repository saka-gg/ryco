import {
  nativeCompactionAdvertised,
  nativeCompactionBlockerForSession,
  type NativeCompactionBlocker,
} from "@ryco/client-runtime/state/composer";
import {
  deriveContextWindowUsage,
  type ContextWindowUsage,
} from "@ryco/client-runtime/state/session/contextWindow";
import { latestClaudeCacheObservation } from "@ryco/shared/claudeCacheReview";
import { formatTokenCount } from "@ryco/shared/tokenCount";

import type { ThreadTexts } from "../thread/texts.ts";
import type { ChatFacts } from "./chatFacts.ts";
import type { composerContract } from "./contract.ts";
import { buildClaudeCacheDetail, claudeCacheSummaryLabel } from "./model/claudeCacheSummary.ts";
import { contextWindowModelLimitOf, summarizeContextWindow } from "./model/contextWindowSummary.ts";
import { contextWindowSizeOf } from "./modelControl.ts";

type State = (typeof composerContract)["topics"]["context"]["state"]["Type"];

const BLOCKER_TEXTS = {
  stopped: "context.compactStopped",
  busy: "context.compactBusy",
  "no-runtime": "context.compactNoRuntime",
  "not-ready": "context.compactNotReady",
} as const satisfies Record<Exclude<NativeCompactionBlocker, "unsupported">, string>;

/**
 * Claude names the size of its window only when a turn has ended. Until then it is the one the
 * model pill shows, chosen or the model's default.
 */
function usageOf(chat: ChatFacts) {
  const usage = deriveContextWindowUsage(
    chat.activities,
    contextWindowSizeOf(chat),
    contextWindowModelLimitOf(chat.providers, chat.selectedModel),
  );
  const summary = summarizeContextWindow(usage);
  return summary && { usage, fraction: summary.fraction };
}

const labelOf = (used: NonNullable<ReturnType<typeof usageOf>>, t: ThreadTexts) =>
  used.fraction === null
    ? t("context.usedTokens", { used: formatTokenCount(used.usage.usedTokens) })
    : t("context.used", { percent: Math.round(used.fraction * 100) });

export function contextUseOf(chat: ChatFacts, t: ThreadTexts) {
  const used = usageOf(chat);
  return {
    percent: !used || used.fraction === null ? null : Math.round(used.fraction * 100),
    accessibilityLabel: used ? t("context.label", { use: labelOf(used, t) }) : t("context.unknown"),
  };
}

/**
 * The parts of the last request. Cached tokens are part of the input; whether reasoning is part of
 * the output differs between agents, so it is only listed where the sum needs it.
 */
function partsOf(usage: ContextWindowUsage, t: ThreadTexts) {
  const { usedTokens } = usage;
  const input = usage.inputTokens ?? 0;
  const reasoning = usage.reasoningOutputTokens ?? 0;
  if (input <= 0) return null;
  const output = usage.outputTokens ?? 0;
  const cached = Math.min(input, usage.cachedInputTokens ?? 0);
  const withReasoning = input + output + reasoning === usedTokens;
  const fills = withReasoning || input + output === usedTokens;
  const sum = fills ? usedTokens : input + output;
  const part = (id: "cached" | "input" | "output" | "reasoning", label: string, tokens: number) =>
    tokens > 0 ? [{ id, label, tokens: formatTokenCount(tokens), share: tokens / sum }] : [];
  const items = [
    ...part("cached", t("context.cached"), cached),
    ...part("input", t(cached > 0 ? "context.input" : "context.allInput"), input - cached),
    ...part("output", t("context.output"), output),
    ...(withReasoning ? part("reasoning", t("context.reasoning"), reasoning) : []),
  ];
  // A window that was compacted since holds less than the request that filled it.
  return { title: t(fills ? "context.fills" : "context.lastReport"), fills, items };
}

function compactOf(chat: ChatFacts, t: ThreadTexts): State["compact"] {
  const session = chat.thread?.session;
  const blocker = nativeCompactionBlockerForSession(session, {
    turnStartPending: chat.session.sending,
  });
  if (blocker === "unsupported" || !nativeCompactionAdvertised(chat.activities, session?.provider))
    return null;
  return {
    label: t("context.compact"),
    detail: !chat.connected
      ? t(chat.socketConnected ? "context.compactRefused" : "context.compactOffline")
      : t(blocker === null ? "context.compactDetail" : BLOCKER_TEXTS[blocker]),
    enabled: chat.connected && blocker === null,
  };
}

const cacheObservationOf = (chat: ChatFacts) =>
  chat.thread?.session?.provider === "claudeAgent"
    ? latestClaudeCacheObservation(chat.activities)
    : undefined;

/** The model picker's line about the prompt cache; what stands behind the ring says the rest. */
export function cacheNoteOf(chat: ChatFacts, t: ThreadTexts) {
  const observation = cacheObservationOf(chat);
  return observation
    ? { title: t("cache.title"), summary: claudeCacheSummaryLabel(observation, t) }
    : null;
}

/** What stands behind the ring: how full the window is, with what, and how to make room. */
export function contextState(chat: ChatFacts, t: ThreadTexts): State {
  const used = usageOf(chat);
  const usage = used?.usage;
  const isClaude = chat.thread?.session?.provider === "claudeAgent";
  const observation = cacheObservationOf(chat);
  const cache = observation && buildClaudeCacheDetail(observation, t);
  // Claude counts anew with each message, which is no total of the chat.
  const total = isClaude ? null : (usage?.totalProcessedTokens ?? null);
  return {
    label: used ? labelOf(used, t) : t("context.unknown"),
    detail: !usage
      ? t("context.unknownDetail")
      : usage.maxTokens == null
        ? null
        : t("context.of", {
            used: formatTokenCount(usage.usedTokens),
            max: formatTokenCount(usage.maxTokens),
          }),
    fraction: used?.fraction ?? null,
    parts: usage ? partsOf(usage, t) : null,
    notes: [
      ...(usage?.compactsAutomatically ? [t("context.automatic")] : []),
      ...(usage && total !== null && total > usage.usedTokens
        ? [t("context.processed", { total: formatTokenCount(total) })]
        : []),
    ],
    cache: cache
      ? {
          title: t("cache.title"),
          headline: cache.headline,
          lastRequest: cache.lastRequest,
          totals: cache.totals,
          caveat: cache.caveat,
        }
      : null,
    compact: compactOf(chat, t),
  };
}
