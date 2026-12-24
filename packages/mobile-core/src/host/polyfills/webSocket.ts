import type { HostCallbacks, NativeHost } from "../native.ts";
import { namedError } from "./errors.ts";
import { HostBasicEvent, HostEventTarget, type HostEvent } from "./events.ts";
import { bytesOf } from "./text.ts";

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

type Handler = ((event: HostEvent) => void) | null;

/** Longest close reason the protocol allows, in bytes. */
const MAX_REASON_BYTES = 123;

export class HostMessageEvent extends HostBasicEvent {
  readonly data: string | ArrayBuffer;

  constructor(data: string | ArrayBuffer) {
    super("message");
    this.data = data;
  }
}

export class HostCloseEvent extends HostBasicEvent {
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;

  constructor(code: number, reason: string, wasClean: boolean) {
    super("close");
    this.code = code;
    this.reason = reason;
    this.wasClean = wasClean;
  }
}

export function createWebSocket(
  host: Pick<NativeHost, "socketClose" | "socketOpen" | "socketSend">,
) {
  let nextId = 1;
  const sockets = new Map<number, HostWebSocket>();

  /**
   * The standard constructor plus React Native's third argument, which the
   * hosted relay socket uses to authenticate its upgrade request.
   */
  class HostWebSocket extends HostEventTarget {
    static readonly CONNECTING = CONNECTING;
    static readonly OPEN = OPEN;
    static readonly CLOSING = CLOSING;
    static readonly CLOSED = CLOSED;
    readonly CONNECTING = CONNECTING;
    readonly OPEN = OPEN;
    readonly CLOSING = CLOSING;
    readonly CLOSED = CLOSED;

    readonly url: string;
    readonly extensions = "";
    /** Binary messages always arrive as ArrayBuffer; there is no Blob here. */
    binaryType = "arraybuffer";
    readyState: number = CONNECTING;
    bufferedAmount = 0;
    protocol = "";
    onopen: Handler = null;
    onmessage: Handler = null;
    onerror: Handler = null;
    onclose: Handler = null;
    readonly #id: number;
    /** Sizes of the messages the host has not sent yet, oldest first. */
    readonly #unsent: number[] = [];

    constructor(
      url: unknown,
      protocols: string | ReadonlyArray<string> = [],
      options: { readonly headers?: Readonly<Record<string, string>> } = {},
    ) {
      super();
      const target = new URL(String(url));
      if (target.protocol === "http:") target.protocol = "ws:";
      if (target.protocol === "https:") target.protocol = "wss:";
      if (target.protocol !== "ws:" && target.protocol !== "wss:") {
        throw namedError("SyntaxError", `${target.protocol} is not a WebSocket scheme.`);
      }
      target.hash = "";
      this.url = target.href;
      this.#id = nextId;
      nextId += 1;
      sockets.set(this.#id, this);
      host.socketOpen(
        this.#id,
        this.url,
        typeof protocols === "string" ? [protocols] : [...protocols],
        options.headers ?? {},
      );
    }

    send(data: string | ArrayBuffer | ArrayBufferView) {
      if (this.readyState === CONNECTING) {
        throw namedError("InvalidStateError", "The WebSocket is still connecting.");
      }
      const payload = typeof data === "string" ? data : bytesOf(data);
      // UTF-16 length for text, which is close enough for backpressure.
      this.bufferedAmount += payload.length;
      if (this.readyState !== OPEN) return;
      this.#unsent.push(payload.length);
      host.socketSend(this.#id, payload);
    }

    noteSent() {
      this.bufferedAmount -= this.#unsent.shift() ?? 0;
    }

    close(code = 1000, reason = "") {
      if (code !== 1000 && !(code >= 3000 && code <= 4999)) {
        throw namedError("InvalidAccessError", `${code} is not a close code an app may send.`);
      }
      if (new TextEncoder().encode(reason).length > MAX_REASON_BYTES) {
        throw namedError("SyntaxError", "The close reason is too long.");
      }
      if (this.readyState >= CLOSING) return;
      this.readyState = CLOSING;
      host.socketClose(this.#id, code, reason);
    }
  }

  const callbacks: Pick<
    HostCallbacks,
    "socketClosed" | "socketMessage" | "socketOpened" | "socketSent"
  > = {
    socketOpened: (id, protocol) => {
      const socket = sockets.get(id);
      if (socket?.readyState !== CONNECTING) return;
      socket.readyState = OPEN;
      socket.protocol = protocol;
      socket.dispatchEvent(new HostBasicEvent("open"));
    },
    socketMessage: (id, data) => {
      const socket = sockets.get(id);
      if (socket?.readyState === OPEN) socket.dispatchEvent(new HostMessageEvent(data));
    },
    socketSent: (id) => sockets.get(id)?.noteSent(),
    socketClosed: (id, code, reason, clean) => {
      const socket = sockets.get(id);
      if (!socket) return;
      sockets.delete(id);
      socket.readyState = CLOSED;
      if (!clean) socket.dispatchEvent(new HostBasicEvent("error"));
      socket.dispatchEvent(new HostCloseEvent(code, reason, clean));
    },
  };
  return { WebSocket: HostWebSocket, callbacks };
}
