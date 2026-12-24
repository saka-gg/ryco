import type { GlobalsCallbacks, NativeHost } from "../native.ts";
import { HostAbortController, HostAbortSignal } from "./abort.ts";
import { createConsole } from "./console.ts";
import { createCrypto } from "./crypto.ts";
import { HostBasicEvent, HostEventTarget, setListenerErrorReporter } from "./events.ts";
import { createFetch, HostHeaders, HostResponse } from "./fetch.ts";
import { atob, btoa, createTextCodecs } from "./text.ts";
import { createTimers } from "./timers.ts";
import { createUrlClasses } from "./url.ts";
import { createWebSocket } from "./webSocket.ts";

/**
 * Puts the standard globals the runtime uses on `target` and returns what the
 * host calls back into. Nothing already there is replaced except `console`
 * (JavaScriptCore's writes nowhere), so a newer engine's own version wins.
 */
export function installHostGlobals(
  target: Record<PropertyKey, unknown>,
  host: NativeHost,
): GlobalsCallbacks {
  const report = (error: unknown) =>
    host.reportError(
      error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      error instanceof Error ? (error.stack ?? "") : "",
    );
  setListenerErrorReporter(report);

  const timers = createTimers(host, report);
  const network = createFetch(host);
  const sockets = createWebSocket(host);
  const startedAt = Date.now() - host.now();

  const globals: Record<string, unknown> = {
    ...timers.globals,
    ...createTextCodecs(host),
    ...createUrlClasses(host),
    queueMicrotask: (callback: () => void) => {
      void Promise.resolve().then(callback).catch(report);
    },
    atob,
    btoa,
    crypto: createCrypto(host),
    performance: { now: () => host.now(), timeOrigin: startedAt },
    Event: HostBasicEvent,
    EventTarget: HostEventTarget,
    AbortController: HostAbortController,
    AbortSignal: HostAbortSignal,
    fetch: network.fetch,
    Headers: HostHeaders,
    Response: HostResponse,
    WebSocket: sockets.WebSocket,
  };
  for (const [name, value] of Object.entries(globals)) {
    if (target[name] !== undefined) continue;
    Object.defineProperty(target, name, { value, writable: true, configurable: true });
  }
  Object.defineProperty(target, "console", {
    value: createConsole(host),
    writable: true,
    configurable: true,
  });
  for (const name of ["dispose", "asyncDispose"]) {
    if (name in Symbol) continue;
    Object.defineProperty(Symbol, name, { value: Symbol.for(`Symbol.${name}`) });
  }

  return { timerFired: timers.timerFired, ...network.callbacks, ...sockets.callbacks };
}
