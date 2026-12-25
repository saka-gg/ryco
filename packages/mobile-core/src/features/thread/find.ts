import {
  createThreadMessageSearchMatcher,
  moveThreadMessageSearchIndex,
} from "@ryco/client-runtime/state/session/threadMessageSearch";
import type { ChatMessage } from "@ryco/client-runtime/state/threads";
import type { MessageId } from "@ryco/contracts";

import type { TopicSource } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import type { threadContract, ThreadParams } from "./contract.ts";
import {
  findLoadedMessages,
  mergeThreadFindHits,
  THREAD_FIND_SERVER_MIN_CHARS,
  threadFindStatus,
  type ThreadFindHit,
} from "./model/threadFindModel.ts";
import { createThreadReader, type ThreadReader } from "./reader.ts";
import type { ThreadServices } from "./services.ts";

type FindTopic = (typeof threadContract)["topics"]["find"];

/** What one chat's open find bar looks for. */
export interface FindSession {
  readonly query: string;
  /** The match on screen. */
  readonly current: MessageId | null;
  /** What the machine found, also in messages that are not loaded. */
  readonly remote: ReadonlyArray<ThreadFindHit>;
  readonly searching: boolean;
}

const EMPTY: FindSession = { query: "", current: null, remote: [], searching: false };
const NO_MESSAGES: ReadonlyArray<ChatMessage> = [];
/** The machine is asked once typing pauses. */
const REMOTE_SEARCH_DELAY_MS = 300;
const REMOTE_SEARCH_LIMIT = 50;

/** The matches of one chat. A message is read once per query: only a changed one is read again. */
function createFindHits(reader: ThreadReader) {
  let known = { query: "", hits: new WeakMap<ChatMessage, ThreadFindHit | null>() };
  const collect = derived(
    (input: {
      readonly messages: ReadonlyArray<ChatMessage>;
      readonly query: string;
      readonly remote: ReadonlyArray<ThreadFindHit>;
    }) => {
      if (input.query.trim().length === 0) return [];
      if (known.query !== input.query) known = { query: input.query, hits: new WeakMap() };
      const loaded = input.messages.flatMap((message) => {
        let hit = known.hits.get(message);
        if (hit === undefined) {
          hit = findLoadedMessages([message], input.query)[0] ?? null;
          known.hits.set(message, hit);
        }
        return hit === null ? [] : [hit];
      });
      return mergeThreadFindHits(loaded, input.remote);
    },
  );
  return (session: FindSession) =>
    collect({
      messages: reader.read().thread?.messages ?? NO_MESSAGES,
      query: session.query,
      remote: session.remote,
    });
}

/** The match on screen: the one stepped to while it still matches, else the newest. */
const currentIndex = (hits: ReadonlyArray<ThreadFindHit>, session: FindSession) => {
  const index = hits.findIndex(({ messageId }) => messageId === session.current);
  return index < 0 ? hits.length - 1 : index;
};

/** Keeps the match on screen where it is when more are found around it. */
const settled = (hits: ReadonlyArray<ThreadFindHit>, session: FindSession): FindSession => ({
  ...session,
  current: hits[currentIndex(hits, session)]?.messageId ?? null,
});

const pendingSearches = new WeakMap<ThreadServices, Map<string, ReturnType<typeof setTimeout>>>();

function searchesOf(services: ThreadServices) {
  const known = pendingSearches.get(services) ?? new Map();
  pendingSearches.set(services, known);
  return known;
}

export function find(services: ThreadServices, params: ThreadParams, query: string): void {
  const reader = createThreadReader(services, params);
  const { finds } = services.overlays;
  const last = finds.get(reader.key);
  // The bar closed before this arrived.
  if (last === undefined || last.query === query) return;
  const text = query.trim();
  const api = services.readApi(reader.environmentId);
  const asks = text.length >= THREAD_FIND_SERVER_MIN_CHARS && api !== undefined;
  const next: FindSession = { query, current: last.current, remote: [], searching: asks };
  finds.set(reader.key, settled(createFindHits(reader)(next), next));

  const searches = searchesOf(services);
  clearTimeout(searches.get(reader.key));
  searches.delete(reader.key);
  if (!asks) return;
  const finish = (remote: ReadonlyArray<ThreadFindHit>) => {
    const session = finds.get(reader.key);
    if (session?.query !== query) return;
    const found = { ...session, remote, searching: false };
    finds.set(reader.key, settled(createFindHits(reader)(found), found));
  };
  searches.set(
    reader.key,
    setTimeout(() => {
      searches.delete(reader.key);
      api.orchestration
        .searchThreadMessages({
          query: text,
          threadId: reader.threadId,
          limit: REMOTE_SEARCH_LIMIT,
        })
        .then(
          (results) =>
            finish(
              results
                .filter(({ threadId }) => threadId === reader.threadId)
                .map(({ messageId, timestamp }) => ({ messageId, createdAt: timestamp })),
            ),
          // What is loaded is still found.
          () => finish([]),
        );
    }, REMOTE_SEARCH_DELAY_MS),
  );
}

export function findStep(
  services: ThreadServices,
  params: ThreadParams,
  direction: "older" | "newer",
): void {
  const reader = createThreadReader(services, params);
  const { finds } = services.overlays;
  const session = finds.get(reader.key);
  if (session === undefined) return;
  const hits = createFindHits(reader)(session);
  if (hits.length === 0) return;
  const index = moveThreadMessageSearchIndex({
    currentIndex: currentIndex(hits, session),
    matchCount: hits.length,
    direction: direction === "older" ? "previous" : "next",
  });
  finds.set(reader.key, { ...session, current: hits[index]!.messageId });
}

export function findTopic(services: ThreadServices, params: ThreadParams): TopicSource<FindTopic> {
  const reader = createThreadReader(services, params);
  const readHits = createFindHits(reader);
  const patternOf = derived(
    ({ query }: { readonly query: string }) =>
      createThreadMessageSearchMatcher(query)?.source ?? null,
  );
  const { finds } = services.overlays;
  return {
    read: () => {
      const session = finds.get(reader.key) ?? EMPTY;
      const hits = readHits(session);
      const index = currentIndex(hits, session);
      return {
        state: {
          statusLabel: threadFindStatus({
            query: session.query,
            hits: hits.length,
            index,
            searching: session.searching,
            separator: " of ",
          }),
          canStep: hits.length > 1,
          messageId: hits[index]?.messageId ?? null,
          pattern: patternOf({ query: session.query }),
        },
        lists: {},
      };
    },
    subscribe: (onChange) => {
      finds.set(reader.key, EMPTY);
      const stop = subscribeAll([reader.subscribe, finds.subscribe], onChange);
      return () => {
        stop();
        const searches = searchesOf(services);
        clearTimeout(searches.get(reader.key));
        searches.delete(reader.key);
        finds.set(reader.key, undefined);
      };
    },
  };
}
