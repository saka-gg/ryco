/**
 * NodeLinkStore - this node's links (`docs/linked-nodes.md`), in memory and in
 * `<stateDir>/node-links.json` (mode 0600).
 *
 * The file holds no credential. An outbound link's session token lives in the
 * server secret store under `node-link-<linkId>`, written before the record
 * that refers to it and removed after it.
 *
 * The file is read once, when the store is built. An unreadable file starts
 * empty with a warning (links then have to be made again); a record that no
 * longer decodes is dropped on its own.
 *
 * @module NodeLinkStore
 */
import { IsoDateTime } from "@ryco/contracts";
import {
  NODE_LINK_MAX_PER_DIRECTION,
  NodeLinkEndpoint,
  type NodeLinkId,
  NodeLinkInbound,
  NodeLinkOutbound,
} from "@ryco/contracts/node-links";
import { Context, Effect, FileSystem, Layer, Option, Path, Ref, Schema } from "effect";
import * as Semaphore from "effect/Semaphore";

import { writeFileStringAtomically } from "../atomicWrite.ts";
import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";

export const NODE_LINK_STORE_FILE_NAME = "node-links.json";

const secretName = (linkId: NodeLinkId) => `node-link-${linkId}`;

/** An outbound link as stored: its view, every address to try, and when its session renewed. */
export const StoredOutboundLink = Schema.Struct({
  ...NodeLinkOutbound.fields,
  endpoints: Schema.Array(NodeLinkEndpoint),
  sessionRenewedAt: IsoDateTime,
});
export type StoredOutboundLink = typeof StoredOutboundLink.Type;

const PersistedNodeLinks = Schema.Struct({
  version: Schema.Literal(1),
  outbound: Schema.Array(Schema.Unknown),
  inbound: Schema.Array(Schema.Unknown),
});
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(PersistedNodeLinks));
const decodeOutbound = Schema.decodeUnknownOption(StoredOutboundLink);
const decodeInbound = Schema.decodeUnknownOption(NodeLinkInbound);

export class NodeLinkStoreError extends Schema.TaggedError<NodeLinkStoreError>()(
  "NodeLinkStoreError",
  { detail: Schema.String },
) {}

interface State {
  readonly outbound: ReadonlyArray<StoredOutboundLink>;
  readonly inbound: ReadonlyArray<NodeLinkInbound>;
}

export interface NodeLinkStoreShape {
  readonly listOutbound: Effect.Effect<ReadonlyArray<StoredOutboundLink>>;
  readonly listInbound: Effect.Effect<ReadonlyArray<NodeLinkInbound>>;
  readonly getOutbound: (linkId: NodeLinkId) => Effect.Effect<StoredOutboundLink | null>;
  readonly getInbound: (linkId: NodeLinkId) => Effect.Effect<NodeLinkInbound | null>;
  /** Writes the session token first, then the record; replaces a record with the same id. */
  readonly putOutbound: (
    link: StoredOutboundLink,
    sessionToken: string,
  ) => Effect.Effect<void, NodeLinkStoreError>;
  /** Changes a stored outbound link's record; null when there is none. */
  readonly updateOutbound: (
    linkId: NodeLinkId,
    update: (link: StoredOutboundLink) => StoredOutboundLink,
  ) => Effect.Effect<StoredOutboundLink | null, NodeLinkStoreError>;
  /** Replaces the session token of a stored outbound link (after a renewal). */
  readonly writeOutboundToken: (
    linkId: NodeLinkId,
    sessionToken: string,
  ) => Effect.Effect<void, NodeLinkStoreError>;
  readonly readOutboundToken: (
    linkId: NodeLinkId,
  ) => Effect.Effect<string | null, NodeLinkStoreError>;
  readonly removeOutbound: (linkId: NodeLinkId) => Effect.Effect<boolean, NodeLinkStoreError>;
  readonly putInbound: (link: NodeLinkInbound) => Effect.Effect<void, NodeLinkStoreError>;
  readonly updateInbound: (
    linkId: NodeLinkId,
    update: (link: NodeLinkInbound) => NodeLinkInbound,
  ) => Effect.Effect<NodeLinkInbound | null, NodeLinkStoreError>;
  readonly removeInbound: (linkId: NodeLinkId) => Effect.Effect<boolean, NodeLinkStoreError>;
}

export class NodeLinkStore extends Context.Service<NodeLinkStore, NodeLinkStoreShape>()(
  "ryco/nodeLinks/NodeLinkStore",
) {}

const storeError = (detail: string) => (cause: unknown) =>
  new NodeLinkStoreError({
    detail: `${detail}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const encodeState = (state: State): string =>
  `${JSON.stringify({ version: 1, outbound: state.outbound, inbound: state.inbound }, null, 2)}\n`;

const loadState = (filePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(filePath))) return { outbound: [], inbound: [] } satisfies State;
    const raw = yield* fs.readFileString(filePath);
    const decoded = yield* decodeFile(raw);
    const outbound = decoded.outbound.flatMap((record) => Option.toArray(decodeOutbound(record)));
    const inbound = decoded.inbound.flatMap((record) => Option.toArray(decodeInbound(record)));
    const dropped =
      decoded.outbound.length - outbound.length + decoded.inbound.length - inbound.length;
    if (dropped > 0) {
      yield* Effect.logWarning("node-links.records-dropped", { path: filePath, dropped });
    }
    return {
      outbound: outbound.slice(0, NODE_LINK_MAX_PER_DIRECTION),
      inbound: inbound.slice(0, NODE_LINK_MAX_PER_DIRECTION),
    } satisfies State;
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("node-links.unreadable", { path: filePath, cause }).pipe(
        Effect.as({ outbound: [], inbound: [] } satisfies State),
      ),
    ),
  );

export const makeNodeLinkStore = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const secrets = yield* ServerSecretStore;
  const filePath = path.join(config.stateDir, NODE_LINK_STORE_FILE_NAME);
  const state = yield* Ref.make<State>(
    yield* loadState(filePath).pipe(Effect.provideService(FileSystem.FileSystem, fs)),
  );
  const writes = yield* Semaphore.make(1);

  const persist = (next: State) =>
    writeFileStringAtomically({ filePath, contents: encodeState(next), mode: 0o600 }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(storeError("Could not save node links")),
      Effect.andThen(Ref.set(state, next)),
    );

  /** Read, change and save under the write lock; the change returns the next state. */
  const modify = <A>(change: (current: State) => readonly [A, State | null]) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const [result, next] = change(yield* Ref.get(state));
        if (next !== null) yield* persist(next);
        return result;
      }),
    );

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const writeOutboundToken: NodeLinkStoreShape["writeOutboundToken"] = (linkId, token) =>
    secrets
      .set(secretName(linkId), encoder.encode(token))
      .pipe(Effect.mapError(storeError("Could not save the link's session")));

  return NodeLinkStore.of({
    listOutbound: Ref.get(state).pipe(Effect.map((current) => current.outbound)),
    listInbound: Ref.get(state).pipe(Effect.map((current) => current.inbound)),
    getOutbound: (linkId) =>
      Ref.get(state).pipe(
        Effect.map((current) => current.outbound.find((link) => link.linkId === linkId) ?? null),
      ),
    getInbound: (linkId) =>
      Ref.get(state).pipe(
        Effect.map((current) => current.inbound.find((link) => link.linkId === linkId) ?? null),
      ),
    putOutbound: (link, token) =>
      writeOutboundToken(link.linkId, token).pipe(
        Effect.andThen(
          modify((current) => {
            const others = current.outbound.filter((entry) => entry.linkId !== link.linkId);
            return [undefined, { ...current, outbound: [...others, link] }] as const;
          }),
        ),
      ),
    updateOutbound: (linkId, update) =>
      modify((current) => {
        const existing = current.outbound.find((link) => link.linkId === linkId);
        if (existing === undefined) return [null, null] as const;
        const next = update(existing);
        return [
          next,
          {
            ...current,
            outbound: current.outbound.map((link) => (link.linkId === linkId ? next : link)),
          },
        ] as const;
      }),
    writeOutboundToken,
    readOutboundToken: (linkId) =>
      secrets.get(secretName(linkId)).pipe(
        Effect.map((bytes) => (bytes === null ? null : decoder.decode(bytes))),
        Effect.mapError(storeError("Could not read the link's session")),
      ),
    removeOutbound: (linkId) =>
      modify((current) => {
        const outbound = current.outbound.filter((link) => link.linkId !== linkId);
        return outbound.length === current.outbound.length
          ? ([false, null] as const)
          : ([true, { ...current, outbound }] as const);
      }).pipe(
        Effect.tap(() =>
          secrets
            .remove(secretName(linkId))
            .pipe(Effect.mapError(storeError("Could not remove the link's session"))),
        ),
      ),
    putInbound: (link) =>
      modify((current) => {
        const others = current.inbound.filter((entry) => entry.linkId !== link.linkId);
        return [undefined, { ...current, inbound: [...others, link] }] as const;
      }),
    updateInbound: (linkId, update) =>
      modify((current) => {
        const existing = current.inbound.find((link) => link.linkId === linkId);
        if (existing === undefined) return [null, null] as const;
        const next = update(existing);
        return [
          next,
          {
            ...current,
            inbound: current.inbound.map((link) => (link.linkId === linkId ? next : link)),
          },
        ] as const;
      }),
    removeInbound: (linkId) =>
      modify((current) => {
        const inbound = current.inbound.filter((link) => link.linkId !== linkId);
        return inbound.length === current.inbound.length
          ? ([false, null] as const)
          : ([true, { ...current, inbound }] as const);
      }),
  });
});

export const NodeLinkStoreLive = Layer.effect(NodeLinkStore, makeNodeLinkStore);
