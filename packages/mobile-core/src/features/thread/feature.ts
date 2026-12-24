import { scopeProjectRef, scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { TimelineEntry } from "@ryco/client-runtime/state/session";
import {
  createThreadSelectorByRef,
  selectEnvironmentState,
  selectProjectByRef,
  selectThreadAvailabilityByRef,
  selectThreadDetailLoaded,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { projectDisplayLabel } from "@ryco/client-runtime/state/composer";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import { retainThreadDetailScopes } from "../../connection/threadDetailScopes.ts";
import type { PhoneCore } from "../../runtime.ts";
import { homeEnvironmentsSource } from "../chats/homeEnvironments.ts";
import { inboxThreadStatus } from "../chats/model/inboxModel.ts";
import { threadContract } from "./contract.ts";
import { createThreadTimelineBuilder } from "./model/threadTimelineModel.ts";
import { timelineRowOf } from "./timelineRow.ts";

type TimelineParams = (typeof threadContract)["topics"]["timeline"]["params"]["Type"];

/** What a reader who scrolled up asks for. */
const OLDER_PAGE = 100;
const OLDER_FAILED = "Older messages could not be loaded.";

const refOf = ({ environmentId, threadId }: TimelineParams) =>
  scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId));

function timelineSource(core: PhoneCore, params: TimelineParams) {
  const ref = refOf(params);
  const { supervisor } = core.registry.driver;
  const environments = homeEnvironmentsSource(core);
  const selectThread = createThreadSelectorByRef(ref);
  const buildTimeline = createThreadTimelineBuilder();
  const rows = derived((input: { readonly timeline: ReadonlyArray<TimelineEntry> }) =>
    input.timeline.map(timelineRowOf),
  );
  const NO_ROWS: ReadonlyArray<TimelineEntry> = [];

  return {
    read: () => {
      const state = useStore.getState();
      const environmentState = selectEnvironmentState(state, ref.environmentId);
      const thread = selectThread(state);
      const summary = environmentState.sidebarThreadSummaryById[ref.threadId];
      const environment = environments
        .read()
        .find((candidate) => candidate.environmentId === ref.environmentId);
      const project = thread
        ? selectProjectByRef(state, scopeProjectRef(ref.environmentId, thread.projectId))
        : undefined;
      const status =
        summary && "session" in summary ? inboxThreadStatus(summary, environment) : null;
      const older = environmentState.threadHistoryLoadByThreadId?.[ref.threadId]?.messages;
      const phase =
        selectThreadAvailabilityByRef(state, ref) === "missing"
          ? ("missing" as const)
          : selectThreadDetailLoaded(state, ref)
            ? ("ready" as const)
            : ("loading" as const);
      return {
        state: {
          phase,
          title: thread?.title ?? "",
          subtitle: [environment?.label, project && projectDisplayLabel(project, "")]
            .filter(Boolean)
            .join(" · "),
          statusLabel: status?.label ?? "",
          working: status?.state === "working",
          hasOlder:
            environmentState.threadHistoryByThreadId?.[ref.threadId]?.messages.hasMoreBefore ===
            true,
          loadingOlder: older?.status === "loading",
          olderError: older?.status === "error" ? OLDER_FAILED : null,
        },
        lists: { rows: rows({ timeline: buildTimeline(thread)?.timeline ?? NO_ROWS }) },
      };
    },
    subscribe: (onChange: () => void) => {
      const release = supervisor.retainThreadDetailSubscription(ref.environmentId, ref.threadId, {
        view: true,
      });
      const releaseMachine = retainThreadDetailScopes(ref.environmentId, ref.threadId);
      const blur = supervisor.focusThreadDetailView(ref.environmentId, ref.threadId);
      const stop = subscribeAll(
        [environments.subscribe, (listener) => useStore.subscribe(listener)],
        onChange,
      );
      return () => {
        stop();
        blur();
        releaseMachine();
        release();
      };
    },
  };
}

const loadOlderFailure = failureOf(threadContract.commands.loadOlder);

export function threadFeature(core: PhoneCore): Feature {
  return implementFeature(threadContract, {
    topics: { timeline: (params) => timelineSource(core, params) },
    commands: {
      loadOlder: async (payload) => {
        const ref = refOf(payload);
        const page = selectEnvironmentState(useStore.getState(), ref.environmentId)
          .threadHistoryByThreadId?.[ref.threadId]?.messages;
        if (!page?.hasMoreBefore) return {};
        try {
          await core.registry.driver.supervisor.loadOlderThreadHistory({
            environmentId: ref.environmentId,
            threadId: ref.threadId,
            collection: "messages",
            page,
            limit: OLDER_PAGE,
            priority: "foreground",
          });
          return {};
        } catch (error) {
          throw loadOlderFailure("not-loaded", OLDER_FAILED, error);
        }
      },
    },
  });
}
