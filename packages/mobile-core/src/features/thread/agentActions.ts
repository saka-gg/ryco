import {
  subagentMessageRequest,
  type SubagentMessageIdentity,
} from "@ryco/client-runtime/state/session/subagentMessage";
import {
  createStopRequestRegistry,
  STOP_UNCONFIRMED_MS,
  subagentStopKey,
  type SubagentStopIdentity,
} from "@ryco/client-runtime/state/session/subagentStop";
import { BACKGROUND_TASK_MESSAGE_MAX_CHARS } from "@ryco/contracts/orchestration";

import { subscribeAll } from "../../bridge/source.ts";
import type { ThreadAgentRow } from "./model/threadAgentsSheetModel.ts";
import type { ThreadSessionActions } from "./model/sessionActions.ts";
import { createOverlay } from "./overlay.ts";
import type { ThreadReader } from "./reader.ts";
import type { ThreadServices } from "./services.ts";
import { threadTexts, type ThreadTexts } from "./texts.ts";

/** Those that name nobody. */
type AgentText = Exclude<Extract<Parameters<ThreadTexts>[0], `agent.${string}`>, "agent.stopLabel">;

/** The machine's reasons, in the reader's language; for any other failure what it means here. */
const STOP_FAILURES: Readonly<Record<string, AgentText>> = {
  unsupported: "agent.stopUnsupported",
  "session-not-found": "agent.sessionEnded",
};
const MESSAGE_FAILURES: Readonly<Record<string, AgentText>> = {
  unsupported: "agent.messageUnsupported",
  "session-not-found": "agent.sessionEnded",
  "task-ended": "agent.gone",
  "too-many-pending": "agent.messageLimit",
};
const reasonOf = (cause: unknown) => (cause as { readonly reason?: unknown } | null)?.reason;
const textOf = (
  texts: Readonly<Record<string, AgentText>>,
  cause: unknown,
  otherwise: AgentText,
): AgentText => {
  const reason = reasonOf(cause);
  return typeof reason === "string" && Object.hasOwn(texts, reason) ? texts[reason]! : otherwise;
};

/** The app's stops on their way, by agent, and what went wrong with the last one. */
export function createAgentStops() {
  const requests = createStopRequestRegistry(STOP_UNCONFIRMED_MS);
  const notes = createOverlay<AgentText>();
  let revision = 0;
  const count = () => {
    revision += 1;
  };
  requests.subscribe(count);
  notes.subscribe(count);
  return {
    /** Changes with every change here. */
    revision: () => revision,
    isPending: requests.isPending,
    noteOf: notes.get,
    subscribe: (listener: () => void) =>
      subscribeAll([requests.subscribe, notes.subscribe], listener),
    /**
     * Stays pending until the agent settles, whose row then offers no Stop, or until the shared
     * time is up: the machine taking the request is not the agent stopping.
     */
    start: (key: string, send: () => Promise<void>) => {
      // The note shows with the row's Stop, so an agent that settled meanwhile never has one.
      const release = requests.watch(key);
      const report = (text: AgentText) => {
        notes.set(key, text);
        release();
      };
      const started = requests.start(key, send, {
        onUnconfirmed: () => report("agent.stopUnconfirmed"),
        onFailed: (cause) => report(textOf(STOP_FAILURES, cause, "agent.stopFailed")),
      });
      if (started) notes.set(key, undefined);
      else release();
    },
  };
}
export type AgentStops = ReturnType<typeof createAgentStops>;

/** What a row offers for its agent right now. */
export function agentControls(stops: AgentStops, reader: ThreadReader, row: ThreadAgentRow) {
  const key = row.stop && subagentStopKey(reader.ref, row.stop);
  const note = key === null ? undefined : stops.noteOf(key);
  const t = threadTexts.read();
  return {
    stopLabel: key === null ? null : t("agent.stopLabel", { name: row.label }),
    stopping: key !== null && stops.isPending(key),
    note: note === undefined ? null : t(note),
    takesMessages: row.message != null,
  };
}

export function stopAgent(
  services: Pick<ThreadServices, "agentStops" | "requireApi"> & {
    readonly actions: Pick<ThreadSessionActions, "stopThreadSubagent">;
  },
  reader: ThreadReader,
  identity: SubagentStopIdentity,
) {
  services.agentStops.start(subagentStopKey(reader.ref, identity), async () =>
    services.actions.stopThreadSubagent(
      services.requireApi(reader.environmentId),
      reader.threadId,
      identity,
    ),
  );
}

/** Answers with why it did not go, or null: the agent reads it at its next step. */
export async function messageAgent(
  services: Pick<ThreadServices, "requireApi">,
  reader: ThreadReader,
  identity: SubagentMessageIdentity,
  written: string,
): Promise<string | null> {
  const t = threadTexts.read();
  const text = written.trim();
  if (text.length > BACKGROUND_TASK_MESSAGE_MAX_CHARS) return t("agent.messageTooLong");
  try {
    const send = services.requireApi(reader.environmentId).orchestration.messageBackgroundTask;
    if (send === undefined) return t("agent.messageUnsupported");
    await send(subagentMessageRequest(reader.threadId, identity, text));
    return null;
  } catch (cause) {
    return t(textOf(MESSAGE_FAILURES, cause, "agent.messageFailed"));
  }
}
