import type { ChatMcpAppCsp, McpAppSnapshotDocument } from "@ryco/contracts";
import {
  htmlRenderError,
  readHtmlRenderContentHeight,
  readHtmlRenderLinkRequest,
  readHtmlRenderMessageRequest,
  type HtmlRenderMessageRequest,
} from "@ryco/shared/htmlRender";
import { MCP_APP_PROTOCOL_VERSION, readMcpAppCsp, readMcpAppJsonRpc } from "@ryco/shared/mcpApp";

/**
 * The host side of one MCP app's bridge (MCP Apps 2026-01-26), separate from
 * the frame so its rules are plain to read and test.
 *
 * It implements only the host messages the spec defines and Ryco can honour,
 * and advertises only those: the `ui/initialize` handshake with the host
 * context, the tool's input and result once the app says it is initialized,
 * `ui/notifications/size-changed`, `ui/open-link` and `ui/message` (both
 * handed to the frame, which gates them on the reader using the app and asks
 * before a message goes out), `ui/request-display-mode` (always inline) and
 * `ping`. Everything else is refused: a request gets "method not found" and a
 * notification is dropped. In particular `tools/call` and `resources/read`
 * are refused, and `serverTools`/`serverResources` are not advertised: an app
 * cannot reach its MCP server, or any other, through Ryco.
 *
 * Everything it sends goes through `send`, which the frame binds to the app
 * document's private port, and nothing reaches the app before it initialized.
 */

/** `McpUiHostContext`: what the app is told about where it runs. */
export interface McpAppHostContext {
  readonly theme: "light" | "dark";
  readonly styles: { readonly variables: Readonly<Record<string, string>> };
  readonly displayMode: "inline";
  readonly availableDisplayModes: ReadonlyArray<"inline">;
  readonly containerDimensions: { readonly width: number; readonly maxHeight: number };
  readonly locale?: string;
  readonly timeZone?: string;
  readonly userAgent: string;
  readonly platform: "web" | "desktop";
  readonly deviceCapabilities: { readonly touch: boolean; readonly hover: boolean };
}

export interface McpAppBridgeOptions {
  readonly snapshot: McpAppSnapshotDocument;
  readonly toolCallId: string;
  /** The policy the frame enforces; reported to the app as `hostCapabilities.sandbox.csp`. */
  readonly csp: ChatMcpAppCsp | undefined;
  readonly hostVersion: string;
  /** The host context as it is now; read when the app initializes. */
  readonly hostContext: () => McpAppHostContext;
  /** Whether the app may ask to post a message to the thread at all. */
  readonly canSendMessages: boolean;
  /** Posts a JSON-RPC message to the app (over its document's port). */
  readonly send: (message: unknown) => void;
  readonly onContentHeight: (height: number) => void;
  /** The app asked to open an http(s) link; answer with `respond`. */
  readonly onOpenLink: (request: { readonly id: string | number; readonly url: string }) => void;
  /** The app asked to post a message; the frame's gate answers it. */
  readonly onMessage: (request: HtmlRenderMessageRequest) => void;
}

export interface McpAppBridge {
  /** Handles a message the app posted, once the frame confirmed it came from the app's own document. */
  readonly receive: (data: unknown) => void;
  /** The host context changed; the app hears the changed fields once it initialized. */
  readonly hostContextChanged: (changes: Partial<McpAppHostContext>) => void;
  /** Tells an initialized app it is about to go (`ui/resource-teardown`); the host does not wait. */
  readonly teardown: (reason: string) => void;
}

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

const result = (id: string | number, value: unknown) => ({ jsonrpc: "2.0", id, result: value });
const error = (id: string | number, code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});
const notification = (method: string, params: unknown) => ({ jsonrpc: "2.0", method, params });

export function createMcpAppBridge(options: McpAppBridgeOptions): McpAppBridge {
  let initializeAnswered = false;
  let initialized = false;
  let tornDown = false;
  let nextRequestId = 1;
  const send = (message: unknown) => {
    if (!tornDown) options.send(message);
  };

  const initializeResult = () => {
    const csp = readMcpAppCsp(options.csp);
    const context = options.hostContext();
    return {
      protocolVersion: MCP_APP_PROTOCOL_VERSION,
      hostInfo: { name: "Ryco", version: options.hostVersion },
      hostCapabilities: {
        openLinks: {},
        // What the frame applies: the declared origins it kept, and no permissions.
        sandbox: { permissions: {}, ...(csp === undefined ? {} : { csp }) },
      },
      hostContext: {
        ...context,
        toolInfo: { id: options.toolCallId, tool: options.snapshot.tool },
      },
    };
  };

  const deliverToolCall = () => {
    send(notification("ui/notifications/tool-input", { arguments: options.snapshot.toolInput }));
    send(notification("ui/notifications/tool-result", options.snapshot.toolResult));
  };

  const handleRequest = (data: unknown, id: string | number, method: string) => {
    switch (method) {
      case "ui/initialize":
        initializeAnswered = true;
        send(result(id, initializeResult()));
        return;
      case "ping":
        send(result(id, {}));
        return;
      case "ui/request-display-mode":
        // Inline is the only mode a thread shows apps in; the spec has the host answer with it.
        send(result(id, { mode: "inline" }));
        return;
      case "ui/open-link": {
        const request = readHtmlRenderLinkRequest(data);
        if (request === undefined) {
          send(error(id, INVALID_PARAMS, "Only http and https links can be opened."));
          return;
        }
        options.onOpenLink(request);
        return;
      }
      case "ui/message": {
        if (!options.canSendMessages) {
          send(htmlRenderError(id, "This app cannot send messages here."));
          return;
        }
        const request = readHtmlRenderMessageRequest(data);
        if (request === undefined) {
          send(error(id, INVALID_PARAMS, "A message needs the user role and text content."));
          return;
        }
        options.onMessage(request);
        return;
      }
      default:
        send(error(id, METHOD_NOT_FOUND, `${method} is not available in Ryco.`));
    }
  };

  const handleNotification = (data: unknown, method: string) => {
    if (method === "ui/notifications/initialized") {
      if (!initializeAnswered || initialized) return;
      initialized = true;
      deliverToolCall();
      return;
    }
    if (method === "ui/notifications/size-changed") {
      const height = readHtmlRenderContentHeight(data);
      if (height !== undefined) options.onContentHeight(height);
    }
    // Logging and anything else the host did not advertise is dropped.
  };

  return {
    receive: (data) => {
      if (tornDown) return;
      const message = readMcpAppJsonRpc(data);
      if (message === undefined) return;
      if (message.kind === "request") handleRequest(data, message.id, message.method);
      else if (message.kind === "notification") handleNotification(data, message.method);
      // Responses answer the host's own requests (teardown); there is nothing to wait for.
    },
    hostContextChanged: (changes) => {
      if (initialized && Object.keys(changes).length > 0) {
        send(notification("ui/notifications/host-context-changed", changes));
      }
    },
    teardown: (reason) => {
      if (initialized) {
        send({
          jsonrpc: "2.0",
          id: `ryco-teardown-${nextRequestId++}`,
          method: "ui/resource-teardown",
          params: { reason },
        });
      }
      tornDown = true;
    },
  };
}
