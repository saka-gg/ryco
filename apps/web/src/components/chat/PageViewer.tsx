// FILE: PageViewer.tsx
// Purpose: A page an agent published, over the chat it belongs to: it grows out of its card,
//          shows the page's earlier versions, and hands the page to the composer to change it.
// Layer: Web chat surface (lazy)
// Exports: PageViewer

import {
  canHtmlRenderSendFromMessage,
  readHtmlRenderAttachment,
} from "@ryco/client-runtime/state/session";
import { PanelRightIcon, XIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { cn } from "~/lib/utils";
import { hasNoShortcutModifiers } from "../../keybindings";
import { useGrowingView } from "../../lib/growFrom";
import type { ChatMessage } from "../../types";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { HtmlRenderOpenRequest, HtmlRenderTarget } from "./HtmlRenderDialog";
import { HtmlRenderFullView } from "./HtmlRenderFullView";
import { useHtmlRenderMessageSend } from "./htmlRenderMessages";
import { usePaneEffect } from "./PaneFocus";
import { useHtmlRenderSource } from "./useHtmlRenderSource";
import {
  VIEWER_ICON_BUTTON_CLASS_NAME,
  VIEWER_ICON_CLASS_NAME,
  VIEWER_TEXT_BUTTON_CLASS_NAME,
} from "./viewerBar";

export interface PageViewerProps {
  readonly request: HtmlRenderOpenRequest;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly onClose: () => void;
  /** Puts the page in the composer; absent while the chat takes no message. */
  readonly onAskForChange?: ((target: HtmlRenderTarget) => void) | undefined;
  /** Shows the page beside the chat instead. */
  readonly onOpenBeside?: ((target: HtmlRenderTarget) => void) | undefined;
}

/** The thread's pages of the opened one's title, oldest first. */
function pageVersions(
  messages: ReadonlyArray<ChatMessage>,
  opened: HtmlRenderTarget,
): ReadonlyArray<HtmlRenderTarget> {
  const versions: HtmlRenderTarget[] = [];
  for (const message of messages) {
    for (const attachment of message.attachments ?? []) {
      const render = readHtmlRenderAttachment(attachment);
      if (render?.htmlRender.title !== opened.htmlRender.title) continue;
      versions.push({
        environmentId: opened.environmentId,
        threadId: opened.threadId,
        messageId: message.id,
        attachment: render.attachment,
        htmlRender: render.htmlRender,
        canSendMessages: canHtmlRenderSendFromMessage(message, render.attachment),
      });
    }
  }
  return versions.some((version) => version.attachment.id === opened.attachment.id)
    ? versions
    : [opened];
}

export function PageViewer(props: PageViewerProps) {
  const { request, onAskForChange, onOpenBeside } = props;
  // Where the card was when it was pressed: its row can scroll out of the list behind the page.
  const [origin] = useState(() => request.origin?.() ?? null);
  const [viewRef, close] = useGrowingView(origin, props.onClose);
  const versions = useMemo(
    () => pageVersions(props.messages, request.target),
    [props.messages, request.target],
  );
  const [shownId, setShownId] = useState(request.target.attachment.id);
  const shown = versions.find((version) => version.attachment.id === shownId) ?? request.target;
  const { title } = shown.htmlRender;

  usePaneEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !hasNoShortcutModifiers(event) || event.defaultPrevented)
        return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close]);

  return (
    <div
      ref={viewRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-page-viewer="true"
      className="absolute inset-0 z-50 flex flex-col overflow-hidden bg-background pt-[var(--chat-header-clearance,0px)] outline-none [-webkit-app-region:no-drag]"
    >
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border pr-2 pl-4 text-[13px]">
        <span className="min-w-0 truncate">{title}</span>
        {versions.length > 1 ? (
          <div
            role="group"
            aria-label="Version"
            className="ml-2 flex min-w-0 shrink-0 overflow-x-auto rounded-[9px] bg-muted p-0.5"
          >
            {versions.map((version, index) => {
              const pressed = version.attachment.id === shown.attachment.id;
              return (
                <button
                  key={version.attachment.id}
                  type="button"
                  aria-pressed={pressed}
                  onClick={() => setShownId(version.attachment.id)}
                  className={cn(
                    "h-[26px] shrink-0 rounded-[7px] px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset",
                    pressed ? "bg-background text-foreground" : "text-muted-foreground",
                  )}
                >
                  Version {index + 1}
                </button>
              );
            })}
          </div>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {onAskForChange ? (
            <Button
              size="sm"
              variant="ghost"
              className={VIEWER_TEXT_BUTTON_CLASS_NAME}
              onClick={() => {
                close();
                onAskForChange(shown);
              }}
            >
              Ask for a change
            </Button>
          ) : null}
          {onOpenBeside ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className={VIEWER_ICON_BUTTON_CLASS_NAME}
                    aria-label="Open beside the chat"
                    onClick={() => {
                      props.onClose();
                      onOpenBeside(shown);
                    }}
                  />
                }
              >
                <PanelRightIcon className={VIEWER_ICON_CLASS_NAME} />
              </TooltipTrigger>
              <TooltipPopup side="bottom">Open beside the chat</TooltipPopup>
            </Tooltip>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            className={VIEWER_ICON_BUTTON_CLASS_NAME}
            aria-label="Close page"
            onClick={close}
          >
            <XIcon className={VIEWER_ICON_CLASS_NAME} />
          </Button>
        </div>
      </div>
      <PageDocument
        // Another version is another document; never reuse the frame.
        key={shown.attachment.id}
        target={shown}
        onEscape={close}
      />
    </div>
  );
}

function PageDocument(props: { readonly target: HtmlRenderTarget; readonly onEscape: () => void }) {
  const { target } = props;
  // A page already shown inline comes from memory.
  const source = useHtmlRenderSource(target);
  const onSendMessage = useHtmlRenderMessageSend({
    environmentId: target.environmentId,
    threadId: target.threadId,
    title: target.htmlRender.title,
    enabled: target.canSendMessages === true,
  });
  return (
    <HtmlRenderFullView
      source={source}
      title={target.htmlRender.title}
      sizeBytes={target.attachment.sizeBytes}
      showSource={false}
      onEscape={props.onEscape}
      onSendMessage={onSendMessage}
      className="px-4 pt-3"
    />
  );
}
