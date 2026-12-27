/**
 * LocalNetworkAccess - Whether, and where, this node answers the account's own
 * devices on its local network (`docs/environment-routes.md`).
 *
 * Nothing listens until such a device asks for the addresses over the relay.
 * They then stay open while a device holds a session linked that way, also
 * across a restart, and close when the last one ended or the owner turned
 * local network connections off. The listener and the certificate load with
 * the first request, never at boot.
 */
import type { AuthLocalNetworkAccess } from "@ryco/contracts";
import { Context, Effect, Layer } from "effect";
import type * as Http from "node:http";

import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import { SessionCredentialService } from "../auth/Services/SessionCredentialService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { LocalNetworkAccessPorts } from "./localNetworkAccessRuntime.ts";

/** The node's HTTP server where Node runs it; the Bun runtime has none to hand on to. */
export class NodeHttpListener extends Context.Service<
  NodeHttpListener,
  { readonly server: Http.Server | null }
>()("ryco/localNetwork/NodeHttpListener") {}

export interface LocalNetworkAccessShape {
  /** Opens the addresses for a device that may use them, and names them; `null` when there are none. */
  readonly open: Effect.Effect<AuthLocalNetworkAccess | null>;
  /** The origins it answers at now, for the identity proof. */
  readonly origins: Effect.Effect<ReadonlyArray<string>>;
}

export class LocalNetworkAccess extends Context.Service<
  LocalNetworkAccess,
  LocalNetworkAccessShape
>()("ryco/localNetwork/LocalNetworkAccess") {}

export const LocalNetworkAccessLive = Layer.effect(
  LocalNetworkAccess,
  Effect.gen(function* () {
    const { server } = yield* NodeHttpListener;
    if (server === null) return { open: Effect.succeed(null), origins: Effect.succeed([]) };
    const context = yield* Effect.context<
      ServerSecretStore | SessionCredentialService | ServerSettingsService
    >();
    const ports: LocalNetworkAccessPorts = { server, run: Effect.runPromiseWith(context) };
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() => {
        let loaded: Promise<
          import("./localNetworkAccessRuntime.ts").LocalNetworkAccessRuntime
        > | null = null;
        return {
          current: () => loaded,
          load: () =>
            (loaded ??= import("./localNetworkAccessRuntime.ts").then((module) =>
              module.createLocalNetworkAccessRuntime(ports),
            )),
        };
      }),
      ({ current }) =>
        Effect.promise(async () => {
          await (await current()?.catch(() => null))?.close();
        }),
    );
    // A device linked before this start keeps its route.
    const secrets = yield* ServerSecretStore;
    yield* secrets.get("local-network-certificate").pipe(
      Effect.flatMap((stored) =>
        stored === null ? Effect.void : Effect.promise(async () => (await runtime.load()).resume()),
      ),
      Effect.catchCause((cause) => Effect.logWarning("local network not reopened", { cause })),
      Effect.forkScoped,
    );
    return {
      open: Effect.promise(async () =>
        (await runtime.load()).open().catch((): AuthLocalNetworkAccess | null => null),
      ),
      origins: Effect.promise(async () => {
        const opened = runtime.current();
        return opened === null ? [] : (await opened).origins();
      }),
    };
  }),
);
