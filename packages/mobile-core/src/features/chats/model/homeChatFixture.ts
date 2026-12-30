import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileHomeMessages } from "@ryco/client-runtime/i18n/messages/mobileHome";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import {
  buildHomeEntries,
  buildHomeProjects,
  entryRows,
  groupHomeChats,
  type HomeGroupChoice,
  type HomeGroupSource,
} from "./homeGroupModel.ts";
import {
  buildHomeSections,
  homeItems,
  type HomeChat,
  type HomeItemsInput,
} from "./homeListModel.ts";
import type { InboxThreadRow } from "./inboxModel.ts";

/** The English texts. */
export const t = sourceTranslator(mobileHomeMessages);

const STUDIO = EnvironmentId.make("studio");

export const homeChatKey = (id: string) =>
  scopedThreadKey(scopeThreadRef(STUDIO, ThreadId.make(id)));

/** A chat for the tests of the home list: done, at rest and on the machine Studio. */
export const homeChat = (
  id: string,
  fields: Partial<HomeChat> = {},
  row: Partial<InboxThreadRow> = {},
): HomeChat => ({
  key: scopedThreadKey(scopeThreadRef(row.environmentId ?? STUDIO, ThreadId.make(id))),
  row: {
    key: scopedThreadKey(scopeThreadRef(row.environmentId ?? STUDIO, ThreadId.make(id))),
    environmentId: STUDIO,
    threadId: ThreadId.make(id),
    title: id,
    nodeLabel: "Studio",
    projectLabel: "ryco",
    project: null,
    isChat: false,
    isWorktree: true,
    worktreeLabel: "fix/login",
    contextLabel: "",
    state: "idle",
    statusLabel: "Idle",
    updatedAt: "2026-10-15T14:00:00.000Z",
    changeRequest: null,
    roleLabel: null,
    followUpQueue: null,
    providerDriver: "claudeAgent",
    providerLabel: "Claude",
    attentionState: "active",
    snoozedUntil: null,
    canSettle: true,
    canArchive: true,
    pinned: false,
    lineage: null,
    settlementBlocker: null,
    mutationEnabled: true,
    mutationBlocker: null,
    ...row,
  },
  status: "done",
  shelf: null,
  changedAt: 0,
  startedAt: null,
  background: false,
  restedAt: 0,
  failure: null,
  limit: null,
  queued: 0,
  branch: null,
  providerLabel: null,
  pullRequest: null,
  projectKey: "p",
  projectLabel: "ryco",
  children: [],
  ...fields,
});

/** The lineage of a chat that `parent` started. */
export const startedBy = (parent: string): Pick<InboxThreadRow, "lineage"> => ({
  lineage: {
    parentThreadId: ThreadId.make(parent),
    rootThreadId: ThreadId.make(parent),
    relationship: "delegated",
  },
});

type Thread = HomeGroupSource["threads"][number];

/** What a chat records about its group; `peers` are chats that wrote to it. */
export const recorded = ({
  title,
  peers,
  startedBy: parent,
}: {
  readonly title?: string;
  readonly peers?: ReadonlyArray<string>;
  readonly startedBy?: string;
}): Partial<Thread> => ({
  workGroup: {
    ...(title === undefined ? {} : { customTitle: title }),
    ...(peers === undefined
      ? {}
      : {
          peers: peers.map((id) => ({ environmentId: STUDIO, threadId: ThreadId.make(id) })),
        }),
    ...(parent === undefined
      ? {}
      : {
          startedBy: {
            environmentId: EnvironmentId.make("another name"),
            threadId: ThreadId.make(parent),
            nodeLabel: "Studio",
          },
        }),
  },
});

/** What the grouping reads for these chats. They started in the order they come in. */
export const homeGroupSource = (
  chats: ReadonlyArray<HomeChat>,
  fields: Readonly<Record<string, Partial<Thread>>> = {},
  away: ReadonlySet<string> = new Set(),
): HomeGroupSource => ({
  threads: chats.map(
    ({ row }, index) =>
      ({
        id: row.threadId,
        environmentId: row.environmentId,
        title: row.title,
        createdAt: new Date(index * 60_000).toISOString(),
        lineage: row.lineage,
        ...(row.temporary ? { temporary: {} } : {}),
        ...fields[row.threadId],
      }) as Thread,
  ),
  environments: [...new Map(chats.map(({ row }) => [row.environmentId, row.nodeLabel]))].map(
    ([environmentId, label]) => ({ environmentId, label }),
  ),
  away,
});

export interface HomeListOptions extends Partial<HomeItemsInput> {
  readonly source?: HomeGroupSource;
  readonly choices?: ReadonlyMap<string, HomeGroupChoice>;
}

/** The home as its list lists it. */
export function homeList(
  chats: ReadonlyArray<HomeChat>,
  { source = homeGroupSource(chats), choices = new Map(), ...input }: HomeListOptions = {},
) {
  const sections = buildHomeSections(
    chats,
    new Map(chats.map(({ key, row }) => [key, row.lineage])),
  );
  const groups = groupHomeChats(chats, source);
  return homeItems({
    sections,
    entries: buildHomeEntries(sections, groups),
    projects: buildHomeProjects(sections, groups, source),
    rowsOf: (entry, layout) => entryRows(entry, layout, choices),
    groupOf: ({ key }) => groups.byChatKey.get(key) ?? null,
    filter: "all",
    outside: 0,
    workingFolded: false,
    openShelves: new Set(),
    openHosts: new Set(),
    settledVisibleCount: 20,
    archivedCount: 0,
    t,
    ...input,
  });
}
