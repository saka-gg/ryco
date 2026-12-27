import {
  isSavedEnvironmentCredentialRejection,
  RemoteEnvironmentAuthHttpError,
} from "@ryco/client-runtime/connection";
import {
  DEFAULT_SERVER_SETTINGS,
  WS_METHODS,
  EnvironmentId,
  type DesktopWorkspaceTransportEvent,
} from "@ryco/contracts";
import { E2EE_CAPABILITY_CARRIER_TAG } from "@ryco/shared/relayE2eeConstants";
import { Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  __resetClientTracingForTests,
  configureClientTracing,
} from "../observability/clientTracing";
import {
  getSlowRpcAckRequests,
  resetRequestLatencyStateForTests,
  setSlowRpcAckThresholdMsForTests,
} from "../rpc/requestLatencyState";
import {
  getWsConnectionStatus,
  getWsConnectionUiState,
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
} from "../rpc/wsConnectionState";
import { setRetryJitterForTests } from "@ryco/client-runtime/rpc";
import { WsTransport } from "./wsTransport";
import {
  DesktopWorkspaceIpcSocketFactory,
  openDirectSocket,
} from "../platform/desktopWorkspaceSocket";

type WsEventType = "open" | "message" | "close" | "error";
type WsEvent = { code?: number; data?: unknown; reason?: string; type?: string };
type WsListener = (event?: WsEvent) => void;

const sockets: MockWebSocket[] = [];

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = MockWebSocket.CONNECTING;
  readonly sent: string[] = [];
  readonly url: string;
  private readonly listeners = new Map<WsEventType, Set<WsListener>>();

  constructor(url: string) {
    this.url = url;
    sockets.push(this);
  }

  addEventListener(type: WsEventType, listener: WsListener) {
    const listeners = this.listeners.get(type) ?? new Set<WsListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: WsEventType, listener: WsListener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(code = 1000, reason = "") {
    this.readyState = MockWebSocket.CLOSED;
    this.emit("close", { code, reason, type: "close" });
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.emit("open", { type: "open" });
  }

  serverMessage(data: unknown) {
    this.emit("message", { data, type: "message" });
  }

  error() {
    this.emit("error", { type: "error" });
  }

  dispatchEvent(event: Event) {
    this.emit(event.type as WsEventType, { type: event.type } as WsEvent);
    return true;
  }

  private emit(type: WsEventType, event?: WsEvent) {
    const listeners = this.listeners.get(type);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      listener(event);
    }
  }
}

const originalWebSocket = globalThis.WebSocket;
const originalFetch = globalThis.fetch;
const transports: WsTransport[] = [];

function getSocket(): MockWebSocket {
  const socket = sockets.at(-1);
  if (!socket) {
    throw new Error("Expected a websocket instance");
  }
  return socket;
}

async function waitFor(assertion: () => void, timeoutMs = 1_000): Promise<void> {
  const startedAt = Date.now();
  for (;;) {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() - startedAt >= timeoutMs) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

function createTransport(...args: ConstructorParameters<typeof WsTransport>): WsTransport {
  const transport = new WsTransport(...args);
  transports.push(transport);
  return transport;
}

beforeEach(() => {
  vi.useRealTimers();
  // The reconnect schedules below are timed exactly.
  setRetryJitterForTests({ enabled: false });
  sockets.length = 0;
  transports.length = 0;
  resetRequestLatencyStateForTests();
  resetWsConnectionStateForTests();

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: {
        origin: "http://localhost:3020",
        hostname: "localhost",
        port: "3020",
        protocol: "http:",
      },
      desktopBridge: undefined,
    },
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { onLine: true },
  });

  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
});

afterEach(async () => {
  setRetryJitterForTests(null);
  await Promise.allSettled(transports.map((transport) => transport.dispose()));
  transports.length = 0;
  globalThis.WebSocket = originalWebSocket;
  globalThis.fetch = originalFetch;
  resetRequestLatencyStateForTests();
  resetWsConnectionStateForTests();
  await __resetClientTracingForTests();
  vi.restoreAllMocks();
});

describe("WsTransport", () => {
  it("normalizes root websocket urls to /ws and preserves query params", async () => {
    const transport = createTransport("ws://localhost:3020/?token=secret-token");

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    expect(getSocket().url).toBe("ws://localhost:3020/ws?token=secret-token");
    await transport.dispose();
  });

  it("uses an explicit secure websocket base url", async () => {
    const transport = createTransport("wss://app.example.com");

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    expect(getSocket().url).toBe("wss://app.example.com/ws");
    await transport.dispose();
  });

  it("uses an explicit insecure websocket base url for remote backends", async () => {
    const transport = createTransport("ws://192.168.1.44:3773");

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    expect(getSocket().url).toBe("ws://192.168.1.44:3773/ws");
    await transport.dispose();
  });

  it("supports async websocket url providers", async () => {
    const transport = createTransport(async () => "wss://remote.example.com/?wsToken=dynamic");

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    expect(getSocket().url).toBe("wss://remote.example.com/ws?wsToken=dynamic");
    await transport.dispose();
  });

  it("retries async websocket url providers without reflecting rejection details", async () => {
    let attempt = 0;
    const provider = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error("sensitive-provider-canary");
      }
      return "wss://remote.example.com/?wsToken=fresh";
    });
    const onError = vi.fn();
    const transport = createTransport(provider, {
      getReconnectDelayMs: () => 0,
      onError,
      reconnectMaxRetries: 1,
    });

    await waitFor(() => {
      expect(provider).toHaveBeenCalledTimes(2);
      expect(sockets).toHaveLength(1);
    });

    expect(getSocket().url).toBe("wss://remote.example.com/ws?wsToken=fresh");
    expect(onError).toHaveBeenCalledWith("Unable to prepare the Ryco server WebSocket connection.");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("sensitive-provider-canary");
    await transport.dispose();
  });

  it("recovers when a reconnect url provider rejects before returning a fresh url", async () => {
    let attempt = 0;
    const provider = vi.fn(async () => {
      attempt += 1;
      if (attempt === 2) {
        throw new Error("relay ticket temporarily unavailable");
      }
      return `wss://remote.example.com/?attempt=${attempt}`;
    });
    const transport = createTransport(provider, {
      getReconnectDelayMs: () => 0,
      reconnectMaxRetries: 3,
    });

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    const firstSocket = getSocket();
    expect(firstSocket.url).toBe("wss://remote.example.com/ws?attempt=1");
    firstSocket.open();
    firstSocket.close(1012, "service restart");

    await waitFor(() => {
      expect(provider).toHaveBeenCalledTimes(3);
      expect(sockets).toHaveLength(2);
    });

    expect(getSocket().url).toBe("wss://remote.example.com/ws?attempt=3");
    await transport.dispose();
  });

  it("stops async url provider retries when reconnect is no longer allowed", async () => {
    let reconnectAllowed = true;
    const provider = vi.fn(async () => {
      throw new Error("terminal provider failure");
    });
    const transport = createTransport(provider, {
      getReconnectDelayMs: () => 0,
      onError: () => {
        reconnectAllowed = false;
      },
      reconnectMaxRetries: 3,
      shouldReconnect: () => reconnectAllowed,
    });

    await waitFor(() => {
      expect(provider).toHaveBeenCalledOnce();
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(provider).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(0);
    await transport.dispose();
  });

  it("stops a persistent socket and fails its requests when the url provider is terminally rejected", async () => {
    const rejection = new RemoteEnvironmentAuthHttpError("Unauthorized request.", 401);
    const provider = vi.fn(async () => {
      throw rejection;
    });
    const onTerminalUrlError = vi.fn();
    const transport = createTransport(provider, {
      getReconnectDelayMs: () => 0,
      persistentReconnect: true,
      isTerminalUrlError: isSavedEnvironmentCredentialRejection,
      onTerminalUrlError,
    });

    const request = transport.request((client) => client[WS_METHODS.serverGetConfig]({}));
    await expect(request).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(provider).toHaveBeenCalledOnce();
    expect(onTerminalUrlError).toHaveBeenCalledExactlyOnceWith(rejection);
    expect(sockets).toHaveLength(0);
    await transport.dispose();
  });

  it("keeps retrying a persistent socket through url provider outages", async () => {
    let attempt = 0;
    const provider = vi.fn(async () => {
      attempt += 1;
      if (attempt < 3) throw new Error("fetch failed");
      return "wss://remote.example.com/?wsToken=fresh";
    });
    const onTerminalUrlError = vi.fn();
    const transport = createTransport(provider, {
      getReconnectDelayMs: () => 0,
      persistentReconnect: true,
      isTerminalUrlError: isSavedEnvironmentCredentialRejection,
      onTerminalUrlError,
    });

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    expect(provider).toHaveBeenCalledTimes(3);
    expect(onTerminalUrlError).not.toHaveBeenCalled();
    await transport.dispose();
  });

  it("cancels an async url provider retry when disposed during backoff", async () => {
    const provider = vi.fn(async () => {
      throw new Error("temporary provider failure");
    });
    const transport = createTransport(provider, {
      getReconnectDelayMs: () => 25,
      reconnectMaxRetries: 3,
    });

    await waitFor(() => {
      expect(provider).toHaveBeenCalledOnce();
    });
    await transport.dispose();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(provider).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(0);
  });

  it("tracks initial connection failures for the app error state", async () => {
    const transport = createTransport("ws://localhost:3020");

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket();
    expect(getWsConnectionStatus()).toMatchObject({
      attemptCount: 1,
      phase: "connecting",
      socketUrl: "ws://localhost:3020/ws",
    });

    socket.error();
    socket.close(1006, "server unavailable");

    await waitFor(() => {
      expect(getWsConnectionStatus()).toMatchObject({
        closeCode: 1006,
        closeReason: "server unavailable",
        hasConnected: false,
        lastError: "Unable to connect to the Ryco server WebSocket.",
        phase: "disconnected",
      });
    });
    expect(getWsConnectionUiState(getWsConnectionStatus())).toBe("error");

    await transport.dispose();
  });

  it("surfaces reconnecting state after a live socket disconnects", async () => {
    const transport = createTransport("ws://localhost:3020");

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket();
    socket.open();

    await waitFor(() => {
      expect(getWsConnectionStatus()).toMatchObject({
        hasConnected: true,
        phase: "connected",
      });
    });

    socket.close(1013, "try again later");

    await waitFor(() => {
      expect(getWsConnectionStatus()).toMatchObject({
        closeReason: "try again later",
        hasConnected: true,
      });
    });
    expect(getWsConnectionUiState(getWsConnectionStatus())).toBe("reconnecting");

    await transport.dispose();
  });

  it("composes custom lifecycle handlers with default websocket state tracking", async () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    const transport = createTransport("ws://localhost:3020", {
      onOpen,
      onClose,
    });

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket();
    socket.open();

    await waitFor(() => {
      expect(onOpen).toHaveBeenCalledOnce();
      expect(getWsConnectionStatus()).toMatchObject({
        hasConnected: true,
        phase: "connected",
      });
    });

    socket.close(1012, "service restart");

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledWith(
        {
          code: 1012,
          reason: "service restart",
        },
        {
          intentional: false,
        },
      );
      expect(getWsConnectionStatus()).toMatchObject({
        attemptCount: 2,
        closeReason: "service restart",
        phase: "connecting",
      });
    }, 2_000);

    await transport.dispose();
  });

  it("does not report an intentional dispose as a reconnectable disconnect", async () => {
    const onClose = vi.fn();
    const transport = createTransport("ws://localhost:3020", {
      getConnectionLabel: () => "Remote Mac mini",
      onClose,
    });

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket();
    socket.open();

    await waitFor(() => {
      expect(getWsConnectionStatus()).toMatchObject({
        connectionLabel: "Remote Mac mini",
        hasConnected: true,
        phase: "connected",
      });
    });

    await transport.dispose();

    expect(onClose).not.toHaveBeenCalled();
    expect(getWsConnectionStatus()).toMatchObject({
      connectionLabel: "Remote Mac mini",
      phase: "connected",
      reconnectPhase: "idle",
    });
  });

  it("reconnects the websocket session without disposing the transport", async () => {
    const transport = createTransport("ws://localhost:3020");

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const firstSocket = getSocket();
    firstSocket.open();

    await waitFor(() => {
      expect(getWsConnectionStatus()).toMatchObject({
        hasConnected: true,
        phase: "connected",
      });
    });

    await transport.reconnect();

    await waitFor(() => {
      expect(sockets).toHaveLength(2);
    });

    const secondSocket = getSocket();
    expect(secondSocket).not.toBe(firstSocket);
    expect(firstSocket.readyState).toBe(MockWebSocket.CLOSED);
    expect(getWsConnectionStatus()).toMatchObject({
      closeCode: null,
      closeReason: null,
      phase: "connecting",
    });

    const requestPromise = transport.request((client) =>
      client[WS_METHODS.serverUpsertKeybinding]({
        command: "terminal.toggle",
        key: "ctrl+k",
      }),
    );

    secondSocket.open();

    await waitFor(() => {
      expect(secondSocket.sent).toHaveLength(1);
    });

    const requestMessage = JSON.parse(secondSocket.sent[0] ?? "{}") as { id: string };
    secondSocket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: requestMessage.id,
        exit: {
          _tag: "Success",
          value: {
            keybindings: [],
            issues: [],
          },
        },
      }),
    );

    await expect(requestPromise).resolves.toEqual({
      keybindings: [],
      issues: [],
    });

    await transport.dispose();
  });

  it("ignores stale socket lifecycle events after a reconnect starts a new session", async () => {
    const onClose = vi.fn();
    const transport = createTransport("ws://localhost:3020", { onClose });

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const firstSocket = getSocket();
    firstSocket.open();

    await waitFor(() => {
      expect(getWsConnectionStatus()).toMatchObject({
        hasConnected: true,
        phase: "connected",
      });
    });

    await transport.reconnect();

    await waitFor(() => {
      expect(sockets).toHaveLength(2);
    });

    expect(onClose).not.toHaveBeenCalled();
    expect(getWsConnectionStatus()).toMatchObject({
      closeCode: null,
      closeReason: null,
      phase: "connecting",
    });

    const secondSocket = getSocket();
    secondSocket.open();

    await waitFor(() => {
      expect(getWsConnectionStatus()).toMatchObject({
        phase: "connected",
      });
    });

    firstSocket.close(1006, "stale close");

    expect(onClose).not.toHaveBeenCalled();
    expect(getWsConnectionStatus()).toMatchObject({
      closeCode: null,
      closeReason: null,
      phase: "connected",
    });

    await transport.dispose();
  });

  it("ignores stale socket close events after the transport is disposed", async () => {
    const onClose = vi.fn();
    const transport = createTransport("ws://localhost:3020", { onClose });

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const firstSocket = getSocket();
    firstSocket.open();

    await waitFor(() => {
      expect(getWsConnectionStatus()).toMatchObject({
        hasConnected: true,
        phase: "connected",
      });
    });

    await transport.reconnect();

    await waitFor(() => {
      expect(sockets).toHaveLength(2);
    });

    const secondSocket = getSocket();
    secondSocket.open();
    await transport.dispose();

    onClose.mockClear();
    firstSocket.close(1006, "stale close after dispose");

    expect(onClose).not.toHaveBeenCalled();
  });

  it("marks unary requests as slow until the first server ack arrives", async () => {
    const slowAckThresholdMs = 25;
    setSlowRpcAckThresholdMsForTests(slowAckThresholdMs);
    const transport = createTransport("ws://localhost:3020");

    const requestPromise = transport.request((client) =>
      client[WS_METHODS.serverUpsertKeybinding]({
        command: "terminal.toggle",
        key: "ctrl+k",
      }),
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket();
    socket.open();

    await waitFor(() => {
      expect(socket.sent).toHaveLength(1);
    });

    const requestMessage = JSON.parse(socket.sent[0] ?? "{}") as { id: string | number };
    await waitFor(() => {
      expect(getSlowRpcAckRequests()).toMatchObject([
        {
          requestId: String(requestMessage.id),
          tag: WS_METHODS.serverUpsertKeybinding,
        },
      ]);
    }, 1_000);

    socket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: requestMessage.id,
        exit: {
          _tag: "Success",
          value: {
            keybindings: [],
            issues: [],
          },
        },
      }),
    );

    await expect(requestPromise).resolves.toEqual({
      keybindings: [],
      issues: [],
    });
    expect(getSlowRpcAckRequests()).toEqual([]);

    await transport.dispose();
  }, 5_000);

  it("clears slow unary request tracking when the transport reconnects", async () => {
    const slowAckThresholdMs = 25;
    setSlowRpcAckThresholdMsForTests(slowAckThresholdMs);
    const transport = createTransport("ws://localhost:3020");

    const requestPromise = transport.request((client) =>
      client[WS_METHODS.serverUpsertKeybinding]({
        command: "terminal.toggle",
        key: "ctrl+k",
      }),
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const firstSocket = getSocket();
    firstSocket.open();

    await waitFor(() => {
      expect(firstSocket.sent).toHaveLength(1);
    });

    const firstRequest = JSON.parse(firstSocket.sent[0] ?? "{}") as { id: string | number };

    await waitFor(() => {
      expect(getSlowRpcAckRequests()).toMatchObject([
        {
          requestId: String(firstRequest.id),
          tag: WS_METHODS.serverUpsertKeybinding,
        },
      ]);
    }, 1_000);

    void requestPromise.catch(() => undefined);

    await transport.reconnect();

    expect(getSlowRpcAckRequests()).toEqual([]);

    await waitFor(() => {
      expect(sockets).toHaveLength(2);
    });

    const secondSocket = getSocket();
    secondSocket.open();

    await transport.dispose();
  }, 5_000);

  it("sends unary RPC requests and resolves successful exits", async () => {
    const transport = createTransport("ws://localhost:3020");

    const requestPromise = transport.request((client) =>
      client[WS_METHODS.serverUpsertKeybinding]({
        command: "terminal.toggle",
        key: "ctrl+k",
      }),
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket();
    socket.open();

    await waitFor(() => {
      expect(socket.sent).toHaveLength(1);
    });

    const requestMessage = JSON.parse(socket.sent[0] ?? "{}") as {
      _tag: string;
      id: string;
      payload: unknown;
      tag: string;
    };
    expect(requestMessage).toMatchObject({
      _tag: "Request",
      tag: WS_METHODS.serverUpsertKeybinding,
      payload: {
        command: "terminal.toggle",
        key: "ctrl+k",
      },
    });

    socket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: requestMessage.id,
        exit: {
          _tag: "Success",
          value: {
            keybindings: [],
            issues: [],
          },
        },
      }),
    );

    await expect(requestPromise).resolves.toEqual({
      keybindings: [],
      issues: [],
    });

    await transport.dispose();
  });

  it("ignores the E2EE capability carrier without mutating an in-flight RPC", async () => {
    const transport = createTransport("ws://localhost:3020");
    const requestPromise = transport.request((client) =>
      client[WS_METHODS.serverUpsertKeybinding]({
        command: "terminal.toggle",
        key: "ctrl+k",
      }),
    );
    let requestSettled = false;
    void requestPromise.finally(() => {
      requestSettled = true;
    });

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    const socket = getSocket();
    socket.open();
    await waitFor(() => {
      expect(socket.sent).toHaveLength(1);
    });

    const requestMessage = JSON.parse(socket.sent[0] ?? "{}") as { id: string };
    socket.serverMessage(
      JSON.stringify({
        _tag: E2EE_CAPABILITY_CARRIER_TAG,
        statement: "test-only-capability-statement",
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 25));

    // §5.6 C2–C4: the real Effect decoder broadcasts the request-id-free
    // unknown tag, its dispatcher ignores it, and our wrapper passes it through.
    expect(socket.sent).toHaveLength(1);
    expect(requestSettled).toBe(false);

    socket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: requestMessage.id,
        exit: {
          _tag: "Success",
          value: {
            keybindings: [],
            issues: [],
          },
        },
      }),
    );

    await expect(requestPromise).resolves.toEqual({
      keybindings: [],
      issues: [],
    });
    expect(socket.readyState).toBe(MockWebSocket.OPEN);
    await transport.dispose();
  });

  it("delivers stream chunks to subscribers", async () => {
    const transport = createTransport("ws://localhost:3020");
    const listener = vi.fn();

    const unsubscribe = transport.subscribe(
      (client) => client[WS_METHODS.subscribeServerLifecycle]({}),
      listener,
    );
    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket();
    socket.open();

    await waitFor(() => {
      expect(socket.sent).toHaveLength(1);
    });

    const requestMessage = JSON.parse(socket.sent[0] ?? "{}") as { id: string; tag: string };
    expect(requestMessage.tag).toBe(WS_METHODS.subscribeServerLifecycle);

    const welcomeEvent = {
      version: 1,
      sequence: 1,
      type: "welcome",
      payload: {
        environment: {
          environmentId: "environment-local",
          label: "Local environment",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.0-test",
          capabilities: {
            repositoryIdentity: true,
            threadSettlement: false,
          },
        },
        cwd: "/tmp/workspace",
        projectName: "workspace",
      },
    };

    socket.serverMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: requestMessage.id,
        values: [welcomeEvent],
      }),
    );

    await waitFor(() => {
      expect(listener).toHaveBeenCalledWith(welcomeEvent);
    });

    unsubscribe();
    await transport.dispose();
  });

  it("reports a subscriber callback failure without exposing the thrown value", async () => {
    const transport = createTransport("ws://localhost:3020");
    const onError = vi.fn();
    const sensitiveError = new Error("sensitive-listener-canary");
    const unsubscribe = transport.subscribe(
      (client) => client[WS_METHODS.subscribeServerLifecycle]({}),
      () => {
        throw sensitiveError;
      },
      { onError },
    );
    await waitFor(() => expect(sockets).toHaveLength(1));
    const socket = getSocket();
    socket.open();
    await waitFor(() => expect(socket.sent).toHaveLength(1));
    const requestMessage = JSON.parse(socket.sent[0] ?? "{}") as { id: string };

    socket.serverMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: requestMessage.id,
        values: [
          {
            version: 1,
            sequence: 1,
            type: "welcome",
            payload: {
              environment: {
                environmentId: "environment-local",
                label: "Local environment",
                platform: { os: "darwin", arch: "arm64" },
                serverVersion: "0.0.0-test",
                capabilities: {
                  repositoryIdentity: true,
                  threadSettlement: false,
                },
              },
              cwd: "/tmp/workspace",
              projectName: "workspace",
            },
          },
        ],
      }),
    );

    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(onError).toHaveBeenCalledWith();
    expect(JSON.stringify(onError.mock.calls)).not.toContain(sensitiveError.message);

    unsubscribe();
    await transport.dispose();
  });

  it("re-subscribes stream listeners after the stream exits", async () => {
    const transport = createTransport("ws://localhost:3020");
    const listener = vi.fn();
    const onResubscribe = vi.fn();

    const unsubscribe = transport.subscribe(
      (client) => client[WS_METHODS.subscribeServerLifecycle]({}),
      listener,
      { onResubscribe },
    );
    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket();
    socket.open();

    await waitFor(() => {
      expect(socket.sent).toHaveLength(1);
    });

    const firstRequest = JSON.parse(socket.sent[0] ?? "{}") as { id: string };
    socket.serverMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: firstRequest.id,
        values: [
          {
            version: 1,
            sequence: 1,
            type: "welcome",
            payload: {
              environment: {
                environmentId: "environment-local",
                label: "Local environment",
                platform: { os: "darwin", arch: "arm64" },
                serverVersion: "0.0.0-test",
                capabilities: {
                  repositoryIdentity: true,
                  threadSettlement: false,
                },
              },
              cwd: "/tmp/one",
              projectName: "one",
            },
          },
        ],
      }),
    );
    socket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: firstRequest.id,
        exit: {
          _tag: "Success",
          value: null,
        },
      }),
    );

    await waitFor(() => {
      const nextRequest = socket.sent
        .map((message) => JSON.parse(message) as { _tag?: string; id?: string })
        .find((message) => message._tag === "Request" && message.id !== firstRequest.id);
      expect(nextRequest).toBeDefined();
    });
    expect(onResubscribe).toHaveBeenCalledOnce();

    const secondRequest = socket.sent
      .map((message) => JSON.parse(message) as { _tag?: string; id?: string; tag?: string })
      .find(
        (message): message is { _tag: "Request"; id: string; tag: string } =>
          message._tag === "Request" && message.id !== firstRequest.id,
      );
    if (!secondRequest) {
      throw new Error("Expected a resubscribe request");
    }
    expect(secondRequest.tag).toBe(WS_METHODS.subscribeServerLifecycle);
    expect(secondRequest.id).not.toBe(firstRequest.id);

    const secondEvent = {
      version: 1,
      sequence: 2,
      type: "welcome",
      payload: {
        environment: {
          environmentId: "environment-local",
          label: "Local environment",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.0-test",
          capabilities: {
            repositoryIdentity: true,
            threadSettlement: false,
          },
        },
        cwd: "/tmp/two",
        projectName: "two",
      },
    };
    socket.serverMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: secondRequest.id,
        values: [secondEvent],
      }),
    );

    await waitFor(() => {
      expect(listener).toHaveBeenLastCalledWith(secondEvent);
    });

    unsubscribe();
    await transport.dispose();
  });

  it("re-subscribes live stream listeners after an explicit transport reconnect", async () => {
    const transport = createTransport("ws://localhost:3020");
    const listener = vi.fn();
    const onResubscribe = vi.fn();

    const unsubscribe = transport.subscribe(
      (client) => client[WS_METHODS.subscribeServerLifecycle]({}),
      listener,
      { onResubscribe },
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const firstSocket = getSocket();
    firstSocket.open();

    await waitFor(() => {
      expect(firstSocket.sent).toHaveLength(1);
    });

    const firstRequest = JSON.parse(firstSocket.sent[0] ?? "{}") as { id: string };
    const firstEvent = {
      version: 1,
      sequence: 1,
      type: "welcome",
      payload: {
        environment: {
          environmentId: "environment-local",
          label: "Local environment",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.0-test",
          capabilities: {
            repositoryIdentity: true,
            threadSettlement: false,
          },
        },
        cwd: "/tmp/one",
        projectName: "one",
      },
    };

    firstSocket.serverMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: firstRequest.id,
        values: [firstEvent],
      }),
    );

    await waitFor(() => {
      expect(listener).toHaveBeenLastCalledWith(firstEvent);
    });

    await transport.reconnect();

    await waitFor(() => {
      expect(sockets).toHaveLength(2);
    });

    const secondSocket = getSocket();
    expect(secondSocket).not.toBe(firstSocket);
    expect(firstSocket.readyState).toBe(MockWebSocket.CLOSED);

    secondSocket.open();

    await waitFor(() => {
      expect(secondSocket.sent).toHaveLength(1);
    });

    const secondRequest = JSON.parse(secondSocket.sent[0] ?? "{}") as {
      id: string;
      tag: string;
    };
    expect(secondRequest.tag).toBe(WS_METHODS.subscribeServerLifecycle);
    expect(secondRequest.id).not.toBe(firstRequest.id);
    expect(onResubscribe).toHaveBeenCalledOnce();

    const secondEvent = {
      version: 1,
      sequence: 2,
      type: "welcome",
      payload: {
        environment: {
          environmentId: "environment-local",
          label: "Local environment",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.0-test",
          capabilities: {
            repositoryIdentity: true,
            threadSettlement: false,
          },
        },
        cwd: "/tmp/two",
        projectName: "two",
      },
    };

    secondSocket.serverMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: secondRequest.id,
        values: [secondEvent],
      }),
    );

    await waitFor(() => {
      expect(listener).toHaveBeenLastCalledWith(secondEvent);
    });

    unsubscribe();
    await transport.dispose();
  });

  it("re-subscribes live stream listeners after an automatic socket reconnect", async () => {
    const onClose = vi.fn();
    const transport = createTransport("ws://localhost:3020", {
      getReconnectDelayMs: () => 0,
      isSocketCurrent: (socket) => socket === (getSocket() as unknown as WebSocket),
      onClose,
      retryTransientErrors: false,
    });
    const listener = vi.fn();
    const onResubscribe = vi.fn();

    const unsubscribe = transport.subscribe(
      (client) => client[WS_METHODS.subscribeServerLifecycle]({}),
      listener,
      { onResubscribe },
    );

    await waitFor(() => expect(sockets).toHaveLength(1));
    const firstSocket = getSocket();
    firstSocket.open();
    await waitFor(() => expect(firstSocket.sent).toHaveLength(1));

    const firstRequest = JSON.parse(firstSocket.sent[0] ?? "{}") as { id: string };
    const firstEvent = {
      version: 1,
      sequence: 1,
      type: "welcome",
      payload: {
        environment: {
          environmentId: "environment-local",
          label: "Local environment",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.0-test",
          capabilities: {
            repositoryIdentity: true,
            threadSettlement: false,
          },
        },
        cwd: "/tmp/one",
        projectName: "one",
      },
    };
    firstSocket.serverMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: firstRequest.id,
        values: [firstEvent],
      }),
    );
    await waitFor(() => expect(listener).toHaveBeenCalledWith(firstEvent));

    firstSocket.close(1000, "node offline");
    await waitFor(() => expect(sockets).toHaveLength(2), 2_000);
    const secondSocket = getSocket();
    secondSocket.open();

    await waitFor(() => expect(secondSocket.sent).toHaveLength(1), 2_000);
    const secondRequest = JSON.parse(secondSocket.sent[0] ?? "{}") as {
      id: string;
      tag: string;
    };
    expect(secondRequest.tag).toBe(WS_METHODS.subscribeServerLifecycle);
    expect(secondRequest.id).not.toBe(firstRequest.id);
    expect(onResubscribe).toHaveBeenCalledOnce();

    onClose.mockClear();
    firstSocket.close(1006, "delayed stale close");
    expect(onClose).not.toHaveBeenCalled();

    unsubscribe();
    await transport.dispose();
  });

  it("does not fire onResubscribe when the first stream attempt exits before any value", async () => {
    const transport = createTransport("ws://localhost:3020");
    const listener = vi.fn();
    const onResubscribe = vi.fn();

    const unsubscribe = transport.subscribe(
      (client) => client[WS_METHODS.subscribeServerLifecycle]({}),
      listener,
      { onResubscribe },
    );
    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket();
    socket.open();

    await waitFor(() => {
      expect(socket.sent).toHaveLength(1);
    });

    const firstRequest = JSON.parse(socket.sent[0] ?? "{}") as { id: string };
    socket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: firstRequest.id,
        exit: {
          _tag: "Success",
          value: null,
        },
      }),
    );

    await waitFor(() => {
      const nextRequest = socket.sent
        .map((message) => JSON.parse(message) as { _tag?: string; id?: string })
        .find((message) => message._tag === "Request" && message.id !== firstRequest.id);
      expect(nextRequest).toBeDefined();
    });
    expect(onResubscribe).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();

    unsubscribe();
    await transport.dispose();
  });

  it("reports listener failures without forwarding sensitive error details", async () => {
    const transport = createTransport("ws://localhost:3020");
    const onError = vi.fn();
    const unsubscribe = transport.subscribe(
      (client) => client[WS_METHODS.subscribeServerLifecycle]({}),
      () => {
        throw new Error("sensitive-listener-canary");
      },
      { onError },
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    const socket = getSocket();
    socket.open();
    await waitFor(() => {
      expect(socket.sent).toHaveLength(1);
    });
    const request = JSON.parse(socket.sent[0] ?? "{}") as { id: string };
    socket.serverMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: request.id,
        values: [
          {
            version: 1,
            sequence: 1,
            type: "welcome",
            payload: {
              environment: {
                environmentId: "environment-local",
                label: "Local environment",
                platform: { os: "darwin", arch: "arm64" },
                serverVersion: "0.0.0-test",
                capabilities: {
                  repositoryIdentity: true,
                  threadSettlement: false,
                },
              },
              cwd: "/tmp/example",
              projectName: "example",
            },
          },
        ],
      }),
    );

    await waitFor(() => {
      expect(onError).toHaveBeenCalledOnce();
    });
    expect(onError).toHaveBeenCalledWith();

    unsubscribe();
    await transport.dispose();
  });

  it("does not retry stream subscriptions after application-level failures", async () => {
    const transport = createTransport("ws://localhost:3020");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let attempts = 0;

    const unsubscribe = transport.subscribe(
      () =>
        Stream.suspend(() => {
          attempts += 1;
          return Stream.fail(new Error("Git command failed in GitCore.statusDetails"));
        }),
      vi.fn(),
      { retryDelay: 10 },
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    getSocket().open();

    await waitFor(() => {
      expect(attempts).toBe(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(attempts).toBe(1);
    expect(warnSpy).toHaveBeenCalledWith("WebSocket RPC subscription failed", {
      error: "Git command failed in GitCore.statusDetails",
    });
    expect(warnSpy).not.toHaveBeenCalledWith(
      "WebSocket RPC subscription disconnected",
      expect.anything(),
    );

    unsubscribe();
    await transport.dispose();
  });

  it("redacts application-level failures when a bounded error handler is registered", async () => {
    const transport = createTransport("ws://localhost:3020");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const onError = vi.fn();
    const unsubscribe = transport.subscribe(
      () => Stream.fail(new Error("sensitive-subscription-canary")),
      vi.fn(),
      { onError },
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    getSocket().open();
    await waitFor(() => {
      expect(onError).toHaveBeenCalledOnce();
    });

    expect(onError).toHaveBeenCalledWith();
    expect(warnSpy).toHaveBeenCalledWith("WebSocket RPC subscription failed");
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("sensitive-subscription-canary");

    unsubscribe();
    await transport.dispose();
  });

  it("retries stream subscriptions when thread detail subscription races thread creation", async () => {
    const transport = createTransport("ws://localhost:3020");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let attempts = 0;

    const unsubscribe = transport.subscribe(
      () =>
        Stream.suspend(() => {
          attempts += 1;
          return Stream.fail(
            new Error("Thread 852b3556-d8b7-471e-ab68-a0f6aed18b6e was not found"),
          );
        }),
      vi.fn(),
      { retryDelay: 10 },
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    getSocket().open();

    await waitFor(() => {
      expect(attempts).toBeGreaterThanOrEqual(2);
    });

    expect(warnSpy).toHaveBeenCalledWith("WebSocket RPC subscription disconnected", {
      error: "Thread 852b3556-d8b7-471e-ab68-a0f6aed18b6e was not found",
    });
    expect(warnSpy).not.toHaveBeenCalledWith(
      "WebSocket RPC subscription failed",
      expect.anything(),
    );

    unsubscribe();
    await transport.dispose();
  });

  it("keeps retrying stream subscriptions after transport failures", async () => {
    const transport = createTransport("ws://localhost:3020");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let attempts = 0;

    const unsubscribe = transport.subscribe(
      () =>
        Stream.suspend(() => {
          attempts += 1;
          return Stream.fail(new Error("SocketCloseError: WebSocket closed"));
        }),
      vi.fn(),
      { retryDelay: 10 },
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    getSocket().open();

    await waitFor(() => {
      expect(attempts).toBeGreaterThanOrEqual(2);
    });

    expect(warnSpy).toHaveBeenCalledWith("WebSocket RPC subscription disconnected", {
      error: "SocketCloseError: WebSocket closed",
    });

    unsubscribe();
    await transport.dispose();
  });

  it("logs a transport disconnect once even when multiple subscriptions fail together", async () => {
    const transport = createTransport("ws://localhost:3020");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const unsubscribeA = transport.subscribe(
      () => Stream.fail(new Error("SocketCloseError: 1006")),
      vi.fn(),
      { retryDelay: 10 },
    );
    const unsubscribeB = transport.subscribe(
      () => Stream.fail(new Error("SocketCloseError: 1006")),
      vi.fn(),
      { retryDelay: 10 },
    );

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    getSocket().open();

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });
    expect(warnSpy).toHaveBeenCalledWith("WebSocket RPC subscription disconnected", {
      error: "SocketCloseError: 1006",
    });

    unsubscribeA();
    unsubscribeB();
    await transport.dispose();
  });

  it("streams finite request events without re-subscribing", async () => {
    const transport = createTransport("ws://localhost:3020");
    const listener = vi.fn();

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    const socket = getSocket();
    socket.open();

    const requestPromise = transport.requestStream(
      (client) =>
        client[WS_METHODS.gitRunStackedAction]({
          actionId: "action-1",
          cwd: "/repo",
          action: "commit",
        }),
      listener,
    );

    await waitFor(() => {
      expect(socket.sent).toHaveLength(1);
    });

    const requestMessage = JSON.parse(socket.sent[0] ?? "{}") as { id: string };
    const progressEvent = {
      actionId: "action-1",
      cwd: "/repo",
      action: "commit",
      kind: "phase_started",
      phase: "commit",
      label: "Committing...",
    } as const;

    socket.serverMessage(
      JSON.stringify({
        _tag: "Chunk",
        requestId: requestMessage.id,
        values: [progressEvent],
      }),
    );
    socket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: requestMessage.id,
        exit: {
          _tag: "Success",
          value: null,
        },
      }),
    );

    await expect(requestPromise).resolves.toBeUndefined();
    expect(listener).toHaveBeenCalledWith(progressEvent);
    expect(
      socket.sent.filter((message) => {
        const parsed = JSON.parse(message) as { _tag?: string; tag?: string };
        return parsed._tag === "Request" && parsed.tag === WS_METHODS.gitRunStackedAction;
      }),
    ).toHaveLength(1);
    await transport.dispose();
  });

  it("closes the client scope on the transport runtime before disposing the runtime", async () => {
    const callOrder: string[] = [];
    let resolveClose!: () => void;
    const closePromise = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });

    const runtime = {
      runPromise: vi.fn(async () => {
        callOrder.push("close:start");
        await closePromise;
        callOrder.push("close:done");
        return undefined;
      }),
      dispose: vi.fn(async () => {
        callOrder.push("runtime:dispose");
      }),
    };
    const transport = {
      disposed: false,
      intentionalCloseDepth: 0,
      subscriptionRetryWakeups: new Set<() => void>(),
      session: {
        clientScope: {} as never,
        runtime,
      },
      closeSession: (
        WsTransport.prototype as unknown as {
          closeSession: (session: {
            clientScope: unknown;
            runtime: { dispose: () => Promise<void>; runPromise: () => Promise<void> };
          }) => Promise<void>;
        }
      ).closeSession,
    } as unknown as WsTransport;

    void WsTransport.prototype.dispose.call(transport);

    expect(runtime.runPromise).toHaveBeenCalledTimes(1);
    expect(runtime.dispose).not.toHaveBeenCalled();
    expect((transport as unknown as { disposed: boolean }).disposed).toBe(true);

    resolveClose();

    await waitFor(() => {
      expect(runtime.dispose).toHaveBeenCalledTimes(1);
    });

    expect(callOrder).toEqual(["close:start", "close:done", "runtime:dispose"]);
  });

  it("propagates OTLP trace ids for ws transport requests when client tracing is enabled", async () => {
    await configureClientTracing({
      exportIntervalMs: 10,
    });

    const transport = createTransport("ws://localhost:3020");
    const requestPromise = transport.request((client) => client[WS_METHODS.serverGetSettings]({}));

    await waitFor(() => {
      expect(sockets).toHaveLength(1);
    });

    const socket = getSocket();
    socket.open();

    await waitFor(() => {
      expect(socket.sent).toHaveLength(1);
    });

    const requestMessage = JSON.parse(socket.sent[0] ?? "{}") as {
      id: string;
      spanId?: string;
      traceId?: string;
    };
    expect(requestMessage.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(requestMessage.spanId).toMatch(/^[0-9a-f]{16}$/);

    socket.serverMessage(
      JSON.stringify({
        _tag: "Exit",
        requestId: requestMessage.id,
        exit: {
          _tag: "Success",
          value: DEFAULT_SERVER_SETTINGS,
        },
      }),
    );

    await expect(requestPromise).resolves.toEqual(DEFAULT_SERVER_SETTINGS);
    await transport.dispose();
  });
});

describe("recovery scheduling regressions", () => {
  it("does not turn a larger retry budget into a zero-delay loop after seven failures", async () => {
    vi.useFakeTimers();
    const url = vi.fn(async () => {
      throw new Error("offline");
    });
    createTransport(url, { reconnectMaxRetries: 1_000_000, retryTransientErrors: false });
    await vi.advanceTimersByTimeAsync(127_100);
    const attempts = url.mock.calls.length;
    expect(attempts).toBeGreaterThanOrEqual(8);
    expect(attempts).toBeLessThanOrEqual(9);
    await vi.advanceTimersByTimeAsync(500);
    expect(url).toHaveBeenCalledTimes(attempts);
  });

  it("coalesces concurrent explicit recovery into a single replacement session", async () => {
    const onSessionStart = vi.fn();
    const onDispose = vi.fn();
    const transport = createTransport("ws://localhost:3020", { onSessionStart, onDispose });
    await Promise.all([transport.reconnect(), transport.reconnect(), transport.reconnect()]);
    expect(onSessionStart).toHaveBeenCalledTimes(2);
    await transport.dispose();
    expect(onDispose).toHaveBeenCalledOnce();
  });
});

function startDesktopTransport(factory: DesktopWorkspaceIpcSocketFactory) {
  createTransport(() => factory.nextUrl(), {
    ...factory.lifecycleHandlers,
    preserveSocketPath: true,
    retryTransientErrors: false,
    getEnvironmentId: () => EnvironmentId.make("desktop-remote"),
    webSocketConstructor: (url) => factory.createSocket(url) as unknown as WebSocket,
  });
}

it("recovers desktop IPC with bounded retries and stops a terminal relay refusal without disturbing local status", async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  recordWsConnectionOpened({ connectionLabel: "Local" });
  let terminal = false;
  let sequence = 0;
  const listeners = new Set<(event: DesktopWorkspaceTransportEvent) => void>();
  const prepare = vi.fn(async () => ({ transportId: `transport-${++sequence}` }));
  const factory = new DesktopWorkspaceIpcSocketFactory(EnvironmentId.make("desktop-remote"), {
    prepareDesktopWorkspaceTransport: prepare,
    activateDesktopWorkspaceTransport: async (transportId) => {
      for (const listener of listeners)
        listener({
          type: "close",
          transportId,
          code: terminal ? 4406 : 1006,
          reason: terminal ? "Update required" : "Unavailable",
          retryable: !terminal,
        });
      // Main reports the refusal as a value after the classified close.
      return { ok: false, reason: "unavailable" } as const;
    },
    closeDesktopWorkspaceTransport: () => undefined,
    onDesktopWorkspaceTransportEvent: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  startDesktopTransport(factory);
  await vi.advanceTimersByTimeAsync(300_000);
  expect(prepare.mock.calls.length).toBeGreaterThan(7);
  expect(prepare.mock.calls.length).toBeLessThan(15);
  expect(getWsConnectionStatus()).toMatchObject({ phase: "connected", connectionLabel: "Local" });
  terminal = true;
  await vi.advanceTimersByTimeAsync(60_000);
  const attempts = prepare.mock.calls.length;
  await vi.advanceTimersByTimeAsync(600_000);
  expect(prepare).toHaveBeenCalledTimes(attempts);
  expect(factory.lifecycleHandlers.shouldReconnect!()).toBe(false);
  expect(listeners.size).toBe(0);
});

it.each(["upgrade", "heartbeat"])(
  "falls back to IPC after a linked direct WebSocket %s failure despite successful HTTP checks",
  async (failure) => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const environmentId = EnvironmentId.make("desktop-remote");
    let listener: ((event: DesktopWorkspaceTransportEvent) => void) | undefined;
    const url = "wss://studio.example.com/ws?wsToken=temporary";
    const direct = vi.fn(async (signal: AbortSignal) => {
      const socket = await openDirectSocket(url, signal);
      return socket === null ? null : { routeKey: "https://studio.example.com", url, socket };
    });
    const prepare = vi.fn(async () => ({ transportId: "relay" }));
    const factory = new DesktopWorkspaceIpcSocketFactory(
      environmentId,
      {
        prepareDesktopWorkspaceTransport: prepare,
        activateDesktopWorkspaceTransport: async (transportId) => {
          listener?.({ transportId, type: "open" });
          return { ok: true } as const;
        },
        closeDesktopWorkspaceTransport: () => undefined,
        onDesktopWorkspaceTransportEvent: (next) => {
          listener = next;
          return () => {
            listener = undefined;
          };
        },
      },
      { resolve: direct },
    );
    startDesktopTransport(factory);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(1);
    // Refused before it opened, the same attempt goes on to the relay.
    if (failure === "upgrade") getSocket().close(1006);
    else {
      getSocket().open();
      // No pong. The protocol declares the open peer silent on the tick past 16 s.
      await vi.advanceTimersByTimeAsync(24_000);
    }
    await vi.advanceTimersByTimeAsync(1_100);
    expect(prepare).toHaveBeenCalledOnce();
    expect(direct).toHaveBeenCalledOnce();
    expect(factory.activeRoute).toBe("relay");
    // Only a socket that worked and then died says something about the route.
    expect(factory.mayUpgrade).toBe(failure === "upgrade");
    // A much later upgrade can check the route again.
    vi.setSystemTime(Date.now() + 5 * 60_000);
    expect(factory.mayUpgrade).toBe(true);
    // If the relay itself drops, the retry can still use a direct address.
    listener?.({
      type: "close",
      transportId: "relay",
      code: 1006,
      reason: "interrupted",
      retryable: true,
    });
    await vi.advanceTimersByTimeAsync(2_100);
    expect(direct).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(2);
  },
);
