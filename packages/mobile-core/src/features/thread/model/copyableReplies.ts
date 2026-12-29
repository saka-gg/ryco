import type { ChatMessage, Thread } from "@ryco/client-runtime/state/threads";
import type { MessageId } from "@ryco/contracts";

type RunState = Partial<Pick<Thread, "latestTurn" | "session">>;

/**
 * The turn that runs. `latestTurn` alone does not say: each reply the agent finishes marks it as
 * completed until the next event, while the session keeps running. And a session that is gone
 * runs nothing, whatever its last turn was left as.
 */
function runningTurnOf({ latestTurn, session }: RunState): string | null {
  if (session?.status === "running" && session.activeTurnId) return session.activeTurnId;
  const isGone = session?.status === "closed" || session?.status === "error";
  return latestTurn?.state === "running" && !isGone ? latestTurn.turnId : null;
}

/**
 * The replies that show a copy button: of each turn that ended, the last one with text, also when
 * it was cut off. What the agent wrote between its steps is not worth a button each, and while a
 * turn runs nobody knows which of its replies is the last, so a button would jump from one to the
 * next. That goes for a saved copy of the chat too: its button would be gone again as soon as the
 * machine answers.
 */
export function copyableReplyIds({
  messages,
  ...run
}: RunState & { readonly messages: ReadonlyArray<ChatMessage> }): ReadonlySet<MessageId> {
  const lastByTurn = new Map<string, MessageId>();
  let sent = 0;
  // A reply without a turn belongs to the message that started one before it.
  const loose = () => `sent:${sent}`;
  for (const message of messages) {
    if (message.role === "user" && message.dispatchMode !== "steer") sent += 1;
    if (message.role !== "assistant" || message.text.trim() === "") continue;
    lastByTurn.set(message.turnId ? `turn:${message.turnId}` : loose(), message.id);
  }
  const running = runningTurnOf(run);
  if (running !== null) {
    lastByTurn.delete(`turn:${running}`);
    lastByTurn.delete(loose());
  }
  return new Set(lastByTurn.values());
}
