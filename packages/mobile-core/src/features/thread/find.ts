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
  type ThreadFindHit,
} from "./model/threadFindModel.ts";
import { createThreadReader, type ThreadReader } from "./reader.ts";
import type { ThreadServices } from "./services.ts";
import { threadTexts, type ThreadTexts } from "./texts.ts";
import { shownMessageText } from "./timelineRows.ts";
import { readWholeMessage } from "./wholeMessage.ts";

type FindTopic = (typeof threadContract)["topics"]["find"];

/**
 * One match: the message, and which of the matches in it. `Infinity` is the last one of a message
 * whose matches are not all known yet.
 */
interface Match {
  readonly messageId: MessageId;
  readonly occurrence: number;
}

/** What one chat's open find bar looks for. */
export interface FindSession {
  readonly query: string;
  /** The match on screen. */
  readonly current: Match | null;
  /** What the machine found, also in messages that are not loaded. */
  readonly remote: ReadonlyArray<ThreadFindHit>;
  /** Whether the machine was asked, and whether it answered. */
  readonly search: "none" | "running" | "answered" | "missed";
  /** The machine found more than it tells. */
  readonly capped: boolean;
  /** Counts the steps: one that leads to the same match goes back to it. */
  readonly step: number;
}

const EMPTY: FindSession = {
  ...{ query: "", current: null, remote: [] },
  ...{ search: "none", capped: false, step: 0 },
};
const NO_MESSAGES: ReadonlyArray<ChatMessage> = [];
/** The machine is asked once typing pauses. */
const REMOTE_SEARCH_DELAY_MS = 300;
const REMOTE_SEARCH_LIMIT = 50;

/** A message that matches. One that only the machine has read counts as one match. */
interface FindHit extends ThreadFindHit {
  readonly count: number;
  /** The row shows it, not only an address or something attached. */
  readonly shown: boolean;
  /** All of its text was searched. */
  readonly whole: boolean;
}

interface FindHits {
  readonly hits: ReadonlyArray<FindHit>;
  readonly total: number;
}

const NO_HITS: FindHits = { hits: [], total: 0 };

const CODE_OR_LINK =
  /(```[\s\S]*?(?:```|$)|`[^`\n]*`)|(!?)(\[[^[\]]{0,1000}\])\((?:[^()\n]|\([^()\n]*\)){0,4000}\)/g;

/**
 * A reply as it reads on screen: where its links lead, what its images are called and the language a
 * code block names are no part of its text.
 */
const readableText = (markdown: string) =>
  markdown.includes("](") || markdown.includes("```")
    ? markdown.replace(
        CODE_OR_LINK,
        (_, code: string | undefined, image: string, label: string) =>
          code?.replace(/^```[^\n]*/, "```") ?? (image === "" ? label : ""),
      )
    : markdown;

/** How often the row shows it. */
function countShown(message: ChatMessage, matcher: RegExp): number {
  const text =
    message.role === "assistant" ? readableText(message.text) : shownMessageText(message);
  return text.match(matcher)?.length ?? 0;
}

/** The matches of one chat. A message is read once per query: only a changed one is read again. */
function createFindHits(reader: ThreadReader) {
  let known = { query: "", hits: new WeakMap<ChatMessage, FindHit | null>() };
  const collect = derived(
    (input: {
      readonly messages: ReadonlyArray<ChatMessage>;
      readonly query: string;
      readonly remote: ReadonlyArray<ThreadFindHit>;
    }): FindHits => {
      const matcher = createThreadMessageSearchMatcher(input.query);
      if (matcher === null) return NO_HITS;
      if (known.query !== input.query) known = { query: input.query, hits: new WeakMap() };
      const loadedHits = new Map<MessageId, FindHit>();
      const loaded = input.messages.flatMap((message) => {
        let hit = known.hits.get(message);
        if (hit === undefined) {
          const [found] = findLoadedMessages([message], input.query);
          const count = found ? countShown(message, matcher) : 0;
          // A message that only has it out of sight is one match.
          hit = found
            ? {
                ...found,
                count: Math.max(1, count),
                shown: count > 0,
                whole: message.textPreview === undefined,
              }
            : null;
          known.hits.set(message, hit);
        }
        if (hit === null) return [];
        loadedHits.set(hit.messageId, hit);
        return [hit];
      });
      const hits = mergeThreadFindHits(loaded, input.remote).map(
        (hit): FindHit =>
          loadedHits.get(hit.messageId) ?? { ...hit, count: 1, shown: true, whole: false },
      );
      return { hits, total: hits.reduce((sum, { count }) => sum + count, 0) };
    },
  );
  return (session: FindSession) =>
    collect({
      messages: reader.read().thread?.messages ?? NO_MESSAGES,
      query: session.query,
      remote: session.remote,
    });
}

const hitReaders = new WeakMap<ThreadServices, Map<string, ReturnType<typeof createFindHits>>>();

/** The same for a chat's topic and its commands, so that a step does not read the chat again. */
function findHits(services: ThreadServices, reader: ThreadReader) {
  const known = hitReaders.get(services) ?? new Map<string, ReturnType<typeof createFindHits>>();
  hitReaders.set(services, known);
  const readHits = known.get(reader.key) ?? createFindHits(reader);
  known.set(reader.key, readHits);
  return readHits;
}

/** The match at a place in the whole chat, counted from its oldest. */
function matchAt({ hits }: FindHits, index: number): Match | null {
  let before = 0;
  for (const { messageId, count } of hits) {
    if (index >= 0 && index < before + count) return { messageId, occurrence: index - before };
    before += count;
  }
  return null;
}

/** Going up the chat, a message is entered at its end, wherever that turns out to be. */
function enteredFromBelow({ hits }: FindHits, match: Match | null): Match | null {
  const hit = hits.find(({ messageId }) => messageId === match?.messageId);
  return match !== null && hit?.whole === false && match.occurrence === hit.count - 1
    ? { ...match, occurrence: Infinity }
    : match;
}

/** The place of the match on screen: the one stepped to while it still matches, else the newest. */
function currentIndex({ hits, total }: FindHits, { current }: FindSession): number {
  let before = 0;
  for (const { messageId, count } of hits) {
    if (messageId === current?.messageId) return before + Math.min(current.occurrence, count - 1);
    before += count;
  }
  return total - 1;
}

/** Keeps the match on screen where it is when more are found around it. */
function settled(found: FindHits, session: FindSession): FindSession {
  const stays = found.hits.some(({ messageId }) => messageId === session.current?.messageId);
  if (stays) return session;
  return { ...session, current: enteredFromBelow(found, matchAt(found, found.total - 1)) };
}

/**
 * "3 of 12", "Searching…", "No results", or nothing before anything is typed. It says so when
 * messages the machine was not asked about, or did not name, can hold more.
 */
function statusText(
  session: FindSession,
  { total, index, partial }: { total: number; index: number; partial: boolean },
  t: ThreadTexts,
): string {
  if (session.query.trim().length === 0) return "";
  if (total > 0)
    return t(partial ? "find.positionOfMore" : "find.position", { index: index + 1, total });
  if (session.search === "running") return t("find.searching");
  return t(partial ? "find.noneLoaded" : "find.none");
}

const pendingSearches = new WeakMap<ThreadServices, Map<string, ReturnType<typeof setTimeout>>>();

function searchesOf(services: ThreadServices) {
  const known = pendingSearches.get(services) ?? new Map();
  pendingSearches.set(services, known);
  return known;
}

/** Looks again in what is loaded, and asks the machine for the rest. */
function search(services: ThreadServices, reader: ThreadReader, session: FindSession): void {
  const { finds } = services.overlays;
  const text = session.query.trim();
  const api = services.readApi(reader.environmentId);
  const isWanted = text.length >= THREAD_FIND_SERVER_MIN_CHARS;
  const asks = isWanted && api !== undefined;
  const settle = (next: FindSession) =>
    finds.set(reader.key, settled(findHits(services, reader)(next), next));
  settle({ ...session, search: asks ? "running" : isWanted ? "missed" : "none" });

  const searches = searchesOf(services);
  clearTimeout(searches.get(reader.key));
  searches.delete(reader.key);
  if (!asks) return;
  const finish = (answer: Pick<FindSession, "search"> & Partial<FindSession>) => {
    const now = finds.get(reader.key);
    if (now?.query === session.query) settle({ ...now, ...answer });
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
            finish({
              search: "answered",
              capped: results.length >= REMOTE_SEARCH_LIMIT,
              remote: results
                .filter(({ threadId }) => threadId === reader.threadId)
                .map(({ messageId, timestamp }) => ({ messageId, createdAt: timestamp })),
            }),
          // What is loaded is still found.
          () => finish({ search: "missed" }),
        );
    }, REMOTE_SEARCH_DELAY_MS),
  );
}

export function find(services: ThreadServices, params: ThreadParams, query: string): void {
  const reader = createThreadReader(services, params);
  const last = services.overlays.finds.get(reader.key);
  // The bar closed before this arrived.
  if (last === undefined || last.query === query) return;
  search(services, reader, { ...EMPTY, query, current: last.current, step: last.step });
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
  const found = findHits(services, reader)(session);
  if (found.total === 0) return;
  const index = moveThreadMessageSearchIndex({
    currentIndex: currentIndex(found, session),
    matchCount: found.total,
    direction: direction === "older" ? "previous" : "next",
  });
  const match = matchAt(found, index);
  finds.set(reader.key, {
    ...session,
    current: direction === "older" ? enteredFromBelow(found, match) : match,
    step: session.step + 1,
  });
}

export function findTopic(services: ThreadServices, params: ThreadParams): TopicSource<FindTopic> {
  const reader = createThreadReader(services, params);
  const patternOf = derived(
    ({ query }: { readonly query: string }) =>
      createThreadMessageSearchMatcher(query)?.source ?? null,
  );
  const { finds } = services.overlays;
  /** The very long messages this bar has read whole, or tried to. */
  const completed = new Set<MessageId>();
  /** The chat holds the start of a very long message: the one on screen is searched whole. */
  const complete = () => {
    const current = finds.get(reader.key)?.current;
    if (!current || completed.has(current.messageId)) return;
    const message = reader.read().thread?.messages.find(({ id }) => id === current.messageId);
    if (message?.textPreview === undefined) return;
    completed.add(message.id);
    // After a failure its start stays, with the button that tries again.
    readWholeMessage(services, reader, message.id).catch(() => undefined);
  };
  /**
   * After a jump to an old message, what lies between is not loaded either: only the machine's whole
   * answer says that there is no more. It names a message, not how often it matches.
   */
  const mayHoldMore = ({ capped, search }: FindSession, { hits }: FindHits) => {
    if (capped || hits.some(({ whole }) => !whole)) return true;
    if (search !== "none" && search !== "missed") return false;
    const { hasOlderMessages, thread } = reader.read();
    return (
      hasOlderMessages ||
      thread?.messages.some(({ textPreview }) => textPreview !== undefined) === true
    );
  };
  let wasOnline = false;
  /** What a machine that was away did not say is asked again once it is back. */
  const askAgain = () => {
    const { online } = reader.read();
    const session = finds.get(reader.key);
    const isBack = online && !wasOnline;
    wasOnline = online;
    if (isBack && session?.search === "missed") search(services, reader, session);
  };
  return {
    read: () => {
      const session = finds.get(reader.key) ?? EMPTY;
      const found = findHits(services, reader)(session);
      const index = currentIndex(found, session);
      const match = matchAt(found, index);
      return {
        state: {
          statusLabel: statusText(
            session,
            {
              ...{ total: found.total, index },
              partial: mayHoldMore(session, found),
            },
            threadTexts.read(),
          ),
          canStep: found.total > 0,
          messageId: match?.messageId ?? null,
          occurrence: match?.occurrence ?? 0,
          isShown:
            found.hits.find(({ messageId }) => messageId === match?.messageId)?.shown ?? true,
          step: session.step,
          pattern: patternOf({ query: session.query }),
        },
        lists: {},
      };
    },
    subscribe: (onChange) => {
      finds.set(reader.key, EMPTY);
      wasOnline = reader.read().online;
      const stop = subscribeAll([reader.subscribe, finds.subscribe], () => {
        complete();
        askAgain();
        onChange();
      });
      const stopTexts = threadTexts.subscribe(onChange);
      return () => {
        stop();
        stopTexts();
        const searches = searchesOf(services);
        clearTimeout(searches.get(reader.key));
        searches.delete(reader.key);
        finds.set(reader.key, undefined);
        hitReaders.get(services)?.delete(reader.key);
      };
    },
  };
}
