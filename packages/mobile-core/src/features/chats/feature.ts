import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  selectProjectsAcrossEnvironments,
  selectSidebarThreadsAcrossEnvironments,
  selectSidebarWorktreesAcrossEnvironments,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { excludeChatProjects } from "@ryco/shared/projectKind";

import { implementFeature, type Feature, type TopicValue } from "../../bridge/implement.ts";
import { derived, every, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { chatsContract } from "./contract.ts";
import { homeEnvironmentsSource } from "./homeEnvironments.ts";
import { createHomeSummaryStabilizer } from "./model/homeDataModel.ts";
import { buildChatsListing, summarizeDelegatedGroup } from "./model/inboxDelegationModel.ts";
import {
  buildInboxSections,
  createInboxSectionStabilizer,
  INBOX_EMPTY_COPY,
  resolveInboxEmptyState,
  type InboxEnvironment,
  type InboxSection,
  type InboxThreadRow,
} from "./model/inboxModel.ts";

type ListTopic = (typeof chatsContract)["topics"]["list"];
type Params = ListTopic["params"]["Type"];
type Row = ListTopic["lists"]["rows"]["item"]["Type"];

/** Snoozes end, threads auto-settle and limits lift with time alone. */
const CLOCK_MS = 30_000;

const NO_LINEAGE = null;

function wireRow(row: InboxThreadRow, parentId: string | null): Row {
  return {
    id: row.key,
    environmentId: row.environmentId,
    threadId: row.threadId,
    parentId,
    title: row.title,
    context: row.contextLabel,
    machineLabel: row.nodeLabel,
    projectLabel: row.projectLabel,
    state: row.state,
    statusLabel: row.statusLabel,
    updatedAt: row.updatedAt,
    pinned: row.pinned,
    woke: row.woke === true,
    delegatedSummary: row.delegatedChildren?.length
      ? summarizeDelegatedGroup(row.delegatedChildren).text
      : null,
    queueLabel: row.followUpQueue?.label ?? null,
    providerDriver: row.providerDriver,
    providerLabel: row.providerLabel,
  };
}

function wireSections(sections: ReadonlyArray<InboxSection>) {
  const rows: Row[] = [];
  const runs = sections.map((section) => {
    const start = rows.length;
    for (const row of section.rows) {
      rows.push(wireRow(row, null));
      for (const child of row.delegatedChildren ?? []) rows.push(wireRow(child, row.key));
    }
    return {
      id: section.key,
      title: section.title,
      count: section.rows.length,
      rowCount: rows.length - start,
    };
  });
  return { runs, rows };
}

function listSource(core: PhoneCore, params: Params) {
  const environmentScope =
    params.environmentId === null ? null : EnvironmentId.make(params.environmentId);
  const environments = homeEnvironmentsSource(core);
  const stabilizeThreads =
    createHomeSummaryStabilizer<
      ReturnType<typeof selectSidebarThreadsAcrossEnvironments>[number]
    >();
  const stabilizeSections = createInboxSectionStabilizer();

  const build = derived(
    (input: {
      readonly environments: ReadonlyArray<InboxEnvironment>;
      readonly projects: ReturnType<typeof selectProjectsAcrossEnvironments>;
      readonly worktrees: ReturnType<typeof selectSidebarWorktreesAcrossEnvironments>;
      readonly threads: ReturnType<typeof stabilizeThreads>;
      readonly nowMs: number;
    }): TopicValue<ListTopic> => {
      const listed = new Set(input.environments.map((environment) => environment.environmentId));
      const projects = input.projects.filter((project) => listed.has(project.environmentId));
      const threads = input.threads.filter((thread) => listed.has(thread.environmentId));
      const sections = stabilizeSections(
        buildInboxSections({
          projects,
          worktrees: input.worktrees.filter((worktree) => listed.has(worktree.environmentId)),
          threads,
          environments: input.environments,
          nodeScope: environmentScope,
          projectScope: params.projectKey,
          nowMs: input.nowMs,
        }),
      );
      const listing = buildChatsListing(
        sections,
        params.filter,
        new Map(
          threads.map((thread) => [
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
            "lineage" in thread ? thread.lineage : NO_LINEAGE,
          ]),
        ),
      );
      const { runs, rows } = wireSections(listing.sections);
      const loading = input.environments.some(
        (environment) =>
          !environment.shellCurrent &&
          (environment.connectionState === "connected" ||
            environment.connectionState === "read-only" ||
            environment.connectionState === "reconnecting"),
      );
      const empty =
        rows.length > 0 || (loading && threads.length === 0)
          ? null
          : resolveInboxEmptyState({
              environmentCount: input.environments.length,
              projectCount: excludeChatProjects(projects).length,
              threadCount: threads.filter((thread) => thread.archivedAt === null).length,
              hasFilter:
                params.filter !== "all" ||
                params.environmentId !== null ||
                params.projectKey !== null,
            });
      return {
        state: {
          loading,
          chips: listing.chips,
          sections: runs,
          emptyState: empty === null ? null : { action: empty, ...INBOX_EMPTY_COPY[empty] },
        },
        lists: { rows },
      };
    },
  );

  // Read at the clock's own pace, so a store change alone never moves it.
  let nowMs = Date.now();
  return {
    read: () => {
      const state = useStore.getState();
      return build({
        environments: environments.read(),
        projects: selectProjectsAcrossEnvironments(state),
        worktrees: selectSidebarWorktreesAcrossEnvironments(state),
        threads: stabilizeThreads(selectSidebarThreadsAcrossEnvironments(state)),
        nowMs,
      });
    },
    subscribe: (onChange: () => void) =>
      subscribeAll(
        [
          environments.subscribe,
          (listener) => useStore.subscribe(listener),
          (listener) =>
            every(CLOCK_MS)(() => {
              nowMs = Date.now();
              listener();
            }),
          core.hub.retainWorkspace,
        ],
        onChange,
      ),
  };
}

export function chatsFeature(core: PhoneCore): Feature {
  return implementFeature(chatsContract, {
    topics: { list: (params) => listSource(core, params) },
    commands: {},
  });
}
