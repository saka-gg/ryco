import type { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFrameHeight,
  type HtmlRenderMetadata,
} from "@ryco/shared/htmlRenderMetadata";
import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { preloadableLazy, useLazyComponentReady } from "~/lib/preloadableLazy";
import { LRUCache } from "~/lib/lruCache";
import { cn } from "~/lib/utils";
import type { ChatFileAttachment } from "../../types";
import { HtmlRenderSourceStatus } from "./HtmlRenderView";

// The page decoder and frame bridge are needed only when an inline page is
// actually in view. Keep the measured box synchronous, including on first use.
export const LazyHtmlRenderFramePage = preloadableLazy(() =>
  import("./HtmlRenderFramePage").then((module) => module.HtmlRenderFramePage),
);

// The height a page last reported at a width, so a row that scrolls back into
// view reserves the page's own height instead of the server's estimate.
const reportedHeights = new LRUCache<{ readonly width: number; readonly height: number }>(
  256,
  Number.POSITIVE_INFINITY,
);

export interface HtmlRenderFrameProps {
  readonly environmentId: EnvironmentId | undefined;
  readonly threadId: ThreadId | undefined;
  readonly messageId: MessageId | undefined;
  readonly attachment: ChatFileAttachment;
  readonly htmlRender: HtmlRenderMetadata;
  /**
   * The page may send the reader's answers to this thread
   * (`canHtmlRenderSendFromMessage`): its own agent published it. Off by
   * default, so a surface that shows other pages never lets them send.
   */
  readonly canSendMessages?: boolean;
}

/**
 * An agent's HTML render inline in the thread: the page itself on the thread's
 * own background, at the server's measured height for this width until the
 * page reports its own. Loading, deferral and failure hold the same box, so
 * nothing below it moves.
 */
export const HtmlRenderFrame = memo(function HtmlRenderFrame(props: HtmlRenderFrameProps) {
  const { attachment, htmlRender } = props;
  const { title } = htmlRender;
  const heightKey = `${props.environmentId}:${props.messageId}:${attachment.id}`;
  // The box measures its own width before first paint, so the reserved height
  // is already the one for this width.
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    setWidth(box.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  // Client fonts can wrap a page taller than the server measured it; a frame
  // left short would scroll inside the thread and take the reader's scroll.
  const [report, setReport] = useState<{ readonly height?: number; readonly count: number }>({
    count: 0,
  });
  const onContentHeight = useCallback(
    (height: number) => {
      setReport((current) => ({ height, count: current.count + 1 }));
      if (boxRef.current) {
        reportedHeights.set(heightKey, { width: boxRef.current.clientWidth, height }, 1);
      }
    },
    [heightKey],
  );
  const remembered = reportedHeights.get(heightKey);
  const contentHeight =
    report.height ??
    (remembered !== null && Math.round(remembered.width) === Math.round(width)
      ? remembered.height
      : undefined);
  const height = htmlRenderFrameHeight(htmlRender, width, contentHeight);

  const [retry, setRetry] = useState<(() => void) | null>(null);
  const ready = useLazyComponentReady(LazyHtmlRenderFramePage, true, {
    onLoadError: (_, tryAgain) => setRetry(() => tryAgain),
  });
  return (
    <div
      ref={boxRef}
      data-html-render-frame=""
      aria-busy={(!ready && !retry) || undefined}
      // Where a send confirmation returns focus: the page's container, not the page.
      tabIndex={-1}
      className={cn(
        "group/html-render relative w-full outline-none",
        // The page's first report snaps the box to its height; later changes
        // (the page growing, the column resizing) ease to the new height.
        report.count > 1 &&
          "overflow-hidden transition-[height] duration-(--app-motion-duration-stack) ease-(--app-motion-ease)",
      )}
      style={{ height }}
    >
      {ready ? (
        <LazyHtmlRenderFramePage {...props} boxRef={boxRef} onContentHeight={onContentHeight} />
      ) : (
        <HtmlRenderSourceStatus
          title={title}
          sizeBytes={attachment.sizeBytes}
          source={{
            html: undefined,
            loading: retry === null,
            failed: retry !== null,
            deferred: false,
            retry: () => {
              setRetry(null);
              retry?.();
            },
          }}
        />
      )}
    </div>
  );
});
