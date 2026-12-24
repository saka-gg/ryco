/**
 * The globals both phone apps provide beyond the shared runtime's `contractsGlobals.d.ts`: React
 * Native in the Expo app, `src/host/polyfills` in the SwiftUI one. Seen only by the program that
 * ships; the test program has the DOM library.
 */
declare var crypto: {
  getRandomValues<Bytes extends ArrayBufferView>(target: Bytes): Bytes;
};

/** Both sockets take request headers as a third argument. */
declare var WebSocket: new (
  url: string,
  protocols?: string | string[],
  options?: { readonly headers: Readonly<Record<string, string>> },
) => WebSocket;

declare function setInterval(callback: () => void, delay: number): number;
declare function clearInterval(intervalId: number): void;
declare function queueMicrotask(callback: () => void): void;
