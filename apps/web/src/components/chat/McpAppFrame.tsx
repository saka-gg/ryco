import {
  type ChatMcpAppMetadata,
  type EnvironmentId,
  type MessageId,
  McpAppSnapshotDocument,
  type ThreadId,
  WS_METHODS,
} from "@ryco/contracts";
import type { McpAppServerRequest } from "@ryco/contracts/mcp-app-rpc";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderError,
  htmlRenderResult,
} from "@ryco/shared/htmlRender";
import {
  htmlRenderFrameDocumentMessage,
  isHtmlRenderFrameReady,
} from "@ryco/shared/htmlRenderFrame";
import {
  clampMcpAppHeight,
  isMcpAppDocumentMessage,
  MCP_APP_DEFAULT_HEIGHT,
  MCP_APP_MAX_HEIGHT,
  mcpAppHostStyles,
  prepareMcpAppDocument,
} from "@ryco/shared/mcpApp";
import type { HtmlRenderTheme } from "@ryco/shared/htmlRender";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AppWindowIcon, RotateCcwIcon } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { APP_VERSION } from "~/branding";
import { isElectron } from "~/env";
import { requireEnvironmentConnection } from "~/environments/runtime/service";
import { useHostedRpcCapability } from "~/hostedHub/capabilities";
import { LRUCache } from "~/lib/lruCache";
import { cn } from "~/lib/utils";
import { useHtmlRenderTheme } from "~/themes/htmlRenderTheme";
import { Button } from "../ui/button";
import {
  createFramePageMessageGate,
  HTML_RENDER_FRAME_SANDBOX,
  HTML_RENDER_FRAME_URL,
  openFramePageLink,
} from "./htmlRenderFrameHost";
import { useHtmlRenderMessageSend } from "./htmlRenderMessages";
import { HtmlRenderSourceStatus } from "./HtmlRenderView";
import { createMcpAppBridge, type McpAppBridge, type McpAppHostContext } from "./mcpAppBridge";
import type { McpAppAttachment } from "./mcpApp.logic";
import { useHtmlRenderSource } from "./useHtmlRenderSource";

/** How long the app's document has to confirm it is still the frame's before a message is dropped. */
const DOCUMENT_CHECK_TIMEOUT_MS = 2_000;

// The height an app last reported, so a row scrolled back into view keeps it.
const reportedHeights = new LRUCache<number>(256, Number.POSITIVE_INFINITY);

const decodeSnapshot = Schema.decodeUnknownOption(Schema.fromJsonString(McpAppSnapshotDocument));

function mcpAppTitle(app: ChatMcpAppMetadata): string {
  return `${app.tool} (${app.server})`;
}

function mcpAppHostContext(theme: HtmlRenderTheme, width: number): McpAppHostContext {
  const media = (query: string) =>
    typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  return {
    theme: theme.appearance,
    styles: mcpAppHostStyles(theme),
    displayMode: "inline",
    availableDisplayModes: ["inline"],
    containerDimensions: { width: Math.round(width), maxHeight: MCP_APP_MAX_HEIGHT },
    locale: navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    userAgent: "Ryco",
    platform: isElectron ? "desktop" : "web",
    deviceCapabilities: { touch: media("(pointer: coarse)"), hover: media("(hover: hover)") },
  };
}

/**
 * Sends an app's requests of its own server to the node (`mcpApp.call`). Each gets a fresh call
 * id, so the node runs it once even when the connection replays it after a reconnect. Aborting
 * (the app cancelled it, or the frame went away) withdraws the request and tells the node to
 * cancel the call, which withdraws an approval it waits for.
 */
function mcpAppServerRequester(target: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly attachmentId: string;
}) {
  return {
    request: async (request: McpAppServerRequest, signal: AbortSignal) => {
      const { client } = requireEnvironmentConnection(target.environmentId);
      const callId = crypto.randomUUID();
      const onAbort = () => {
        void client.mcpApp.cancel({ threadId: target.threadId, callIds: [callId] }).catch(() => {});
      };
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        const { result } = await client.mcpApp.call(
          {
            threadId: target.threadId,
            messageId: target.messageId,
            attachmentId: target.attachmentId,
            callId,
            request,
          },
          { signal },
        );
        return result;
      } catch (cause) {
        throw new Error(mcpAppCallErrorMessage(cause), { cause });
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
  };
}

/** The node's words for a failed call, for the app; nothing else of the error reaches it. */
function mcpAppCallErrorMessage(cause: unknown): string {
  if (typeof cause === "object" && cause !== null) {
    const record = cause as { readonly _tag?: unknown; readonly message?: unknown };
    if (record._tag === "McpAppCallError" && typeof record.message === "string") {
      return record.message;
    }
  }
  return "The call could not reach the node.";
}

/**
 * An MCP app (SEP-1865) a tool call returned, inline in the thread. Its
 * snapshot (the `ui://` document with the call's input and result) is read
 * over the environment's authorized attachment transport like any other
 * attachment. A caption names the server and tool, so the app always reads as
 * third-party content inside the thread and never as Ryco's own interface.
 */
const McpAppFrame = memo(function McpAppFrame(props: {
  readonly environmentId: EnvironmentId | undefined;
  readonly threadId: ThreadId | undefined;
  readonly messageId: MessageId | undefined;
  readonly attachment: McpAppAttachment;
  /** The app may ask to post the reader's message to this thread (each one confirmed). */
  readonly canSendMessages?: boolean;
  /**
   * The app may call its own MCP server's tools and read its `ui://` resources, through the
   * node and under the thread's access mode (docs/mcp-apps.md).
   */
  readonly canCallServer?: boolean;
}) {
  const { attachment } = props;
  const app = attachment.mcpApp;
  const title = mcpAppTitle(app);
  const heightKey = `${props.environmentId}:${props.messageId}:${attachment.id}`;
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
  const [reported, setReported] = useState<number | undefined>(undefined);
  const onContentHeight = useCallback(
    (height: number) => {
      setReported(height);
      reportedHeights.set(heightKey, height, 1);
    },
    [heightKey],
  );
  const remembered = reportedHeights.get(heightKey);
  const height = clampMcpAppHeight(reported ?? remembered ?? MCP_APP_DEFAULT_HEIGHT);

  const source = useHtmlRenderSource({
    environmentId: props.environmentId,
    threadId: props.threadId,
    messageId: props.messageId,
    attachment,
    format: "text",
  });
  const snapshot = useMemo(
    () => (source.html === undefined ? undefined : decodeSnapshot(source.html)),
    [source.html],
  );
  // A new mount of the app's document: after it stopped, the reader can start it again.
  const [generation, setGeneration] = useState(0);
  const [stopped, setStopped] = useState(false);
  const onStopped = useCallback(() => setStopped(true), []);
  const bordered = app.prefersBorder !== false;
  const callCapability = useHostedRpcCapability(WS_METHODS.mcpAppCall, props.environmentId ?? null);
  const canCallServer =
    props.canCallServer === true &&
    callCapability.allowed &&
    props.environmentId !== undefined &&
    props.threadId !== undefined &&
    props.messageId !== undefined;

  return (
    <div data-mcp-app-frame="" className="flex w-full flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <AppWindowIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">
          App from <span className="font-medium text-foreground/80">{app.server}</span> · {app.tool}
        </span>
      </div>
      <div
        ref={boxRef}
        aria-busy={source.loading || undefined}
        // Where a send confirmation returns focus: the app's container, not the app.
        tabIndex={-1}
        className={cn(
          "relative w-full overflow-hidden outline-none",
          bordered && "rounded-lg border border-border/80 bg-card",
        )}
        style={{ height }}
      >
        {snapshot === undefined ? (
          <HtmlRenderSourceStatus source={source} title={title} sizeBytes={attachment.sizeBytes} />
        ) : Option.isNone(snapshot) ? (
          <div
            role="status"
            className="flex size-full items-center justify-center text-xs text-muted-foreground"
          >
            This app could not be shown.
          </div>
        ) : stopped ? (
          <div
            role="status"
            className="flex size-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground"
          >
            <span>The app left its page and was stopped.</span>
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setStopped(false);
                setGeneration((current) => current + 1);
              }}
            >
              <RotateCcwIcon className="size-3.5" />
              Reload app
            </Button>
          </div>
        ) : (
          <McpAppDocument
            key={generation}
            environmentId={props.environmentId}
            threadId={props.threadId}
            messageId={props.messageId}
            attachmentId={attachment.id}
            canCallServer={canCallServer}
            snapshot={snapshot.value}
            app={app}
            title={title}
            width={width}
            canSendMessages={props.canSendMessages === true}
            onContentHeight={onContentHeight}
            onStopped={onStopped}
          />
        )}
      </div>
    </div>
  );
});

/**
 * The app's frame and the host end of its bridge. The frame is the same
 * static, opaque-origin frame document as an HTML render's; it is handed the
 * app's document exactly once. Another `sandbox-proxy-ready` from the frame
 * means the app reloaded or navigated away (the frame document loaded again),
 * and a closed port means its document went: either stops the app.
 *
 * Only messages from this frame's own window are considered, and each one only
 * after the app's document confirmed over its private port that it is still
 * the frame's (`prepareMcpAppDocument`), in the order they arrived. Everything
 * the host sends goes over that port, so a document the frame navigated to
 * never hears the app's tool input or result.
 */
function McpAppDocument(props: {
  readonly environmentId: EnvironmentId | undefined;
  readonly threadId: ThreadId | undefined;
  readonly messageId: MessageId | undefined;
  readonly attachmentId: string;
  readonly canCallServer: boolean;
  readonly snapshot: McpAppSnapshotDocument;
  readonly app: ChatMcpAppMetadata;
  readonly title: string;
  readonly width: number;
  readonly canSendMessages: boolean;
  readonly onContentHeight: (height: number) => void;
  readonly onStopped: () => void;
}) {
  const theme = useHtmlRenderTheme();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const bridgeRef = useRef<McpAppBridge | null>(null);
  const deliveredRef = useRef(false);
  const [loaded, setLoaded] = useState(false);
  // Fixed for the frame's lifetime: a new document would need a new frame. The bridge binds
  // once per frame with the props as they were at mount.
  const [initial] = useState(() => {
    const proof = crypto.randomUUID();
    return {
      snapshot: props.snapshot,
      app: props.app,
      canSendMessages: props.canSendMessages,
      server:
        props.canCallServer &&
        props.environmentId !== undefined &&
        props.threadId !== undefined &&
        props.messageId !== undefined
          ? mcpAppServerRequester({
              environmentId: props.environmentId,
              threadId: props.threadId,
              messageId: props.messageId,
              attachmentId: props.attachmentId,
            })
          : undefined,
      proof,
      html: prepareMcpAppDocument(props.snapshot.html, {
        csp: props.app.csp,
        proof,
        appearance: theme.appearance,
      }),
    };
  });
  const onSendMessage = useHtmlRenderMessageSend({
    environmentId: props.environmentId,
    threadId: props.threadId,
    title: props.title,
    enabled: props.canSendMessages,
  });
  const readSender = useEffectEvent(() => onSendMessage);
  const readHostContext = useEffectEvent(() => mcpAppHostContext(theme, props.width));
  const reportHeight = useEffectEvent((height: number) => {
    setLoaded(true);
    props.onContentHeight(height);
  });
  const reportStopped = useEffectEvent(() => props.onStopped());

  // The frame document asks for the app as it loads, before its `load`
  // event, so the listener is in from the commit that inserts the frame. It
  // binds once per frame (the frame is remounted for a new document), so its
  // props are read as they were at mount (`initial`).
  useLayoutEffect(() => {
    const { snapshot, app } = initial;
    let port: MessagePort | null = null;
    let stopped = false;
    let checks = 0;
    let queue: Promise<void> = Promise.resolve();
    const pending = new Map<number, (alive: boolean) => void>();
    const frame = () => frameRef.current;
    const sendToApp = (message: unknown) =>
      port?.postMessage({ message, origin: window.location.origin });
    const release = () => {
      stopped = true;
      for (const resolve of pending.values()) resolve(false);
      pending.clear();
      port?.close();
      port = null;
    };
    const stop = () => {
      if (stopped) return;
      release();
      reportStopped();
    };
    const gate = createFramePageMessageGate({
      frame,
      sender: () => readSender(),
      reply: sendToApp,
    });
    const bridge = createMcpAppBridge({
      snapshot,
      toolCallId: app.toolCallId,
      csp: app.csp,
      hostVersion: APP_VERSION,
      hostContext: () => readHostContext(),
      canSendMessages: initial.canSendMessages,
      send: sendToApp,
      onContentHeight: (height) => reportHeight(height),
      onOpenLink: (request) =>
        sendToApp(
          openFramePageLink(frame(), request.url)
            ? htmlRenderResult(request.id)
            : htmlRenderError(request.id, "Links open only from a click in the app."),
        ),
      onMessage: gate.handle,
      ...(initial.server === undefined ? {} : { server: initial.server }),
    });
    bridgeRef.current = bridge;
    // Whether the app's original document is still the frame's, asked over its port.
    const confirm = () =>
      new Promise<boolean>((resolve) => {
        if (port === null || stopped) return resolve(false);
        checks += 1;
        const id = checks;
        pending.set(id, resolve);
        port.postMessage({ alive: id });
        setTimeout(() => {
          if (pending.delete(id)) resolve(false);
        }, DOCUMENT_CHECK_TIMEOUT_MS);
      });
    const listen = (event: MessageEvent) => {
      const current = frame();
      if (current === null || event.source === null || event.source !== current.contentWindow) {
        return;
      }
      if (stopped) return;
      if (isHtmlRenderFrameReady(event.data)) {
        // The frame document loaded again: the app reloaded or left its page.
        if (deliveredRef.current) return stop();
        deliveredRef.current = true;
        // Its origin is opaque, so only "*" reaches it; the source check above
        // is what pins the message to this frame's own window.
        current.contentWindow?.postMessage(htmlRenderFrameDocumentMessage(initial.html), "*");
        return;
      }
      if (isMcpAppDocumentMessage(event.data, initial.proof)) {
        const [received] = event.ports;
        if (port !== null || received === undefined) return;
        port = received;
        received.addEventListener("message", (portEvent: MessageEvent) => {
          const data: unknown = portEvent.data;
          if (typeof data !== "object" || data === null) return;
          if ("closed" in data) return stop();
          const alive = (data as { readonly alive?: unknown }).alive;
          if (typeof alive !== "number") return;
          const resolve = pending.get(alive);
          if (resolve === undefined) return;
          pending.delete(alive);
          resolve(true);
        });
        received.start();
        return;
      }
      if (port === null) return;
      const data: unknown = event.data;
      queue = queue.then(confirm).then((alive) => {
        if (alive && !stopped) bridge.receive(data);
      });
    };
    window.addEventListener("message", listen);
    return () => {
      window.removeEventListener("message", listen);
      bridge.teardown("The app was closed.");
      bridgeRef.current = null;
      gate.dispose();
      release();
    };
  }, [initial]);

  // A later theme or column width reaches an initialized app as a context change.
  const { appearance } = theme;
  const width = Math.round(props.width);
  const firstContext = useRef(true);
  useEffect(() => {
    if (firstContext.current) {
      firstContext.current = false;
      return;
    }
    bridgeRef.current?.hostContextChanged({
      theme: appearance,
      styles: mcpAppHostStyles(theme),
    });
  }, [appearance, theme]);
  const firstWidth = useRef(true);
  useEffect(() => {
    if (firstWidth.current) {
      firstWidth.current = false;
      return;
    }
    bridgeRef.current?.hostContextChanged({
      containerDimensions: { width, maxHeight: MCP_APP_MAX_HEIGHT },
    });
  }, [width]);

  return (
    <iframe
      ref={frameRef}
      src={HTML_RENDER_FRAME_URL}
      title={props.title}
      sandbox={HTML_RENDER_FRAME_SANDBOX}
      // No device permissions are delegated, whatever the app's resource asks for.
      allow=""
      referrerPolicy="no-referrer"
      onLoad={() => {
        if (deliveredRef.current) setLoaded(true);
      }}
      // A frame whose color scheme differs from its document's paints an opaque
      // canvas, so the blank document a frame starts with would flash white in
      // dark mode. Once the app is in, the frame follows the app's theme.
      className={cn(
        "block size-full border-0 transition-opacity duration-(--app-motion-duration-pop) ease-(--app-motion-ease)",
        loaded ? "opacity-100" : "scheme-light opacity-0",
      )}
      style={loaded ? { colorScheme: appearance } : undefined}
    />
  );
}

export default McpAppFrame;
