/**
 * NodeLinksDeferred - this node's links, loaded on first use.
 *
 * The implementation (`NodeLinks.ts`: invites, the connection pool, the Hub relay client) loads
 * with `import()` and is built (`onFirstUse`) the first time an owner manages links, an agent acts
 * on a linked node, or a delegated task there is followed, so it stays off the server's boot path
 * (serverBundleBoundaries.test.ts). The background renewal runs here and loads it only on a node
 * that acts through a link.
 *
 * @module NodeLinksDeferred
 */
import { Effect, Layer, type Scope } from "effect";

import type { ServerConfig } from "../config.ts";
import { onFirstUse } from "../onFirstUse.ts";
import type { NodeLinkKeyStore } from "./NodeLinkKeyStore.ts";
import { NodeLinkStore } from "./NodeLinkStore.ts";
import type { NodeLinksRequirements } from "./NodeLinks.ts";
import { forkNodeLinkRenewal, NodeLinks, type NodeLinksShape } from "./NodeLinksService.ts";

/** What the implementation modules give this layer; a test passes its own. */
export interface NodeLinksModule {
  readonly makeNodeLinks: Effect.Effect<NodeLinksShape, never, NodeLinksRequirements>;
  /** The link keys' store (the Keychain or the protected file store), built with the links. */
  readonly NodeLinkKeyStoreLive: Layer.Layer<NodeLinkKeyStore, never, ServerConfig>;
}

const loadNodeLinksModule = (): Promise<NodeLinksModule> =>
  Promise.all([import("./NodeLinks.ts"), import("./NodeLinkKeyStore.ts")]).then(
    ([links, keys]) => ({
      makeNodeLinks: links.makeNodeLinks,
      NodeLinkKeyStoreLive: keys.NodeLinkKeyStoreLive,
    }),
  );

/** What the layer captures at boot: the links' requirements but their key store, which loads with them. */
export type NodeLinksDeferredRequirements =
  | Exclude<NodeLinksRequirements, NodeLinkKeyStore>
  | ServerConfig;

export const makeNodeLinksDeferred = Effect.fnUntraced(function* (
  load: () => Promise<NodeLinksModule> = loadNodeLinksModule,
) {
  const context = yield* Effect.context<NodeLinksDeferredRequirements>();
  const loaded = yield* onFirstUse(
    Effect.promise(load).pipe(
      // The key store is built in the layer's scope, so it lives as long as the links.
      Effect.flatMap((module) =>
        Layer.build(module.NodeLinkKeyStoreLive).pipe(
          Effect.flatMap((keys) => module.makeNodeLinks.pipe(Effect.provideContext(keys))),
        ),
      ),
      Effect.provideContext(context),
    ),
  );
  const store = yield* NodeLinkStore;
  // Renewal needs the implementation only where there is an outbound link to renew.
  yield* forkNodeLinkRenewal(
    store.listOutbound.pipe(
      Effect.flatMap((links) =>
        links.length === 0
          ? Effect.void
          : Effect.flatMap(loaded, (links) => links.renewDueSessions),
      ),
    ),
  );
  const outboundFor: NodeLinksShape["outboundFor"] = (peerEnvironmentId) =>
    Effect.flatMap(loaded, (links) => links.outboundFor(peerEnvironmentId));

  return NodeLinks.of({
    list: Effect.flatMap(loaded, (links) => links.list),
    prepareOutbound: (input) => Effect.flatMap(loaded, (links) => links.prepareOutbound(input)),
    prepareInbound: (input) => Effect.flatMap(loaded, (links) => links.prepareInbound(input)),
    addOutbound: (input) => Effect.flatMap(loaded, (links) => links.addOutbound(input)),
    updateOutbound: (input) => Effect.flatMap(loaded, (links) => links.updateOutbound(input)),
    removeOutbound: (linkId) => Effect.flatMap(loaded, (links) => links.removeOutbound(linkId)),
    removeInbound: (linkId) => Effect.flatMap(loaded, (links) => links.removeInbound(linkId)),
    outboundFor,
    renewDueSessions: Effect.flatMap(loaded, (links) => links.renewDueSessions),
    withPeer: (linkId, use) => Effect.flatMap(loaded, (links) => links.withPeer(linkId, use)),
  });
});

export const NodeLinksDeferredLive: Layer.Layer<
  NodeLinks,
  never,
  Exclude<NodeLinksDeferredRequirements, Scope.Scope>
> = Layer.effect(NodeLinks, makeNodeLinksDeferred());
