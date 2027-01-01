import { HTML_RENDER_MESSAGE_REFUSALS } from "@ryco/client-runtime/state/session";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useLazyComponentReady, usePreloadWhenIdle } from "../../lib/preloadableLazy";
import { notifySurfaceLoadFailure } from "../ui/surfaceLoadFailure";
import { LazyHtmlRenderMessageConfirmation } from "./chatViewLazySurfaces";
import {
  answerHtmlRenderMessage,
  registerHtmlRenderMessageSender,
  useHtmlRenderMessageConfirmation,
  type HtmlRenderMessageSender,
} from "./htmlRenderMessages";

/** Loads the confirmation once a page asks. When it cannot load, the page hears a cancel: nothing goes out unseen. */
function HtmlRenderMessageGate(props: {
  readonly threadKey: string | null;
  readonly sender: HtmlRenderMessageSender;
}) {
  const { open, request } = useHtmlRenderMessageConfirmation(props.threadKey, props.sender);
  usePreloadWhenIdle(LazyHtmlRenderMessageConfirmation, true);
  const ready = useLazyComponentReady(LazyHtmlRenderMessageConfirmation, open, {
    onLoadError: (error) => {
      if (request !== null) answerHtmlRenderMessage(request.id, "cancel");
      notifySurfaceLoadFailure("message confirmation", error, () => {
        void LazyHtmlRenderMessageConfirmation.preload();
      });
    },
  });
  return ready ? (
    <LazyHtmlRenderMessageConfirmation threadKey={props.threadKey} sender={props.sender} />
  ) : null;
}

/**
 * Lets the pages of the thread a ChatView shows send the reader's answers:
 * registers how the thread takes them, for as long as the view shows it, and
 * returns the confirmation to render. `send` null (a draft, a thread that
 * cannot take messages) registers nothing, so pages hear the thread is not
 * open.
 */
export function useHtmlRenderMessages(
  threadKey: string | null,
  send: HtmlRenderMessageSender | null,
): ReactNode {
  const latest = useRef(send);
  useLayoutEffect(() => {
    latest.current = send;
  });
  // One sender for the view's lifetime: the registry knows the view by it.
  const [sender] = useState<HtmlRenderMessageSender>(
    () => (text: string) =>
      latest.current === null
        ? Promise.reject(new Error(HTML_RENDER_MESSAGE_REFUSALS.notReady))
        : latest.current(text),
  );
  const canSend = send !== null;
  useEffect(() => {
    if (threadKey === null || !canSend) return;
    return registerHtmlRenderMessageSender(threadKey, sender);
  }, [threadKey, canSend, sender]);
  return <HtmlRenderMessageGate threadKey={threadKey} sender={sender} />;
}
