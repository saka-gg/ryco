import { parseScopedThreadKey } from "@ryco/client-runtime/scoped";
import type { MessageId } from "@ryco/contracts";
import {
  useMemo,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";

import { useStore } from "../../store";
import { selectThreadMessageText } from "../../storeSelectors";
import type { ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import type { StreamRevealLedger } from "./streamReveal";

/**
 * The text a transcript row shows for a message that may be streaming. The chat
 * view holds the thread's structure while a reply streams
 * (`createThreadStructureSelectorByRef`), so the row's message carries the text
 * of the thread's last structural change; this reads the store's current text
 * for that one message. Any other message, and a message the store does not
 * hold (a draft, a row built from props), shows `text` as given.
 */
export function useStreamedMessageText(
  routeThreadKey: string,
  streamingMessageId: MessageId | null,
  text: string,
): string {
  const threadRef = parseScopedThreadKey(routeThreadKey);
  const liveText = useStore((state) =>
    streamingMessageId !== null && threadRef !== null
      ? selectThreadMessageText(state, threadRef, streamingMessageId)
      : undefined,
  );
  return liveText !== undefined && liveText.length > 0 ? liveText : text;
}

/**
 * `ChatMarkdown` for a transcript message: the one part of the chat that
 * follows streamed text. It renders `ChatMarkdown` where the row did, so the
 * reveal and the deferred markdown parse stay with the message.
 */
export function StreamedMessageMarkdown({
  routeThreadKey,
  message,
  isStreaming,
  revealLedger,
  text,
  ...markdownProps
}: Omit<ComponentProps<typeof ChatMarkdown>, "reveal" | "isStreaming"> & {
  readonly routeThreadKey: string;
  readonly message: Pick<ChatMessage, "id" | "createdAt" | "streaming">;
  /** Renders the text as still growing; the row may know it before the message says so. */
  readonly isStreaming: boolean;
  readonly revealLedger: StreamRevealLedger;
}) {
  const { id, createdAt } = message;
  const reveal = useMemo(() => revealLedger.revealOf(id, createdAt), [createdAt, id, revealLedger]);
  return (
    <div className="timeline-prose">
      <ChatMarkdown
        {...markdownProps}
        isStreaming={isStreaming}
        reveal={reveal}
        text={useStreamedMessageText(routeThreadKey, message.streaming ? id : null, text)}
      />
    </div>
  );
}

/** What follows a message's text, once the text is there to be followed (at once if `immediate`). */
export function AfterReveal(props: {
  readonly messageId: MessageId;
  readonly revealLedger: StreamRevealLedger;
  readonly immediate?: boolean;
  readonly children: (justRevealed: boolean) => ReactNode;
}) {
  const { messageId, revealLedger, immediate = false } = props;
  const revealing = useSyncExternalStore(
    revealLedger.subscribe,
    () => !immediate && revealLedger.isRevealing(messageId),
  );
  const [waited, setWaited] = useState(revealing);
  if (revealing && !waited) setWaited(true);
  return revealing ? null : props.children(waited);
}
