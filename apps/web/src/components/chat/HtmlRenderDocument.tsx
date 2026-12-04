import { createHtmlRenderMessageGate } from "@ryco/client-runtime/state/session";
import {
  htmlRenderResult,
  htmlRenderThemeMessage,
  htmlRenderThemeWindowName,
  isHtmlRenderEscape,
  readHtmlRenderContentHeight,
  readHtmlRenderContentWidth,
  readHtmlRenderLinkRequest,
  readHtmlRenderMessageRequest,
  readHtmlRenderPointerInside,
  readHtmlRenderZoomRequest,
  type HtmlRenderTheme,
  type HtmlRenderZoomRequest,
} from "@ryco/shared/htmlRender";
import {
  HTML_RENDER_FRAME_FILE,
  htmlRenderFrameDocumentMessage,
  isHtmlRenderFrameReady,
} from "@ryco/shared/htmlRenderFrame";
import type { HtmlRenderContentWidth } from "@ryco/shared/htmlRenderZoom";
import {
  memo,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { cn } from "~/lib/utils";
import { useHtmlRenderTheme } from "~/themes/htmlRenderTheme";
import { createHtmlRenderFrameFocus, type HtmlRenderPageMessageSender } from "./htmlRenderMessages";

/**
 * The frame document every page runs in, on the app's own origin: it carries
 * its own policy, where a srcdoc frame would inherit the app's (the hosted
 * Hub's refuses every script but its own). See `@ryco/shared/htmlRenderFrame`.
 */
const HTML_RENDER_FRAME_URL = `${import.meta.env.BASE_URL}${HTML_RENDER_FRAME_FILE}`;

// The page each frame was last handed, for tests: its document is out of reach.
const deliveredPages = new WeakMap<HTMLIFrameElement, string>();

/** The page a render frame was handed, once its frame document asked for it. */
export function readHtmlRenderFramePageForTests(
  frame: Element | null | undefined,
): string | undefined {
  return frame instanceof HTMLIFrameElement ? deliveredPages.get(frame) : undefined;
}

/** Posts a theme to the frame's running page. */
function postTheme(frame: HTMLIFrameElement, theme: HtmlRenderTheme) {
  frame.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
}

/**
 * An agent's HTML render in the app theme. The page runs in the static frame
 * document, which asks for it once loaded (and again whenever the page reloads
 * itself), in a sandbox without `allow-same-origin`, so its origin is opaque:
 * it cannot reach the app's session, storage or DOM, and the page is never at
 * a URL a reader could open. It reads its first theme from the frame's name
 * before first paint, then follows the theme messages posted to its bootstrap.
 */
export const HtmlRenderDocument = memo(function HtmlRenderDocument(props: {
  readonly html: string;
  readonly title: string;
  readonly className?: string;
  /** Receives the page's content height whenever it changes, so an inline frame can fit it. */
  readonly onContentHeight?: (height: number) => void;
  /**
   * Whether the reader's pointer is over the page. The page runs out of
   * process, so CSS :hover on the frame never matches; the page reports it.
   */
  readonly onPointerInside?: (inside: boolean) => void;
  /** The reader pressed Escape inside the page; its keys never reach the app. */
  readonly onEscape?: () => void;
  /**
   * Where the page's `ryco.send` goes once its request passed this frame's
   * checks: the confirmation, then the thread's queue. Absent where the page
   * may not send (a page handed over from another thread, the phone tier);
   * whether it is present must not change while the frame lives, since the
   * frame name tells the page.
   */
  readonly onSendMessage?: HtmlRenderPageMessageSender | undefined;
  /**
   * The page is shown where it can be zoomed: its zoom keys and pinches come
   * here instead of zooming the browser. Like `onSendMessage`, whether it is
   * present must not change while the frame lives (the frame name tells the page).
   */
  readonly onZoomRequest?: ((request: HtmlRenderZoomRequest) => void) | undefined;
  /** Receives the page's content width and the width it is laid out at, for fitting it. */
  readonly onContentWidth?: ((content: HtmlRenderContentWidth) => void) | undefined;
  /** Where and how large the frame sits (its zoom); merged over its own style. */
  readonly frameStyle?: CSSProperties | undefined;
}) {
  const theme = useHtmlRenderTheme();
  const frameRef = useRef<HTMLIFrameElement>(null);
  // A new page or name would reload the frame, so both keep their first value
  // for the frame's lifetime; later themes arrive as messages.
  const [initial] = useState(() => ({
    html: props.html,
    name: htmlRenderThemeWindowName(theme, {
      sendMessages: props.onSendMessage !== undefined,
      zoom: props.onZoomRequest !== undefined,
    }),
  }));
  const [loaded, setLoaded] = useState(false);
  // Whether the frame holds the page rather than the empty frame document,
  // whose own load must not show the frame (or count as the page reloading).
  const holdsPage = useRef(false);

  // The frame document asks for its page as it loads, before its `load`
  // event, so the listener is in from the commit that inserts the frame.
  useLayoutEffect(() => {
    const deliver = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (frame === null || event.source !== frame.contentWindow) return;
      if (!isHtmlRenderFrameReady(event.data)) return;
      // Its origin is opaque, so only "*" reaches it; the source check above
      // is what pins the message to this frame's own window.
      frame.contentWindow?.postMessage(htmlRenderFrameDocumentMessage(initial.html), "*");
      deliveredPages.set(frame, initial.html);
      holdsPage.current = true;
    };
    window.addEventListener("message", deliver);
    return () => window.removeEventListener("message", deliver);
  }, [initial.html]);

  // Runs once the page is in (covering a theme that changed while it loaded)
  // and on every later change.
  useEffect(() => {
    if (loaded && frameRef.current) postTheme(frameRef.current, theme);
  }, [loaded, theme]);

  // The page cannot open windows itself. It asks, and the link opens only
  // while this frame has focus and the reader has just used the app, so a page
  // cannot open links on load. Desktop sends `window.open` to the browser.
  useEffect(() => {
    const openLink = (event: MessageEvent) => {
      const frame = frameRef.current;
      const request = readHtmlRenderLinkRequest(event.data);
      if (
        request === undefined ||
        frame === null ||
        event.source !== frame.contentWindow ||
        document.activeElement !== frame ||
        navigator.userActivation?.isActive === false
      ) {
        return;
      }
      window.open(request.url, "_blank", "noopener,noreferrer");
      frame.contentWindow?.postMessage(htmlRenderResult(request.id), "*");
    };
    window.addEventListener("message", openLink);
    return () => window.removeEventListener("message", openLink);
  }, []);

  // A page's `ryco.send`. Only this frame's own window is heard, and only
  // while the reader is using it: the frame has focus in a focused, visible
  // app, it took that focus after the latest confirmation closed (the reader
  // clicked or tabbed into it; a confirmation hands focus back to the frame's
  // container, never the frame), and the app holds the user activation their
  // click or key press gave it, so a page cannot send on load, on a timer,
  // while the reader is elsewhere, or right after they answered a
  // confirmation. The gate allows one request at a time, one a second, and
  // none for a while after a cancel; the reader still confirms each one. The
  // listener outlives prop changes, so a re-render cannot reset the limits.
  const readSendMessage = useEffectEvent(() => props.onSendMessage);
  useEffect(() => {
    const focus = createHtmlRenderFrameFocus();
    const frameTookFocus = () => {
      if (frameRef.current !== null && document.activeElement === frameRef.current) {
        focus.focused();
      }
    };
    // The nearest focusable container of the frame: where its confirmation returns focus.
    const returnFocus = () =>
      frameRef.current?.parentElement?.closest<HTMLElement>("[tabindex]") ?? null;
    const gate = createHtmlRenderMessageGate({
      available: () => readSendMessage() !== undefined,
      takeGesture: () => {
        const frame = frameRef.current;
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
        const send = readSendMessage();
        return send === undefined ? Promise.reject(new Error()) : send(text, { returnFocus });
      },
      reply: (message) => frameRef.current?.contentWindow?.postMessage(message, "*"),
    });
    const sendMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (frame === null || event.source === null || event.source !== frame.contentWindow) return;
      const request = readHtmlRenderMessageRequest(event.data);
      if (request !== undefined) gate(request);
    };
    // Focus moving into the frame blurs this window with the frame active.
    window.addEventListener("blur", frameTookFocus);
    window.addEventListener("message", sendMessage);
    return () => {
      window.removeEventListener("blur", frameTookFocus);
      window.removeEventListener("message", sendMessage);
    };
  }, []);

  const { onContentHeight } = props;
  // A page posts its height once per change, so listen from the commit that
  // inserts the frame; a passive effect could miss a fast page's first post.
  // Its first report also shows it: the page is laid out by then, and `load`
  // can wait on a slow remote image or never fire at all.
  useLayoutEffect(() => {
    const resize = (event: MessageEvent) => {
      const height = readHtmlRenderContentHeight(event.data);
      if (height !== undefined && event.source === frameRef.current?.contentWindow) {
        setLoaded(true);
        onContentHeight?.(height);
      }
    };
    window.addEventListener("message", resize);
    return () => window.removeEventListener("message", resize);
  }, [onContentHeight]);

  // The frame name already told the page whether it may zoom. The handlers
  // follow the view's zoom, so the listener follows them.
  const { onZoomRequest, onContentWidth } = props;
  useEffect(() => {
    if (onZoomRequest === undefined && onContentWidth === undefined) return;
    const listen = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const request = onZoomRequest ? readHtmlRenderZoomRequest(event.data) : undefined;
      if (request !== undefined) {
        onZoomRequest?.(request);
        return;
      }
      const width = onContentWidth ? readHtmlRenderContentWidth(event.data) : undefined;
      if (width !== undefined) onContentWidth?.(width);
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [onContentWidth, onZoomRequest]);

  const { onEscape } = props;
  useEffect(() => {
    if (onEscape === undefined) return;
    const escape = (event: MessageEvent) => {
      if (isHtmlRenderEscape(event.data) && event.source === frameRef.current?.contentWindow) {
        onEscape();
      }
    };
    window.addEventListener("message", escape);
    return () => window.removeEventListener("message", escape);
  }, [onEscape]);

  const { onPointerInside } = props;
  useEffect(() => {
    if (onPointerInside === undefined) return;
    const pointer = (event: MessageEvent) => {
      const inside = readHtmlRenderPointerInside(event.data);
      if (inside !== undefined && event.source === frameRef.current?.contentWindow) {
        onPointerInside(inside);
      }
    };
    window.addEventListener("message", pointer);
    return () => window.removeEventListener("message", pointer);
  }, [onPointerInside]);

  return (
    <iframe
      ref={frameRef}
      src={HTML_RENDER_FRAME_URL}
      name={initial.name}
      title={props.title}
      // Never allow-same-origin, allow-popups, allow-modals or top navigation:
      // the opaque origin keeps the page out of the app.
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      onLoad={(event) => {
        // The empty frame document's load shows nothing yet.
        if (!holdsPage.current) return;
        // The first load hands over the theme from the effect. A page can
        // reload itself (a replay button, a meta refresh); its bootstrap
        // paints with the last theme it applied, kept in the frame's name, so
        // a later load only resyncs it (a theme change can race the reload).
        if (loaded) postTheme(event.currentTarget, theme);
        else setLoaded(true);
      }}
      // A frame whose color scheme differs from its document's paints an opaque
      // canvas, so the blank document a frame starts with would flash white in
      // dark mode. Once the page is in, its prefers-color-scheme follows the app.
      className={cn(
        "border-0 transition-opacity duration-(--app-motion-duration-pop) ease-(--app-motion-ease)",
        loaded ? "opacity-100" : "scheme-light opacity-0",
        props.className,
      )}
      style={
        loaded
          ? { ...props.frameStyle, colorScheme: theme.appearance }
          : (props.frameStyle ?? undefined)
      }
    />
  );
});
