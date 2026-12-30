import type { EnvironmentId, MessageId } from "@ryco/contracts";

import { relativeTime } from "../../../model/relativeTime.ts";
import {
  buildInboxSections,
  type BuildInboxInput,
  type InboxEnvironment,
  type InboxSection,
  type InboxThreadRow,
} from "../../chats/model/inboxModel.ts";
import type { InboxMessageSearch } from "../../chats/inboxMessageSearch.ts";
import type { SearchGroup, SearchResult, SearchScope } from "./searchModel.ts";

/** Most thread results a scope lists; the nodes' message search asks for twenty too. */
export const THREAD_SEARCH_RESULT_LIMIT = 20;

/** Every row of the inbox's sections, in list order (pinned and active first). */
export function inboxRowsOf(sections: ReadonlyArray<InboxSection>): ReadonlyArray<InboxThreadRow> {
  return sections.flatMap((section) => section.rows);
}

/** Where a thread lives, and the chat that delegated it when it is a delegated task. */
function placeOf(row: InboxThreadRow, extra?: string): string {
  return [row.projectLabel, row.parentTitle ? `from ${row.parentTitle}` : null, extra]
    .filter(Boolean)
    .join(" · ");
}

function leadsTo(
  row: InboxThreadRow,
  messageId?: MessageId,
): Pick<SearchResult, "route" | "temporary" | "wokeAt"> {
  return {
    route: {
      name: "Thread",
      params: {
        environmentId: row.environmentId,
        threadId: row.threadId,
        ...(messageId === undefined ? {} : { messageId }),
      },
    },
    ...(row.temporary ? { temporary: true } : {}),
    ...(row.wokeAt ? { wokeAt: row.wokeAt } : {}),
  };
}

/** A thread whose title, project or branch matched: a Chats result. */
export function chatSearchResult(input: {
  readonly row: InboxThreadRow;
  readonly age: string;
}): SearchResult {
  const { row } = input;
  const detail = placeOf(row, row.statusLabel);
  return {
    key: row.key,
    scope: "chats",
    icon: row.state === "needs-input" ? "exclamationmark.bubble" : "bubble.left",
    title: row.title,
    detail,
    trailing: input.age,
    accessibilityLabel: `${row.title}, ${detail}, ${input.age}`,
    ...leadsTo(row),
  };
}

/** A thread with a message that matched: a Messages result, opened at that message. */
export function messageSearchResult(input: {
  readonly row: InboxThreadRow;
  readonly snippet: string;
  readonly age: string;
  readonly messageId: MessageId;
}): SearchResult {
  const { row } = input;
  return {
    key: row.key,
    scope: "messages",
    icon: "text.bubble",
    title: row.title,
    detail: placeOf(row),
    snippet: input.snippet,
    trailing: input.age,
    accessibilityLabel: `${row.title}, message: ${input.snippet}, ${input.age}`,
    ...leadsTo(row, input.messageId),
  };
}

/** The machines whose messages are searched for this query. */
export function messageSearchMachines(input: {
  readonly query: string | null;
  readonly scopes: ReadonlySet<SearchScope>;
  readonly environments: ReadonlyArray<InboxEnvironment>;
}): ReadonlyArray<EnvironmentId> {
  if (input.query === null || !input.scopes.has("messages")) return [];
  return input.environments
    .filter((environment) => environment.connectionState === "connected")
    .map((environment) => environment.environmentId);
}

/**
 * Chats and Messages: the inbox's own text filter (title, project, branch) and the nodes'
 * message search (`inboxMessageSearch.ts`), over the threads Chats lists.
 */
export function threadSearchGroups(input: {
  readonly query: string | null;
  readonly scopes: ReadonlySet<SearchScope>;
  readonly inbox: Omit<BuildInboxInput, "query" | "messageMatches">;
  readonly messages: InboxMessageSearch;
}): ReadonlyArray<SearchGroup> {
  const { query, scopes, inbox, messages } = input;
  if (query === null) return [];
  const groups: SearchGroup[] = [];
  if (scopes.has("chats")) {
    groups.push({
      scope: "chats",
      loading: false,
      results: inboxRowsOf(buildInboxSections({ ...inbox, query }))
        .slice(0, THREAD_SEARCH_RESULT_LIMIT)
        .map((row) => chatSearchResult({ row, age: relativeTime(row.updatedAt) })),
    });
  }
  if (scopes.has("messages")) {
    const messageMatches = messages.matches;
    const results: SearchResult[] = [];
    for (const row of messageMatches.size > 0
      ? inboxRowsOf(buildInboxSections({ ...inbox, query, messageMatches }))
      : []) {
      const match = row.messageMatch;
      if (!match) continue;
      results.push(
        messageSearchResult({
          row,
          snippet: match.snippet,
          age: relativeTime(match.timestamp),
          messageId: match.messageId,
        }),
      );
    }
    // Still loading while a machine has not answered: Search says so instead of "No results".
    groups.push({ scope: "messages", loading: messages.searching, results });
  }
  return groups;
}
