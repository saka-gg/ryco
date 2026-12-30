import {
  selectAgentControlProposalsForThread,
  selectCompletionReturnsByChildThreadId,
  useAgentControlStore,
} from "@ryco/client-runtime/state/agentControl";
import {
  deriveThreadAgentPanelModel,
  deriveThreadSubagents,
  emptyAgentPanelModel,
  hasThreadAgentActivity,
  isThreadAgentSessionLive,
} from "@ryco/client-runtime/state/session";
import {
  isArchivedThreadStub,
  isDelegatedThreadLineage,
  isThreadHiddenWhileSharing,
  selectDelegatedChildThreadsForThreadRef,
  selectSidebarThreadSummaryByRef,
  useStore,
  visibleThreadsWhileSharing,
  type SharingPrivacy,
  type SidebarThreadSummary,
  type Thread,
} from "@ryco/client-runtime/state/threads";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";

import type { TopicSource } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import { agentControls } from "./agentActions.ts";
import type { threadContract, ThreadParams, WireAgent } from "./contract.ts";
import {
  buildThreadAgentsSheetModel,
  threadAgentsSheetSummary,
  type ThreadAgentRow,
  type ThreadAgentsSheetInput,
} from "./model/threadAgentsSheetModel.ts";
import { createThreadReader, type ThreadReader, type ThreadView } from "./reader.ts";
import type { ThreadServices } from "./services.ts";
import { threadTexts, type ThreadTexts } from "./texts.ts";

type AgentsTopic = (typeof threadContract)["topics"]["agents"];
type Activities = Thread["activities"];
type Queue = ReturnType<typeof useAgentControlStore.getState>["queueByEnvironmentId"][string];

const NO_ACTIVITIES: Activities = [];

/** Every agent and chat this one set working, by the rules of web's Agents panel. */
export function createThreadAgents({ core }: Pick<ThreadServices, "core">, reader: ThreadReader) {
  const { sharingMode } = core.settings;
  const panelOf = derived(
    (input: {
      readonly activities: Activities;
      readonly sessionLive: boolean;
      readonly parentTurnState: NonNullable<Thread["latestTurn"]>["state"] | null;
    }) =>
      hasThreadAgentActivity(input.activities)
        ? deriveThreadAgentPanelModel({
            activities: input.activities,
            transcriptSubagents: deriveThreadSubagents(input.activities, input),
            sessionLive: input.sessionLive,
          })
        : emptyAgentPanelModel(),
  );
  const childrenOf = derived(
    (input: {
      readonly rows: ReturnType<typeof selectDelegatedChildThreadsForThreadRef>;
      readonly privacy: SharingPrivacy;
    }) =>
      visibleThreadsWhileSharing(input.rows, input.privacy).filter(
        (thread): thread is SidebarThreadSummary => !isArchivedThreadStub(thread),
      ),
  );
  const returnsOf = derived(({ queue }: { readonly queue: Queue | undefined }) =>
    selectCompletionReturnsByChildThreadId(
      queue === undefined ? [] : selectAgentControlProposalsForThread(queue, reader.threadId),
      reader.threadId,
    ),
  );
  const build = derived(
    (input: { readonly [Key in keyof ThreadAgentsSheetInput]: ThreadAgentsSheetInput[Key] }) =>
      buildThreadAgentsSheetModel(input),
  );
  return (view: ThreadView) => {
    const { chrome } = view;
    return build({
      panel: panelOf({
        activities: chrome?.activities ?? NO_ACTIVITIES,
        sessionLive: isThreadAgentSessionLive(chrome?.session),
        parentTurnState: chrome?.latestTurn?.state ?? null,
      }),
      delegatedChildren: childrenOf({
        rows: selectDelegatedChildThreadsForThreadRef(useStore.getState(), reader.ref),
        privacy: sharingMode.privacy(),
      }),
      environment: view.environment ?? undefined,
      runtimeSessionId: chrome?.session?.runtimeSessionId ?? null,
      stopReady: view.connected && view.mutationReady && !view.cached.actionsDisabled,
      offline: view.cached.headerForcedOffline,
      completionReturns: returnsOf({
        queue: useAgentControlStore.getState().queueByEnvironmentId[reader.environmentId],
      }),
    });
  };
}

/** The chat this one was delegated by or forked from, while its machine still has it. */
export function parentOf(
  { core }: Pick<ThreadServices, "core">,
  reader: ThreadReader,
  view: ThreadView,
) {
  const { sharingMode } = core.settings;
  const lineage = view.chrome?.lineage;
  if (!lineage) return null;
  const parent = selectSidebarThreadSummaryByRef(
    useStore.getState(),
    scopeThreadRef(reader.environmentId, lineage.parentThreadId),
  );
  if (!parent || isThreadHiddenWhileSharing(parent, sharingMode.privacy())) return null;
  const t = threadTexts.read();
  const title = parent.title.trim() || t("parent.untitled");
  const { sourceMessageId } = lineage;
  const delegated = isDelegatedThreadLineage(lineage);
  return {
    threadId: parent.id,
    messageId: delegated ? null : (sourceMessageId ?? null),
    label: title,
    accessibilityLabel: t(delegated ? "parent.delegated" : "parent.forked", { title }),
  };
}

const wireAgent = (
  sectionId: string,
  row: ThreadAgentRow,
  controls: ReturnType<typeof agentControls>,
): WireAgent => ({
  ...controls,
  id: row.key,
  sectionId,
  label: row.label,
  role: row.role,
  statusLabel: row.statusLabel,
  tone: row.tone,
  // A finished agent can be named after its result: once is enough.
  activity: row.activity === row.label ? null : row.activity,
  activityFailed: row.activityFailed,
  runningSince: row.elapsed?.kind === "live" ? row.elapsed.since : null,
  elapsedLabel: row.elapsed?.kind === "frozen" ? row.elapsed.text : null,
  threadId: row.childThreadId,
  details: row.details && {
    title: row.details.title,
    facts: row.details.facts,
    // Its row says the last one and its result ends the list; a step can be reported twice.
    recent: row.details.recentActivity
      .map(({ summary }) => summary)
      .filter(
        (summary, index, all) =>
          summary !== all[index - 1] &&
          summary !== row.details?.outcome?.text &&
          summary !== row.activity,
      ),
    outcome: row.details.outcome?.text ?? null,
    outcomeFailed: row.details.outcome?.failed === true,
  },
});

export function agentsTopic(
  services: ThreadServices,
  params: ThreadParams,
): TopicSource<AgentsTopic> {
  const reader = createThreadReader(services, params);
  const readAgents = createThreadAgents(services, reader);
  const { agentStops } = services;
  const wire = derived(
    ({
      model,
      t,
    }: {
      readonly model: ReturnType<typeof readAgents>;
      readonly t: ThreadTexts;
      readonly stops: number;
    }) => ({
      state: {
        summary: threadAgentsSheetSummary(model),
        stoppingLabel: t("agent.stopping"),
        messageHint: t("agent.messageHint"),
        sections: model.sections.map(({ key, title, status }) => ({ id: key, title, status })),
      },
      lists: {
        agents: model.sections.flatMap(({ key, rows }) =>
          rows.map((row) => wireAgent(key, row, agentControls(agentStops, reader, row))),
        ),
      },
    }),
  );
  return {
    read: () =>
      wire({
        model: readAgents(reader.read()),
        t: threadTexts.read(),
        stops: agentStops.revision(),
      }),
    subscribe: (onChange) => {
      const release = reader.retain(false);
      const stop = subscribeAll(
        [
          reader.subscribe,
          agentStops.subscribe,
          threadTexts.subscribe,
          (listener) => useAgentControlStore.subscribe(listener),
          services.core.settings.sharingMode.subscribe,
        ],
        onChange,
      );
      return () => {
        stop();
        release();
      };
    },
  };
}
