import { canHtmlRenderSendFromMessage } from "@ryco/client-runtime/state/session";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import {
  HTML_RENDER_THUMBNAIL_MAX_HEIGHT,
  HTML_RENDER_THUMBNAIL_WIDTH,
  htmlRenderThumbnail,
} from "@ryco/shared/htmlRenderMetadata";
import type { ThemeAppearance } from "@ryco/shared/themePalettes";
import { AppWindowIcon, ArrowUpRightIcon } from "lucide-react";
import { memo, useRef } from "react";

import { cn } from "~/lib/utils";
import { useHtmlRenderOpener, type HtmlRenderTarget } from "./HtmlRenderDialog";
import type { TimelineTurnHtmlRender } from "./MessagesTimeline.logic";

// The stored thumbnail's proportions (the top of the page), at card size.
const CARD_THUMBNAIL_WIDTH = 72;
const CARD_THUMBNAIL_HEIGHT = Math.round(
  (CARD_THUMBNAIL_WIDTH * HTML_RENDER_THUMBNAIL_MAX_HEIGHT) / HTML_RENDER_THUMBNAIL_WIDTH,
);

function HtmlRenderCard(props: {
  readonly target: HtmlRenderTarget;
  readonly appearance: ThemeAppearance;
  readonly onOpen: (target: HtmlRenderTarget, origin: () => HTMLElement | null) => void;
}) {
  const { target } = props;
  const { title } = target.htmlRender;
  // Only data URLs the shared reader validated ever reach `src`.
  const thumbnail = htmlRenderThumbnail(target.htmlRender, props.appearance);
  const cardRef = useRef<HTMLButtonElement>(null);
  return (
    <button
      ref={cardRef}
      type="button"
      aria-label={`Open ${title}`}
      data-html-render-card=""
      className="group/html-render-card flex w-full min-w-0 max-w-72 items-center gap-2.5 rounded-[0.65rem] border border-border/70 bg-muted/25 p-1.5 pe-3 text-left transition-[background-color,border-color] duration-(--app-motion-duration-chip) ease-(--app-motion-ease) hover:border-border hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      onClick={() => props.onOpen(target, () => cardRef.current)}
    >
      {/* A ring rather than a border, so the thumbnail fills its declared size. */}
      <span
        className="flex shrink-0 items-center justify-center overflow-hidden rounded-[0.45rem] bg-background ring-1 ring-border/50"
        style={{ width: CARD_THUMBNAIL_WIDTH, height: CARD_THUMBNAIL_HEIGHT }}
      >
        {thumbnail ? (
          // Anchored at the page's top left, where it starts: a page shorter
          // or wider than the card is cut on the right, never on the left.
          <img
            src={thumbnail}
            alt=""
            width={CARD_THUMBNAIL_WIDTH}
            height={CARD_THUMBNAIL_HEIGHT}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="size-full object-cover object-left-top"
          />
        ) : (
          <AppWindowIcon aria-hidden className="size-4 text-muted-foreground/55" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] text-foreground/92">{title}</span>
        <span className="flex items-center gap-0.5 text-[12px] text-muted-foreground transition-colors duration-(--app-motion-duration-chip) ease-(--app-motion-ease) group-hover/html-render-card:text-foreground">
          Open
          <ArrowUpRightIcon aria-hidden className="size-3" />
        </span>
      </span>
    </button>
  );
}

/** A page at a size its content reads at, the way it starts. */
function PageCard(props: {
  readonly target: HtmlRenderTarget;
  readonly version: number;
  readonly appearance: ThemeAppearance;
  readonly entering: boolean;
  readonly onOpen: (target: HtmlRenderTarget, origin: () => HTMLElement | null) => void;
}) {
  const { target, version } = props;
  const { title } = target.htmlRender;
  const thumbnail = htmlRenderThumbnail(target.htmlRender, props.appearance);
  const cardRef = useRef<HTMLButtonElement>(null);
  return (
    <button
      ref={cardRef}
      type="button"
      aria-label={version > 1 ? `Open ${title}, version ${version}` : `Open ${title}`}
      data-html-render-card="page"
      className={cn(
        "group/page-card block w-[340px] max-w-full overflow-hidden rounded-[14px] text-left ring-1 ring-foreground/13 outline-none transition-shadow duration-200 hover:ring-foreground/34 focus-visible:ring-2 focus-visible:ring-ring/70",
        props.entering && "timeline-rise",
      )}
      onClick={() => props.onOpen(target, () => cardRef.current)}
    >
      <span className="grid h-[204px] place-items-center overflow-hidden bg-background">
        {thumbnail ? (
          <img
            src={thumbnail}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            className="size-full object-cover object-left-top"
          />
        ) : (
          <AppWindowIcon aria-hidden className="size-6 text-muted-foreground/55" />
        )}
      </span>
      <span className="flex h-[42px] items-center gap-2 border-t border-border px-3 text-[13px]">
        <AppWindowIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{title}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground transition-colors group-hover/page-card:text-foreground">
          {version > 1 ? `Version ${version}` : "Open"}
        </span>
      </span>
    </button>
  );
}

/**
 * The pages a turn published, listed again at the end of its reply: a small
 * thumbnail in the reader's appearance, the title, and Open, which shows the
 * page full size (the workspace panel's page tab, else a dialog).
 */
export const HtmlRenderCards = memo(function HtmlRenderCards(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | undefined;
  readonly renders: ReadonlyArray<TimelineTurnHtmlRender>;
  readonly appearance: ThemeAppearance;
  /** Each page at reading size, instead of a line with a thumbnail. */
  readonly large?: boolean;
  /** The turn finished just now: its pages rise in. */
  readonly entering?: boolean;
  /**
   * The pages are on the thread's own agent's messages (a turn's pages), so
   * each may send the reader's answers unless it was handed over
   * (`canHtmlRenderSendFromMessage`).
   */
  readonly onAgentMessages?: boolean;
}) {
  const { open, openFromCard, dialog } = useHtmlRenderOpener();
  if (props.renders.length === 0) return null;
  return (
    <div
      data-html-render-cards=""
      // The page cards' rings are drawn outside their box.
      className={cn("mb-1 flex flex-wrap gap-2", props.large ? "mt-3 p-px" : "mt-2")}
    >
      {props.renders.map((render) => {
        const key = `${render.messageId}:${render.attachment.id}`;
        const target: HtmlRenderTarget = {
          environmentId: props.environmentId,
          threadId: props.threadId,
          messageId: render.messageId,
          attachment: render.attachment,
          htmlRender: render.htmlRender,
          canSendMessages:
            props.onAgentMessages === true &&
            canHtmlRenderSendFromMessage({ role: "assistant" }, render.attachment),
        };
        return props.large ? (
          <PageCard
            key={key}
            target={target}
            version={render.version}
            entering={props.entering === true}
            appearance={props.appearance}
            onOpen={(opened, origin) => openFromCard({ target: opened, origin })}
          />
        ) : (
          <HtmlRenderCard
            key={key}
            target={target}
            appearance={props.appearance}
            onOpen={(opened, origin) => open({ target: opened, origin })}
          />
        );
      })}
      {dialog}
    </div>
  );
});
