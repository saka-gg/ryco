import { createHtmlRenderMessageGate } from "@ryco/client-runtime/state/session";
import type { HtmlRenderMessageRequest } from "@ryco/shared/htmlRender";
import { HTML_RENDER_FRAME_FILE } from "@ryco/shared/htmlRenderFrame";

import { createHtmlRenderFrameFocus, type HtmlRenderPageMessageSender } from "./htmlRenderMessages";

/**
 * What every sandboxed page frame on web shares, whether it shows an agent's
 * HTML render (`HtmlRenderDocument`) or an MCP app (`McpAppDocument`).
 */

/**
 * The frame document every page runs in, on the app's own origin: it carries
 * its own policy, where a srcdoc frame would inherit the app's (the hosted
 * Hub's refuses every script but its own). See `@ryco/shared/htmlRenderFrame`.
 */
export const HTML_RENDER_FRAME_URL = `${import.meta.env.BASE_URL}${HTML_RENDER_FRAME_FILE}`;

/**
 * Never allow-same-origin, allow-popups, allow-modals or top navigation: the
 * opaque origin keeps the page out of the app's session, storage and DOM.
 */
export const HTML_RENDER_FRAME_SANDBOX = "allow-scripts allow-forms";

/**
 * Opens a link a framed page asked for, only while the frame has focus and
 * the reader has just used the app, so a page cannot open links on load or on
 * a timer. Desktop sends `window.open` to the browser. Returns whether it opened.
 */
export function openFramePageLink(frame: HTMLIFrameElement | null, url: string): boolean {
  if (
    frame === null ||
    document.activeElement !== frame ||
    navigator.userActivation?.isActive === false
  ) {
    return false;
  }
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}

/**
 * The gate for one frame's `ui/message` requests (a render's `ryco.send`, an
 * MCP app's message). A request is heard only while the reader is using the
 * page: the frame has focus in a focused, visible app, it took that focus
 * after the latest confirmation closed (the reader clicked or tabbed into it;
 * a confirmation hands focus back to the frame's container, never the
 * frame), and the app holds the user activation their click or key press gave
 * it, so a page cannot send on load, on a timer, while the reader is
 * elsewhere, or right after they answered a confirmation. The gate allows one
 * request at a time, one a second, and none for a while after a cancel; the
 * reader still confirms each one. Create it once per frame, so a re-render
 * cannot reset the limits.
 */
export function createFramePageMessageGate(options: {
  readonly frame: () => HTMLIFrameElement | null;
  /** Where an accepted request goes; undefined where the page may not send. */
  readonly sender: () => HtmlRenderPageMessageSender | undefined;
  /** Delivers the gate's reply (result or error) to the page. */
  readonly reply: (message: unknown) => void;
}): { readonly handle: (request: HtmlRenderMessageRequest) => void; readonly dispose: () => void } {
  const focus = createHtmlRenderFrameFocus();
  const frameTookFocus = () => {
    const frame = options.frame();
    if (frame !== null && document.activeElement === frame) focus.focused();
  };
  // The nearest focusable container of the frame: where its confirmation returns focus.
  const returnFocus = () =>
    options.frame()?.parentElement?.closest<HTMLElement>("[tabindex]") ?? null;
  const gate = createHtmlRenderMessageGate({
    available: () => options.sender() !== undefined,
    takeGesture: () => {
      const frame = options.frame();
      return (
        frame !== null &&
        document.activeElement === frame &&
        focus.regained() &&
        document.hasFocus() &&
        document.visibilityState === "visible" &&
        navigator.userActivation?.isActive === true
      );
    },
    deliver: (text) => {
      const send = options.sender();
      return send === undefined ? Promise.reject(new Error()) : send(text, { returnFocus });
    },
    reply: options.reply,
  });
  // Focus moving into the frame blurs this window with the frame active.
  window.addEventListener("blur", frameTookFocus);
  return {
    handle: gate,
    dispose: () => window.removeEventListener("blur", frameTookFocus),
  };
}
