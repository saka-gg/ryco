/**
 * How every client connection of the node serves its RPCs: the main socket, the device socket and
 * the relay's byte sessions.
 *
 * @module ws/rpcServerOptions
 */
import { Effect } from "effect";

export const rpcServerOptions = (input: {
  readonly transport: "websocket" | "byte-session";
  /** A socket of its own beside the main one. */
  readonly channel?: "device";
}) => ({
  /**
   * A handler that crashes fails its own request (`containHandlerThrows` covers one that throws).
   * By default the RpcServer reports the crash to the whole connection: the client then fails
   * every request in flight and ends its live subscriptions, some of them until it reconnects.
   */
  disableFatalDefects: true,
  spanPrefix: input.channel === undefined ? "ws.rpc" : `${input.channel}.ws.rpc`,
  spanAttributes: {
    "rpc.transport": input.transport,
    "rpc.system": "effect-rpc",
    ...(input.channel === undefined ? {} : { "rpc.channel": input.channel }),
  },
});

/**
 * The handlers, each failing its own request when it throws before it returns its effect or
 * stream. The RpcServer calls them outside the request, so such a throw would reach the whole
 * connection despite `disableFatalDefects`.
 */
export const containHandlerThrows = <Handlers extends object>(handlers: Handlers): Handlers =>
  Object.fromEntries(
    Object.entries(handlers).map(([tag, handler]: [string, (...args: unknown[]) => unknown]) => [
      tag,
      (...args: unknown[]) => {
        try {
          return handler(...args);
        } catch (error) {
          return Effect.die(error);
        }
      },
    ]),
  ) as Handlers;
