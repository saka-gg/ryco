import * as Effect from "effect/Effect";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { describe, expect, it, vi } from "vite-plus/test";

import { lazyRpcGroup, lazyRpcGroupView } from "./lazyRpcGroup.ts";
import type { WsTransport } from "./wsTransport.ts";

const Ping = Rpc.make("test.ping", { payload: Schema.Struct({}), success: Schema.String });
const TestGroup = RpcGroup.make(Ping);

function fakeTransport() {
  const request = vi.fn(
    (invoke: (client: Record<string, () => Effect.Effect<string>>) => Effect.Effect<string>) =>
      Effect.runPromise(invoke({ "test.ping": () => Effect.succeed("pong") })),
  );
  const unsubscribe = vi.fn();
  const subscribe = vi.fn(() => unsubscribe);
  const withClient = vi.fn(() => ({ request, subscribe }));
  return {
    transport: { withClient } as unknown as Pick<WsTransport, "withClient">,
    withClient,
    subscribe,
    unsubscribe,
  };
}

describe("lazyRpcGroup", () => {
  it("loads the group once, with its first call, and builds one client factory per group", async () => {
    const load = vi.fn(() => Promise.resolve(TestGroup));
    const group = lazyRpcGroup(load);
    const first = fakeTransport();
    const second = fakeTransport();
    expect(load).not.toHaveBeenCalled();

    await expect(
      lazyRpcGroupView(first.transport, group).request((client) => client["test.ping"]({})),
    ).resolves.toBe("pong");
    await lazyRpcGroupView(second.transport, group).request((client) => client["test.ping"]({}));

    expect(load).toHaveBeenCalledTimes(1);
    // Both connections build their client from the same factory: the transport keys
    // its per-session clients by it.
    expect(first.withClient.mock.calls[0]).toEqual(second.withClient.mock.calls[0]);
  });

  it("fails a call whose load failed and loads again on the next one", async () => {
    const load = vi
      .fn<() => Promise<typeof TestGroup>>()
      .mockRejectedValueOnce(new Error("chunk gone"))
      .mockResolvedValue(TestGroup);
    const view = lazyRpcGroupView(fakeTransport().transport, lazyRpcGroup(load));

    await expect(view.request((client) => client["test.ping"]({}))).rejects.toThrow("chunk gone");
    await expect(view.request((client) => client["test.ping"]({}))).resolves.toBe("pong");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("opens a subscription once loaded, never after its unsubscribe, and reports a failed load", async () => {
    const loaded = fakeTransport();
    const view = lazyRpcGroupView(
      loaded.transport,
      lazyRpcGroup(() => Promise.resolve(TestGroup)),
    );
    const stop = view.subscribe(() => Stream.empty, vi.fn());
    await vi.waitFor(() => expect(loaded.subscribe).toHaveBeenCalledTimes(1));
    stop();
    expect(loaded.unsubscribe).toHaveBeenCalledTimes(1);

    const early = fakeTransport();
    const earlyView = lazyRpcGroupView(
      early.transport,
      lazyRpcGroup(() => Promise.resolve(TestGroup)),
    );
    earlyView.subscribe(() => Stream.empty, vi.fn())();
    await vi.waitFor(() => expect(early.withClient).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(early.subscribe).not.toHaveBeenCalled();

    const onError = vi.fn();
    const failing = lazyRpcGroupView(
      fakeTransport().transport,
      lazyRpcGroup(() => Promise.reject(new Error("offline"))),
    );
    failing.subscribe(() => Stream.empty, vi.fn(), { onError });
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("failed"));
  });
});
