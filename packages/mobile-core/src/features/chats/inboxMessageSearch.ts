import type { EnvironmentApi, EnvironmentId } from "@ryco/contracts";

import { createCell } from "../../bridge/source.ts";
import {
  INBOX_MESSAGE_SEARCH_DEBOUNCE_MS,
  INBOX_MESSAGE_SEARCH_LIMIT,
  INBOX_MESSAGE_SEARCH_TIMEOUT_MS,
  isRelatedSearchQuery,
  mergeInboxMessageMatches,
  messageSearchInFlight,
  messageSearchQuery,
  type EnvironmentMessageSearchResult,
  type InboxMessageMatch,
} from "./model/inboxMessageSearchModel.ts";

const NO_MATCHES: ReadonlyMap<string, InboxMessageMatch> = new Map();

export interface InboxMessageSearchState {
  /** The query the answers belong to. */
  readonly query: string | null;
  readonly answers: ReadonlyArray<EnvironmentMessageSearchResult>;
  /** The answers as one, by scoped thread key. */
  readonly matches: ReadonlyMap<string, InboxMessageMatch>;
  /** Machines that answered, failed or timed out for `query`. */
  readonly settled: ReadonlyArray<EnvironmentId>;
}

const IDLE: InboxMessageSearchState = {
  query: null,
  answers: [],
  matches: NO_MATCHES,
  settled: [],
};

/** One machine's search ended for `query`, with its results or without (failure, timeout). */
function settle(
  previous: InboxMessageSearchState,
  query: string,
  environmentId: EnvironmentId,
  results: EnvironmentMessageSearchResult["results"] | null,
): InboxMessageSearchState {
  const same = previous.query === query;
  const kept = same
    ? previous.answers.filter((answer) => answer.environmentId !== environmentId)
    : [];
  const answers = results === null ? kept : [...kept, { environmentId, results }];
  return {
    query,
    answers,
    matches: mergeInboxMessageMatches(answers),
    settled: [
      ...(same ? previous.settled.filter((id) => id !== environmentId) : []),
      environmentId,
    ],
  };
}

export interface InboxMessageSearch {
  readonly matches: ReadonlyMap<string, InboxMessageMatch>;
  /** A machine has not answered this query yet (Search shows it as searching). */
  readonly searching: boolean;
}

/** What a search holds, for the query typed now: earlier matches only while it is refined. */
export function inboxMessageSearchOf(
  state: InboxMessageSearchState,
  query: string,
  environmentIds: ReadonlyArray<EnvironmentId>,
): InboxMessageSearch {
  const searchQuery = messageSearchQuery(query);
  const showMatches =
    searchQuery !== null &&
    environmentIds.length > 0 &&
    state.query !== null &&
    isRelatedSearchQuery(state.query, searchQuery);
  return {
    matches: showMatches ? state.matches : NO_MATCHES,
    searching: messageSearchInFlight({
      query: searchQuery,
      environmentIds,
      settledQuery: state.query,
      settledEnvironmentIds: state.settled,
    }),
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Searches message text on every connected node once typing pauses
 * (`orchestration.searchThreadMessages`, a viewer read). Each machine's answer
 * shows as it arrives, so a slow or silent one holds nothing up; one that fails,
 * times out or has no live client adds nothing. The last answer stays up while
 * the person refines the same text, and never under an unrelated search.
 */
export function createInboxMessageSearch(
  readApi: (environmentId: EnvironmentId) => EnvironmentApi | undefined,
) {
  const state = createCell(IDLE);
  return {
    read: state.read,
    subscribe: state.subscribe,
    /** Asks these machines after the pause. The returned stop drops what has not answered. */
    ask: (text: string, environmentIds: ReadonlyArray<EnvironmentId>): (() => void) => {
      const query = messageSearchQuery(text);
      if (query === null || environmentIds.length === 0) return () => undefined;
      let cancelled = false;
      const settled = (
        environmentId: EnvironmentId,
        results: EnvironmentMessageSearchResult["results"] | null,
      ) => {
        if (!cancelled) state.write(settle(state.read(), query, environmentId, results));
      };
      const timer = setTimeout(() => {
        for (const environmentId of environmentIds) {
          const api = readApi(environmentId);
          if (!api) {
            // No live client: it will never answer, so it is not waited on.
            settled(environmentId, null);
            continue;
          }
          withTimeout(
            api.orchestration.searchThreadMessages({ query, limit: INBOX_MESSAGE_SEARCH_LIMIT }),
            INBOX_MESSAGE_SEARCH_TIMEOUT_MS,
          ).then(
            (results) => settled(environmentId, results),
            () => settled(environmentId, null),
          );
        }
      }, INBOX_MESSAGE_SEARCH_DEBOUNCE_MS);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    },
  };
}
