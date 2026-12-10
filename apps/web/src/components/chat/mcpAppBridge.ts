import type { ChatMcpAppCsp, McpAppSnapshotDocument } from "@ryco/contracts";
import {
  htmlRenderError,
  readHtmlRenderContentHeight,
  readHtmlRenderLinkRequest,
  readHtmlRenderMessageRequest,
  type HtmlRenderMessageRequest,
} from "@ryco/shared/htmlRender";
import type { McpAppServerRequest } from "@ryco/contracts/mcp-app-rpc";
import { MCP_APP_PROTOCOL_VERSION, readMcpAppCsp, readMcpAppJsonRpc } from "@ryco/shared/mcpApp";
import { createMcpAppCallLimiter, readMcpAppServerRequest } from "@ryco/shared/mcpAppCalls";
import * as Predicate from "effect/Predicate";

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
 * notification is dropped.
 *
 * Where the frame can reach the app's own server (`server`), it also takes
 * `tools/call` and `resources/read` (`ui://` only) and advertises
 * `serverTools` and `serverResources`. Each request is checked here (shape,
 * size, the app initialized, at most `MCP_APP_MAX_CONCURRENT_CALLS` at once
 * and `MCP_APP_MAX_CALLS_PER_MINUTE`) and then sent to the node, which names
 * the server from the app's snapshot, so an app reaches its own server and no
 * other, under the thread's access mode. An app's `notifications/cancelled`
 * and the frame going away cancel its calls. Without `server`, both are
 * refused and neither is advertised.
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
  /**
   * Sends a request to the app's own MCP server through the node; resolves to the result the
   * app receives, rejects with a message for it. Absent where the app cannot reach its server.
   */
  readonly server?: {
    readonly request: (
      request: McpAppServerRequest,
      signal: AbortSignal,
    ) => Promise<Readonly<Record<string, unknown>>>;
  };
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
/** The spec's implementation-defined error, for a call Ryco or the server refused or failed. */
const SERVER_ERROR = -32000;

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
  const limiter = createMcpAppCallLimiter();
  // The app's server calls in flight, by the app's own request id.
  const calls = new Map<string | number, AbortController>();

  const callServer = (
    id: string | number,
    method: string,
    kind: McpAppServerRequest["kind"],
    data: unknown,
  ) => {
    const server = options.server;
    if (server === undefined) {
      send(error(id, METHOD_NOT_FOUND, `${method} is not available in Ryco.`));
      return;
    }
    if (!initialized) {
      send(error(id, SERVER_ERROR, "The app must finish initializing first."));
      return;
    }
    const request = readMcpAppServerRequest(
      kind,
      Predicate.isObject(data) ? (data as Record<string, unknown>).params : undefined,
    );
    if ("invalid" in request) {
      send(error(id, INVALID_PARAMS, request.invalid));
      return;
    }
    if (calls.has(id)) {
      send(error(id, INVALID_PARAMS, "A request with this id is already running."));
      return;
    }
    const finish = limiter.start();
    if (finish === undefined) {
      send(error(id, SERVER_ERROR, "Too many calls. Wait a moment."));
      return;
    }
    const controller = new AbortController();
    calls.set(id, controller);
    void server
      .request(request, controller.signal)
      .then(
        (value) => {
          if (calls.get(id) === controller && !controller.signal.aborted) send(result(id, value));
        },
        (cause: unknown) => {
          if (calls.get(id) === controller && !controller.signal.aborted) {
            send(error(id, SERVER_ERROR, cause instanceof Error ? cause.message : String(cause)));
          }
        },
      )
      .finally(() => {
        finish();
        if (calls.get(id) === controller) calls.delete(id);
      });
  };

  const cancelCall = (params: unknown) => {
    const requestId = Predicate.isObject(params)
      ? (params as Record<string, unknown>).requestId
      : undefined;
    if (typeof requestId !== "string" && typeof requestId !== "number") return;
    const controller = calls.get(requestId);
    if (controller === undefined) return;
    calls.delete(requestId);
    controller.abort();
  };

  const initializeResult = () => {
    const csp = readMcpAppCsp(options.csp);
    const context = options.hostContext();
    return {
      protocolVersion: MCP_APP_PROTOCOL_VERSION,
      hostInfo: { name: "Ryco", version: options.hostVersion },
      hostCapabilities: {
        openLinks: {},
        ...(options.server === undefined ? {} : { serverTools: {}, serverResources: {} }),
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
      // An MCP Apps host relays the app's request to the node, which has the thread's session
      // decide it as the agent's own call (docs/mcp-apps.md); nothing here answers a tool.
      // oxlint-disable-next-line ryco/no-raw-mcp-dispatch -- the app's own request, relayed
      case "tools/call":
        callServer(id, method, "tool", data);
        return;
      case "resources/read":
        callServer(id, method, "resource", data);
        return;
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
    if (method === "notifications/cancelled") {
      cancelCall(Predicate.isObject(data) ? (data as Record<string, unknown>).params : undefined);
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
      for (const controller of calls.values()) controller.abort();
      calls.clear();
    },
  };
}
