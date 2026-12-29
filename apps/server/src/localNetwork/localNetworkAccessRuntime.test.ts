import * as Http from "node:http";
import { AuthSessionId, DEFAULT_SERVER_SETTINGS, type AuthClientSession } from "@ryco/contracts";
import { DateTime, Effect, Layer } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import { SessionCredentialService } from "../auth/Services/SessionCredentialService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  createLocalNetworkAccessRuntime,
  LOCAL_NETWORK_UNLINKED_MS,
} from "./localNetworkAccessRuntime.ts";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const run of cleanups.splice(0)) await run();
});

const session = (subject: string): AuthClientSession => ({
  sessionId: AuthSessionId.make(subject),
  subject,
  role: "client",
  method: "bearer-session-token",
  client: { deviceType: "desktop" },
  issuedAt: DateTime.makeUnsafe(0),
  expiresAt: DateTime.makeUnsafe(1),
  lastConnectedAt: null,
  connected: false,
  current: false,
});

function node() {
  const state = {
    enabled: true,
    subjects: [] as string[],
    addresses: ["127.0.0.1"] as ReadonlyArray<string>,
    nowMs: 1_000_000,
    secrets: new Map<string, Uint8Array>(),
  };
  const services = Layer.mergeAll(
    Layer.mock(ServerSecretStore)({
      get: (name) => Effect.sync(() => state.secrets.get(name) ?? null),
      set: (name, value) => Effect.sync(() => void state.secrets.set(name, value)),
    }),
    Layer.mock(SessionCredentialService)({
      cookieName: "session",
      legacyCookieNames: [],
      listActive: () => Effect.sync(() => state.subjects.map(session)),
    }),
    Layer.mock(ServerSettingsService)({
      getSettings: Effect.sync(() => ({
        ...DEFAULT_SERVER_SETTINGS,
        localNetworkConnections: state.enabled,
      })),
    }),
  );
  let watching: (() => Promise<void>) | null = null;
  const start = () => {
    const runtime = createLocalNetworkAccessRuntime({
      server: Http.createServer(),
      run: (effect) => Effect.runPromise(Effect.provide(effect, services)),
      readAddresses: () => state.addresses,
      nowMs: () => state.nowMs,
      every: (_ms, run) => {
        watching = run;
        return () => {
          watching = null;
        };
      },
      acceptsPeer: () => true,
    });
    cleanups.push(runtime.close);
    return runtime;
  };
  return { state, start, look: async () => watching?.(), watches: () => watching !== null };
}

describe("when the local network addresses are open", () => {
  it("opens them for a device that asks, with one certificate and port across restarts", async () => {
    const { state, start } = node();
    const first = start();
    expect(first.origins()).toEqual([]);
    const opened = await first.open();
    expect(opened?.addresses).toHaveLength(1);
    const url = new URL(opened!.addresses[0]!.httpBaseUrl);
    expect(url.protocol).toBe("https:");
    expect(opened!.addresses[0]!.wsBaseUrl).toBe(`wss://${url.host}`);
    expect(first.origins()).toEqual([url.origin]);
    await first.close();
    expect(first.origins()).toEqual([]);

    // Nobody linked: the next start stays closed. With a linked device it opens as it was.
    const second = start();
    await second.resume();
    expect(second.origins()).toEqual([]);
    state.subjects = ["hub-linked"];
    await second.resume();
    expect(second.origins()).toEqual([url.origin]);
    expect(await second.open()).toEqual(opened);
  });

  it("closes them once no linked device is left, and follows the machine's networks", async () => {
    const { state, start, look, watches } = node();
    state.subjects = ["one-time-token", "hub-linked"];
    const runtime = start();
    const origin = (await runtime.open())!.addresses[0]!.httpBaseUrl;
    state.nowMs += LOCAL_NETWORK_UNLINKED_MS;
    await look();
    expect(runtime.origins()).toEqual([origin]);
    state.addresses = [];
    await look();
    expect(runtime.origins()).toEqual([]);
    state.addresses = ["127.0.0.1"];
    await look();
    expect(runtime.origins()).toEqual([origin]);
    state.subjects = ["one-time-token"];
    await look();
    expect(runtime.origins()).toEqual([]);
    expect(watches()).toBe(false);
  });

  it("gives a device that asked some time to link before they close", async () => {
    const { state, start, look } = node();
    const runtime = start();
    await runtime.open();
    state.nowMs += LOCAL_NETWORK_UNLINKED_MS - 1;
    await look();
    expect(runtime.origins()).toHaveLength(1);
    state.nowMs += 1;
    await look();
    expect(runtime.origins()).toEqual([]);
  });

  it("stays closed, and closes what is open, while the owner turned it off", async () => {
    const { state, start, look } = node();
    const runtime = start();
    const opened = await runtime.open();
    state.enabled = false;
    await look();
    expect(runtime.origins()).toEqual([]);
    expect(await runtime.open()).toBeNull();
    // Turned on again, it is where the linked devices know it, without being asked.
    state.enabled = true;
    await look();
    expect(runtime.origins()).toEqual([opened!.addresses[0]!.httpBaseUrl]);
    expect(await runtime.open()).toEqual(opened);
  });
});
