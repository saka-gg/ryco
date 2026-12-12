/**
 * NodeLinkStore - this node's links (`docs/linked-nodes.md`), in memory and in
 * `<stateDir>/node-links.json` (mode 0600).
 *
 * The file holds no credential. An outbound link's session token lives in the
 * server secret store under `node-link-<linkId>`, written before the record
 * that refers to it and removed after it; a link that only goes through the
 * Hub has none. Its link key lives in the protected store (`NodeLinkKeyStore`).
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
  NodeLinkHubPin,
  type NodeLinkId,
  NodeLinkInbound,
  NodeLinkOutbound,
  NodeLinkTransports,
} from "@ryco/contracts/node-links";
import { Context, Effect, FileSystem, Layer, Option, Path, Ref, Schema } from "effect";
import * as Semaphore from "effect/Semaphore";

import { writeFileStringAtomically } from "../atomicWrite.ts";
import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";

export const NODE_LINK_STORE_FILE_NAME = "node-links.json";

const secretName = (linkId: NodeLinkId) => `node-link-${linkId}`;

/**
 * An outbound link as stored: its view, every address to try, when its session renewed, and,
 * for a link through the Hub, the target as this node pinned it.
 */
export const StoredOutboundLink = Schema.Struct({
  ...NodeLinkOutbound.fields,
  /** Always stored: links saved before it existed load as direct only. */
  transports: NodeLinkTransports,
  endpoints: Schema.Array(NodeLinkEndpoint),
  sessionRenewedAt: IsoDateTime,
  hub: Schema.optionalKey(NodeLinkHubPin),
});
export type StoredOutboundLink = typeof StoredOutboundLink.Type;

const PersistedNodeLinks = Schema.Struct({
  version: Schema.Literal(1),
  outbound: Schema.Array(Schema.Unknown),
  inbound: Schema.Array(Schema.Unknown),
});
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(PersistedNodeLinks));
const decodeStoredOutbound = Schema.decodeUnknownOption(StoredOutboundLink);
/** Links saved before links had transports only ever went directly. */
const decodeOutbound = (record: unknown) =>
  decodeStoredOutbound(
    typeof record === "object" && record !== null && !("transports" in record)
      ? { ...record, transports: ["direct"] }
      : record,
  );
const decodeInbound = Schema.decodeUnknownOption(NodeLinkInbound);

export class NodeLinkStoreError extends Schema.TaggedError<NodeLinkStoreError>()(
  "NodeLinkStoreError",
  { detail: Schema.String },
) {}

interface State {
  readonly outbound: ReadonlyArray<StoredOutboundLink>;
  readonly inbound: ReadonlyArray<NodeLinkInbound>;
  /** Records in the file this node cannot read: written back as they are. */
  readonly keptOutbound: ReadonlyArray<unknown>;
  readonly keptInbound: ReadonlyArray<unknown>;
}

export interface NodeLinkStoreShape {
  readonly listOutbound: Effect.Effect<ReadonlyArray<StoredOutboundLink>>;
  readonly listInbound: Effect.Effect<ReadonlyArray<NodeLinkInbound>>;
  readonly getOutbound: (linkId: NodeLinkId) => Effect.Effect<StoredOutboundLink | null>;
  readonly getInbound: (linkId: NodeLinkId) => Effect.Effect<NodeLinkInbound | null>;
  /**
   * Writes the session token first, then the record; replaces a record with the same id. A
   * null token (a link only through the Hub) removes any token kept for that id.
   */
  readonly putOutbound: (
    link: StoredOutboundLink,
    sessionToken: string | null,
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
  `${JSON.stringify(
    {
      version: 1,
      outbound: [...state.outbound, ...state.keptOutbound],
      inbound: [...state.inbound, ...state.keptInbound],
    },
    null,
    2,
  )}\n`;

const EMPTY_STATE: State = { outbound: [], inbound: [], keptOutbound: [], keptInbound: [] };

/** The file as loaded, and why it may not be written when it may not. */
interface Loaded {
  readonly state: State;
  readonly refuseWrites: string | null;
}

/**
 * Loads the file. Records this node cannot read (from a newer node, or damaged) are kept as they
 * are and written back, never dropped. A file this node cannot read at all is moved aside to
 * `node-links.json.corrupt-<time>`, so the next write cannot overwrite the links in it; when it
 * cannot even be moved, every write is refused until someone looks at it.
 */
const loadState = (filePath: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(filePath))) return { state: EMPTY_STATE, refuseWrites: null };
    return yield* Effect.gen(function* () {
      const raw = yield* fs.readFileString(filePath);
      const decoded = yield* decodeFile(raw);
      const outbound: Array<StoredOutboundLink> = [];
      const keptOutbound: Array<unknown> = [];
      for (const record of decoded.outbound) {
        const link = Option.getOrNull(decodeOutbound(record));
        if (link !== null && outbound.length < NODE_LINK_MAX_PER_DIRECTION) outbound.push(link);
        else keptOutbound.push(record);
      }
      const inbound: Array<NodeLinkInbound> = [];
      const keptInbound: Array<unknown> = [];
      for (const record of decoded.inbound) {
        const link = Option.getOrNull(decodeInbound(record));
        if (link !== null && inbound.length < NODE_LINK_MAX_PER_DIRECTION) inbound.push(link);
        else keptInbound.push(record);
      }
      const kept = keptOutbound.length + keptInbound.length;
      if (kept > 0) {
        yield* Effect.logWarning("node-links.records-unread", { path: filePath, kept });
      }
      return {
        state: { outbound, inbound, keptOutbound, keptInbound },
        refuseWrites: null,
      } satisfies Loaded;
    }).pipe(
      Effect.catch((cause) => {
        const aside = `${filePath}.corrupt-${new Date().toISOString().replaceAll(":", "-")}`;
        return fs.rename(filePath, aside).pipe(
          Effect.andThen(
            Effect.logError("node-links.unreadable-moved-aside", { path: filePath, aside, cause }),
          ),
          Effect.as({ state: EMPTY_STATE, refuseWrites: null } satisfies Loaded),
          Effect.catch((renameCause) =>
            Effect.logError("node-links.unreadable", {
              path: filePath,
              cause,
              renameCause,
            }).pipe(
              Effect.as({
                state: EMPTY_STATE,
                refuseWrites: `${filePath} could not be read or moved aside; fix or remove it, then restart`,
              } satisfies Loaded),
            ),
          ),
        );
      }),
    );
  });

export const makeNodeLinkStore = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const secrets = yield* ServerSecretStore;
  const filePath = path.join(config.stateDir, NODE_LINK_STORE_FILE_NAME);
  const loaded = yield* loadState(filePath).pipe(Effect.provideService(FileSystem.FileSystem, fs));
  const state = yield* Ref.make<State>(loaded.state);
  const writes = yield* Semaphore.make(1);

  const persist = (next: State) =>
    loaded.refuseWrites !== null
      ? Effect.fail(
          new NodeLinkStoreError({ detail: `Node links are read-only: ${loaded.refuseWrites}` }),
        )
      : writeFileStringAtomically({ filePath, contents: encodeState(next), mode: 0o600 }).pipe(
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
      (token === null
        ? secrets
            .remove(secretName(link.linkId))
            .pipe(Effect.mapError(storeError("Could not remove the link's session")))
        : writeOutboundToken(link.linkId, token)
      ).pipe(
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
