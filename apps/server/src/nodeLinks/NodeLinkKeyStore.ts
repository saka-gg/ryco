/**
 * NodeLinkKeyStore - the private halves of this node's link keys (`nodeLinkKeys.ts`), in the
 * platform's protected store, like the node's Hub identity keys.
 *
 * `prepare` makes a link's key and keeps it in memory, for as long as an invite lasts, until the
 * link is added (`commit`); a key the owner never used is never written. The store is opened on
 * first use, by an owner's action, never at startup: on macOS opening it can ask for the login
 * keychain.
 *
 * @module NodeLinkKeyStore
 */
import { createHash } from "node:crypto";
import { join } from "node:path";

import {
  NODE_LINK_INVITE_TTL_MINUTES,
  type NodeLinkId,
  type NodeLinkKey,
} from "@ryco/contracts/node-links";
import { Context, Effect, Layer, Schema } from "effect";

import { ServerConfig } from "../config.ts";
import {
  makeProtectedSecretStore,
  type ProtectedSecretStore,
} from "../hubIdentity/ProtectedSecretStore.ts";
import { generateNodeLinkKey, nodeLinkPublicKeyOf } from "./nodeLinkKeys.ts";

/** The protected store's service for link keys. */
export const NODE_LINK_KEY_SECRET_SERVICE = "ryco.node.links";

export class NodeLinkKeyStoreError extends Schema.TaggedError<NodeLinkKeyStoreError>()(
  "NodeLinkKeyStoreError",
  { detail: Schema.String },
) {}

export interface NodeLinkKeyStoreShape {
  /** Makes the link's key once per pending invite and answers its public half. */
  readonly prepare: (linkId: NodeLinkId) => Effect.Effect<NodeLinkKey, NodeLinkKeyStoreError>;
  /** Writes the link's pending key to the protected store; null when none is pending. */
  readonly commit: (linkId: NodeLinkId) => Effect.Effect<NodeLinkKey | null, NodeLinkKeyStoreError>;
  /** The link key's private half (PKCS#8), or null when the link has none. */
  readonly read: (linkId: NodeLinkId) => Effect.Effect<Uint8Array | null, NodeLinkKeyStoreError>;
  readonly remove: (linkId: NodeLinkId) => Effect.Effect<void, NodeLinkKeyStoreError>;
}

export class NodeLinkKeyStore extends Context.Service<NodeLinkKeyStore, NodeLinkKeyStoreShape>()(
  "ryco/nodeLinks/NodeLinkKeyStore",
) {}

const PENDING_TTL_MS = NODE_LINK_INVITE_TTL_MINUTES * 60_000;

/** Protected-store names are lowercase; a link id is not, so the name is its digest. */
const secretName = (linkId: NodeLinkId) =>
  `link-key-${createHash("sha256").update(linkId).digest("hex")}`;

const failure = (detail: string) => () =>
  new NodeLinkKeyStoreError({ detail: `${detail}: the protected store is unavailable.` });

export const makeNodeLinkKeyStore = (open: () => Promise<ProtectedSecretStore>) =>
  Effect.sync(() => {
    let opened: Promise<ProtectedSecretStore> | undefined;
    const store = () => {
      opened ??= open().catch((error: unknown) => {
        opened = undefined;
        throw error;
      });
      return opened;
    };
    const pending = new Map<
      NodeLinkId,
      { readonly key: Uint8Array; readonly publicKey: NodeLinkKey; readonly expiresAt: number }
    >();
    const prune = (now: number) => {
      for (const [linkId, entry] of pending) {
        if (entry.expiresAt <= now) {
          entry.key.fill(0);
          pending.delete(linkId);
        }
      }
    };

    return NodeLinkKeyStore.of({
      prepare: (linkId) =>
        Effect.sync(() => {
          const now = Date.now();
          prune(now);
          // A repeated prepare must not replace a key the target may already have pinned.
          const existing = pending.get(linkId);
          if (existing !== undefined) return existing.publicKey;
          const generated = generateNodeLinkKey();
          pending.set(linkId, {
            key: generated.privateKeyPkcs8,
            publicKey: generated.publicKey,
            expiresAt: now + PENDING_TTL_MS,
          });
          return generated.publicKey;
        }),
      commit: (linkId) =>
        Effect.suspend(() => {
          prune(Date.now());
          const entry = pending.get(linkId);
          if (entry === undefined) return Effect.succeed(null);
          return Effect.tryPromise({
            try: async () => {
              const secrets = await store();
              await secrets.remove(secretName(linkId));
              await secrets.create(secretName(linkId), entry.key);
            },
            catch: failure("Could not keep the link key"),
          }).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                entry.key.fill(0);
                pending.delete(linkId);
              }),
            ),
            Effect.as(entry.publicKey),
          );
        }),
      read: (linkId) =>
        Effect.tryPromise({
          try: async () => (await store()).get(secretName(linkId)),
          catch: failure("Could not read the link key"),
        }).pipe(
          // A key that is not one is no key: the link then cannot use the Hub.
          Effect.map((key) => {
            if (key === null) return null;
            try {
              nodeLinkPublicKeyOf(key);
              // The caller's copy, which it erases after use; never the store's own bytes.
              return Uint8Array.from(key);
            } catch {
              return null;
            }
          }),
        ),
      remove: (linkId) =>
        Effect.sync(() => {
          pending.get(linkId)?.key.fill(0);
          pending.delete(linkId);
        }).pipe(
          Effect.andThen(
            Effect.tryPromise({
              try: async () => (await store()).remove(secretName(linkId)),
              catch: failure("Could not remove the link key"),
            }),
          ),
        ),
    });
  });

export const NodeLinkKeyStoreLive: Layer.Layer<NodeLinkKeyStore, never, ServerConfig> =
  Layer.effect(
    NodeLinkKeyStore,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      return yield* makeNodeLinkKeyStore(() =>
        makeProtectedSecretStore({
          service: NODE_LINK_KEY_SECRET_SERVICE,
          fileRoot: join(config.secretsDir, "node-links"),
          // The same rule as the node's Hub identity: a plain file only when the operator said so.
          allowFileFallback: config.hubConnector?.allowFileSecretStore ?? false,
        }),
      );
    }),
  );

/** Link keys in memory only, for tests and for nodes that keep no links through the Hub. */
export const NodeLinkKeyStoreMemory: Layer.Layer<NodeLinkKeyStore> = Layer.effect(
  NodeLinkKeyStore,
  Effect.suspend(() => {
    const secrets = new Map<string, Uint8Array>();
    return makeNodeLinkKeyStore(async () => ({
      backend: "permissioned-file",
      get: async (name) => secrets.get(name) ?? null,
      create: async (name, value) => {
        secrets.set(name, Uint8Array.from(value));
      },
      remove: async (name) => {
        secrets.delete(name);
      },
    }));
  }),
);
