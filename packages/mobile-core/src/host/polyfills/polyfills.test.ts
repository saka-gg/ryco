import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { HostCallbacks, NativeHost } from "../native.ts";
import { installHostGlobals } from "./install.ts";

type Globals = Record<string, never> & {
  readonly atob: typeof atob;
  readonly btoa: typeof btoa;
  readonly AbortController: typeof AbortController;
  readonly fetch: typeof fetch;
  readonly setInterval: typeof setInterval;
  readonly clearInterval: typeof clearInterval;
  readonly setTimeout: typeof setTimeout;
  readonly TextDecoder: typeof TextDecoder;
  readonly TextEncoder: typeof TextEncoder;
  readonly URL: typeof URL;
  readonly WebSocket: new (url: string, protocols?: string[], options?: unknown) => WebSocket;
};

const buffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

/** The primitives as the Swift host provides them, on Node's own. */
function install() {
  const host = {
    now: () => 0,
    log: vi.fn(),
    reportError: vi.fn(),
    setTimer: vi.fn(),
    clearTimer: vi.fn(),
    fillRandom: vi.fn(),
    randomUUID: () => "id",
    utf8Encode: (value: string) => buffer(new TextEncoder().encode(value)),
    utf8Decode: (bytes: Uint8Array, fatal: boolean) => {
      try {
        return new TextDecoder("utf-8", { fatal, ignoreBOM: true }).decode(bytes);
      } catch {
        return null;
      }
    },
    domainToAscii: (name: string) => new URL(`http://${name}/`).hostname,
    fetchStart: vi.fn(),
    fetchAbort: vi.fn(),
    socketOpen: vi.fn(),
    socketSend: vi.fn(),
    socketClose: vi.fn(),
    crypto: {
      x25519PublicKey: vi.fn(),
      x25519SharedSecret: vi.fn(),
      ed25519Verify: vi.fn(),
      p256Verify: vi.fn(),
      chachaSeal: vi.fn(),
      chachaOpen: vi.fn(),
    },
    send: vi.fn(),
    callService: vi.fn(),
  } satisfies NativeHost;
  const target: Record<PropertyKey, unknown> = {};
  const callbacks = installHostGlobals(target, host);
  return { callbacks, globals: target as Globals, host };
}

let host: ReturnType<typeof install>["host"];
let callbacks: HostCallbacks;
let globals: Globals;
beforeEach(() => {
  ({ callbacks, globals, host } = install());
});

describe("URL", () => {
  it.each([
    ["http://127.0.0.1:14514/pair#token=ABC"],
    ["HTTPS://User:pa%20ss@Example.COM:443/a/../b?q=1&q=2#x"],
    ["http://[::1]:80/"],
    ["http://münchen.example/ä?ö#ü"],
    ["ryco-native://pair?pairingUrl=http%3A%2F%2Fa.local%3A1%2Fpair%23token%3Dx"],
    ["/api", "http://studio.local:3000/x/y"],
    ["not a url"],
    ["http://"],
    ["http://a b/"],
  ])("parses %s as Node does", (url, base?: string) => {
    const read = (Url: typeof URL) => {
      try {
        const { href, origin, host: name, pathname, search, hash, username } = new Url(url, base);
        return { href, origin, name, pathname, search, hash, username };
      } catch {
        return "invalid";
      }
    };
    expect(read(globals.URL)).toEqual(read(URL));
  });

  it("writes the fragment and the query back", () => {
    const url = new globals.URL("http://a.local/pair");
    url.hash = "token=x y";
    url.searchParams.set("q", "a&b");
    expect(url.href).toBe("http://a.local/pair?q=a%26b#token=x%20y");
  });
});

describe("text", () => {
  it("decodes a character split over two chunks", () => {
    const bytes = new globals.TextEncoder().encode("a😀b");
    const decoder = new globals.TextDecoder();
    const parts = [bytes.subarray(0, 3), bytes.subarray(3)].map((part) =>
      decoder.decode(part, { stream: true }),
    );
    expect(parts.join("") + decoder.decode()).toBe("a😀b");
  });

  it("drops a leading byte order mark and rejects bad bytes when fatal", () => {
    expect(new globals.TextDecoder().decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe("a");
    expect(() =>
      new globals.TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array([0xff])),
    ).toThrow(TypeError);
  });

  it("round-trips base64 as Node does", () => {
    for (const text of ["", "a", "ab", "abc", "\u00ff\u0000~"]) {
      expect(globals.btoa(text)).toBe(btoa(text));
      expect(globals.atob(btoa(text))).toBe(text);
    }
    expect(() => globals.atob("a")).toThrow("invalid characters");
  });
});

describe("timers", () => {
  it("runs a timeout once and an interval until it is cleared", () => {
    const once = vi.fn();
    globals.setTimeout(once, 5, "x");
    callbacks.timerFired(1);
    callbacks.timerFired(1);
    expect(once.mock.calls).toEqual([["x"]]);

    const often = vi.fn();
    const interval = globals.setInterval(often, 5);
    callbacks.timerFired(2);
    callbacks.timerFired(2);
    globals.clearInterval(interval);
    callbacks.timerFired(2);
    expect(often).toHaveBeenCalledTimes(2);
    expect(host.clearTimer).toHaveBeenCalledWith(2);
  });

  it("reports what a callback throws", () => {
    globals.setTimeout(() => {
      throw new Error("boom");
    }, 0);
    callbacks.timerFired(1);
    expect(host.reportError.mock.calls[0]?.[0]).toBe("Error: boom");
  });
});

describe("fetch", () => {
  it("answers with the body and headers", async () => {
    const answer = globals.fetch("http://a.local/x", { method: "post", body: "{}" });
    expect(host.fetchStart).toHaveBeenCalledWith(
      1,
      "http://a.local/x",
      "POST",
      { "content-type": "text/plain;charset=UTF-8" },
      "{}",
    );
    const body = buffer(new TextEncoder().encode('{"ok":true}'));
    callbacks.fetchCompleted(1, 201, "http://a.local/x", { "X-Id": "7" }, body);
    const response = await answer;
    expect([response.status, response.ok, response.headers.get("x-id")]).toEqual([201, true, "7"]);
  });

  it("rejects with the signal's reason and tells the host", async () => {
    const controller = new globals.AbortController();
    const answer = globals.fetch("http://a.local/", { signal: controller.signal });
    controller.abort();
    await expect(answer).rejects.toMatchObject({ name: "AbortError" });
    expect(host.fetchAbort).toHaveBeenCalledWith(1);
  });

  it("fails as a browser does when the machine is out of reach", async () => {
    const answer = globals.fetch("http://a.local/");
    callbacks.fetchFailed(1, "offline");
    await expect(answer).rejects.toThrow("Failed to fetch");
  });
});

describe("WebSocket", () => {
  let socket: WebSocket;
  const events: string[] = [];
  beforeEach(() => {
    socket = new globals.WebSocket("http://a.local/ws", ["ryco"], { headers: { "x-a": "1" } });
    for (const type of ["open", "message", "error", "close"]) {
      socket.addEventListener(type, () => events.push(type));
    }
  });
  afterEach(() => events.splice(0));

  it("opens with headers, sends, counts what is unsent, and closes once", () => {
    expect(host.socketOpen).toHaveBeenCalledWith(1, "ws://a.local/ws", ["ryco"], { "x-a": "1" });
    expect(() => socket.send("early")).toThrow("still connecting");
    callbacks.socketOpened(1, "ryco");
    socket.send("hello");
    expect(socket.bufferedAmount).toBe(5);
    callbacks.socketSent(1);
    expect(socket.bufferedAmount).toBe(0);
    callbacks.socketMessage(1, "hi");
    socket.close(1000, "done");
    callbacks.socketMessage(1, "late");
    callbacks.socketClosed(1, 1000, "done", true);
    callbacks.socketClosed(1, 1000, "done", true);
    expect(events).toEqual(["open", "message", "close"]);
    expect(socket.readyState).toBe(3);
  });

  it("reports a lost connection as an error and a close", () => {
    callbacks.socketOpened(1, "");
    callbacks.socketClosed(1, 1006, "", false);
    expect(events).toEqual(["open", "error", "close"]);
  });
});
