import type { EnvironmentId, MessageId } from "@ryco/contracts";

import type { LocaleFormatters } from "@ryco/client-runtime/i18n/format";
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
import { englishSearchText, type SearchText } from "../texts.ts";

/** Most thread results a scope lists; the nodes' message search asks for twenty too. */
export const THREAD_SEARCH_RESULT_LIMIT = 20;

/** Every row of the inbox's sections, in list order (pinned and active first). */
export function inboxRowsOf(sections: ReadonlyArray<InboxSection>): ReadonlyArray<InboxThreadRow> {
  return sections.flatMap((section) => section.rows);
}

/** Where a thread lives, and the chat that delegated it when it is a delegated task. */
function placeOf(row: InboxThreadRow, t: SearchText, extra?: string): string {
  return [
    row.isChat ? t("chat.noProject") : row.projectLabel,
    row.parentTitle ? t("chat.from", { parent: row.parentTitle }) : null,
    extra,
  ]
    .filter(Boolean)
    .join(" · ");
}

function leadsTo(
  row: InboxThreadRow,
  messageId?: MessageId,
): Pick<SearchResult, "route" | "wokeAt"> {
  return {
    route: {
      name: "Thread",
      params: {
        environmentId: row.environmentId,
        threadId: row.threadId,
        ...(messageId === undefined ? {} : { messageId }),
      },
    },
    ...(row.wokeAt ? { wokeAt: row.wokeAt } : {}),
  };
}

/** A thread whose title, project or branch matched: a Chats result. */
export function chatSearchResult(
  input: {
    readonly row: InboxThreadRow;
    readonly age: string;
  },
  t: SearchText = englishSearchText,
): SearchResult {
  const { row } = input;
  const detail = placeOf(
    row,
    t,
    t.locale === "en"
      ? row.statusLabel
      : row.filed && row.state === "working"
        ? t("chat.filed")
        : t(`chat.${row.state}`),
  );
  return {
    key: row.key,
    scope: "chats",
    icon: row.state === "needs-input" ? "exclamationmark.bubble" : "bubble.left",
    title: row.title,
    detail,
    trailing: input.age,
    accessibilityLabel: t("result.chat", { title: row.title, detail, age: input.age }),
    ...leadsTo(row),
  };
}

/** A thread with a message that matched: a Messages result, opened at that message. */
export function messageSearchResult(
  input: {
    readonly row: InboxThreadRow;
    readonly snippet: string;
    readonly age: string;
    readonly messageId: MessageId;
  },
  t: SearchText = englishSearchText,
): SearchResult {
  const { row } = input;
  return {
    key: row.key,
    scope: "messages",
    icon: "text.bubble",
    title: row.title,
    detail: placeOf(row, t),
    snippet: input.snippet,
    trailing: input.age,
    accessibilityLabel: t("result.message", {
      title: row.title,
      snippet: input.snippet,
      age: input.age,
    }),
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
  readonly t?: SearchText;
  readonly format?: LocaleFormatters;
}): ReadonlyArray<SearchGroup> {
  const { query, scopes, inbox, messages, t } = input;
  const ageOf = (date: string) =>
    input.format?.relativeTime(date, Date.now()) ?? relativeTime(date);
  if (query === null) return [];
  const groups: SearchGroup[] = [];
  if (scopes.has("chats")) {
    groups.push({
      scope: "chats",
      loading: false,
      results: inboxRowsOf(buildInboxSections({ ...inbox, query }))
        .slice(0, THREAD_SEARCH_RESULT_LIMIT)
        .map((row) => chatSearchResult({ row, age: ageOf(row.updatedAt) }, t)),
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
        messageSearchResult(
          {
            row,
            snippet: match.snippet,
            age: ageOf(match.timestamp),
            messageId: match.messageId,
          },
          t,
        ),
      );
    }
    // Still loading while a machine has not answered: Search says so instead of "No results".
    groups.push({ scope: "messages", loading: messages.searching, results });
  }
  return groups;
}
