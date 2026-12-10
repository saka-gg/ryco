import type * as Effect from "effect/Effect";
import * as RpcClient from "effect/rpc/RpcClient";
import type { RpcClientError } from "effect/rpc/RpcClientError";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import type * as Scope from "effect/Scope";

import type { RpcTransportClientView, WsTransport } from "./wsTransport.ts";

/** The client of one RPC group, as `RpcClient.make(group)` builds it. */
export type RpcGroupClient<Group> =
  Group extends RpcGroup.RpcGroup<infer Rpcs> ? RpcClient.RpcClient<Rpcs, RpcClientError> : never;

type GroupClientFactory<Group> = Effect.Effect<
  RpcGroupClient<Group>,
  never,
  RpcClient.Protocol | Scope.Scope
>;

/**
 * One RPC group whose schemas load with its first call instead of with the app.
 * `load` imports the contracts module that defines the group; the group's client is
 * built once per group and then once per connection session on the socket the
 * connection already has (`WsTransport.withClient`). Its module is an `import()`
 * boundary, so the bundler keeps those schemas out of boot.
 */
export interface LazyRpcGroup<Group> {
  readonly load: () => Promise<Group>;
}

export function lazyRpcGroup<Group extends RpcGroup.RpcGroup<any>>(
  load: () => Promise<Group>,
): LazyRpcGroup<Group> {
  let loading: Promise<Group> | null = null;
  return {
    // A failed load (a deploy replaced the chunk, a dropped request) fails that call;
    // the next call loads again.
    load: () =>
      (loading ??= load().catch((error: unknown) => {
        loading = null;
        throw error;
      })),
  };
}

const factories = new WeakMap<object, GroupClientFactory<unknown>>();

function factoryOf<Group extends RpcGroup.RpcGroup<any>>(group: Group): GroupClientFactory<Group> {
  let factory = factories.get(group) as GroupClientFactory<Group> | undefined;
  if (factory === undefined) {
    factory = RpcClient.make(group) as unknown as GroupClientFactory<Group>;
    factories.set(group, factory as GroupClientFactory<unknown>);
  }
  return factory;
}

/**
 * The requests and subscriptions of one lazily loaded group on `transport`. A
 * request waits for the group's module; a subscription returns its unsubscribe at
 * once and opens the stream when the module is there, or reports `"failed"` through
 * `onError` when it cannot load.
 */
export function lazyRpcGroupView<Group extends RpcGroup.RpcGroup<any>>(
  transport: Pick<WsTransport, "withClient">,
  group: LazyRpcGroup<Group>,
): RpcTransportClientView<RpcGroupClient<Group>> {
  const view = () =>
    group.load().then((loaded) => transport.withClient<RpcGroupClient<Group>>(factoryOf(loaded)));
  return {
    request: (execute, options) => view().then((client) => client.request(execute, options)),
    subscribe: (connect, listener, options) => {
      let active = true;
      let unsubscribe: (() => void) | null = null;
      void view().then(
        (client) => {
          if (active) unsubscribe = client.subscribe(connect, listener, options);
        },
        () => {
          if (active) options?.onError?.("failed");
        },
      );
      return () => {
        active = false;
        unsubscribe?.();
      };
    },
  };
}
