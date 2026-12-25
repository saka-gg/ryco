import type { InboxThreadState } from "../chats/model/inboxModel.ts";

export type ChatTone = "working" | "attention" | "error" | "quiet";

/** How a chat's state looks in a project's list. */
export function chatTone(state: InboxThreadState): ChatTone {
  switch (state) {
    case "working":
    case "connecting":
      return "working";
    case "needs-input":
    case "delivery-unknown":
    case "limited":
      return "attention";
    case "error":
      return "error";
    default:
      return "quiet";
  }
}

/** Those that want something first, then those at work, then the rest; each newest first. */
const TONE_ORDER: Readonly<Record<ChatTone, number>> = {
  attention: 0,
  error: 0,
  working: 1,
  quiet: 2,
};

export function sortProjectChats<
  Chat extends { readonly tone: ChatTone; readonly updatedAt: string },
>(chats: ReadonlyArray<Chat>): ReadonlyArray<Chat> {
  return chats.toSorted(
    (left, right) =>
      TONE_ORDER[left.tone] - TONE_ORDER[right.tone] ||
      Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
  );
}
