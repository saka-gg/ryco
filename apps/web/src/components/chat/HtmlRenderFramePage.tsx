import { Maximize2Icon } from "lucide-react";
import { memo, useState, type RefObject } from "react";

import { usePresentationTier } from "~/hooks/usePresentationTier";
import { cn } from "~/lib/utils";
import type { HtmlRenderFrameProps } from "./HtmlRenderFrame";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { preloadHtmlRenderDialog, useHtmlRenderOpener } from "./HtmlRenderDialog";
import { HtmlRenderDocument } from "./HtmlRenderDocument";
import { useHtmlRenderMessageSend } from "./htmlRenderMessages";
import { HtmlRenderSourceStatus } from "./HtmlRenderView";
import { useHtmlRenderSource } from "./useHtmlRenderSource";

export const HtmlRenderFramePage = memo(function HtmlRenderFramePage(
  props: HtmlRenderFrameProps & {
    readonly boxRef: RefObject<HTMLDivElement | null>;
    readonly onContentHeight: (height: number) => void;
  },
) {
  const { attachment, htmlRender, boxRef, onContentHeight } = props;
  const { title } = htmlRender;
  const source = useHtmlRenderSource({
    environmentId: props.environmentId,
    threadId: props.threadId,
    messageId: props.messageId,
    attachment,
  });
  const [pointerInside, setPointerInside] = useState(false);
  // The frozen phone tier gets no expand affordance; where the turn replied,
  // the reply's page card still opens the page full size.
  const canExpand = usePresentationTier() !== "phone";
  const canSendMessages = props.canSendMessages === true;
  const onSendMessage = useHtmlRenderMessageSend({
    environmentId: props.environmentId,
    threadId: props.threadId,
    title,
    enabled: canSendMessages,
  });
  const { open, dialog } = useHtmlRenderOpener();
  const html = source.html;

  return (
    <div className="size-full" aria-busy={source.loading || undefined}>
      {html !== undefined ? (
        <>
          <HtmlRenderDocument
            html={html}
            title={title}
            className="block size-full"
            onContentHeight={onContentHeight}
            onPointerInside={setPointerInside}
            onSendMessage={onSendMessage}
          />
          {canExpand && (
            <div
              className={cn(
                "absolute end-2 top-2 opacity-0 transition-opacity duration-(--app-motion-duration-chip) focus-within:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100",
                pointerInside && "opacity-100",
              )}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      aria-label="Open full size"
                      size="icon-xs"
                      variant="ghost"
                      // A plate of its own, so it reads over any page.
                      className="border-border bg-background/85 text-foreground/75 shadow-sm/10 backdrop-blur-sm hover:bg-background hover:text-foreground"
                      // The full-size view is its own chunk: fetch it as the reader reaches for it.
                      onPointerEnter={preloadHtmlRenderDialog}
                      onFocus={preloadHtmlRenderDialog}
                      onClick={() =>
                        open({
                          target: {
                            environmentId: props.environmentId,
                            threadId: props.threadId,
                            messageId: props.messageId,
                            attachment,
                            htmlRender,
                            canSendMessages,
                          },
                          origin: () => boxRef.current,
                        })
                      }
                    />
                  }
                >
                  <Maximize2Icon className="size-3.5" />
                </TooltipTrigger>
                <TooltipPopup side="left">Open full size</TooltipPopup>
              </Tooltip>
            </div>
          )}
        </>
      ) : (
        <HtmlRenderSourceStatus source={source} title={title} sizeBytes={attachment.sizeBytes} />
      )}
      {dialog}
    </div>
  );
});
