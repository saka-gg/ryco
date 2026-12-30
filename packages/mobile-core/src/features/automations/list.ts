import {
  failedScheduleProposals,
  isSchedulePaused,
  type ScheduleProposal,
  type ScheduleRow,
} from "@ryco/client-runtime/state/agentControl";
import {
  approveProposalLabel,
  lapsedWords,
  proposalHead,
  rejectProposalLabel,
  runStatusLabel,
  scheduleWhenLine,
} from "@ryco/client-runtime/state/automations/words";
import { automationCheckoutKey } from "@ryco/client-runtime/state/automations/projectCounts";
import type { AutomationCentreSnapshot } from "@ryco/contracts";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { missedRunsNoticeView } from "@ryco/client-runtime/state/automations/missedRunsNotice";
import { countdown, toMs } from "@ryco/shared/automationSchedule";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { buildMachinePickerModel } from "../chats/model/machinePickerModel.ts";
import { machineFactsSource, type MachineFactsOf } from "../chats/sources.ts";
import { nodeConnected } from "../settings/model/nodeSettingsTargets.ts";
import type { automationsContract } from "./contract.ts";
import type { AutomationsData, AutomationsSnapshot } from "./data.ts";
import { scheduledPreview, type ScheduledFilter } from "./model/scheduledModel.ts";
import {
  definitionCadence,
  isElsewhere,
  nextWords,
  oneFullStop,
  type AutomationWords,
} from "./words.ts";

type ListTopic = (typeof automationsContract)["topics"]["list"];
type SectionTopic = (typeof automationsContract)["topics"]["section"];
type ListValue = TopicValue<ListTopic>;
type Row = ListValue["lists"]["rows"][number];
type Tone = Row["nextTone"];

/** The switch of an automation: where it stands, or where it will once a change is approved. */
export function switchOf(row: ScheduleRow, wanted: boolean | undefined, editable: boolean) {
  const change = row.proposal?.kind;
  const isWaiting = change === "pause" || change === "resume";
  return {
    hasSwitch: row.automation !== null && row.state !== "finished",
    isOn: wanted ?? (isWaiting ? change === "resume" : !isSchedulePaused(row.automation)),
    // Another change comes first: the machine takes one at a time.
    canSwitch: editable && wanted === undefined && (row.proposal === null || isWaiting),
  };
}

export const decisionOf = (
  proposal: ScheduleProposal,
  { t }: AutomationWords,
  isEnabled: boolean,
) => ({
  proposalId: proposal.id,
  title: proposalHead(proposal.kind, t),
  approve: approveProposalLabel(proposal.kind, t),
  reject: rejectProposalLabel(proposal.kind, t),
  isEnabled,
});

/** "Due today 09:00 · expires in 12m". */
export function dueWords(
  due: { readonly scheduledForMs: number; readonly expiresAtMs: number },
  nowMs: number,
  { own, time }: AutomationWords,
): string {
  const when = time.when(due.scheduledForMs, nowMs);
  const left = due.expiresAtMs - nowMs;
  return left > 0 ? own("list.due", { when, left: countdown(left) }) : own("list.dueNow", { when });
}

function nextOf(
  row: ScheduleRow,
  nowMs: number,
  words: AutomationWords,
): { readonly text: string; readonly tone: Tone } {
  const { t, own, time } = words;
  if (row.dueRun !== null) return { text: dueWords(row.dueRun, nowMs, words), tone: "attention" };
  if (row.activeRun !== null)
    return { text: runStatusLabel(row.activeRun.run.status, t), tone: "plain" };
  if (row.state === "pending-create") return { text: own("list.notActive"), tone: "quiet" };
  if (row.state === "lapsed" && row.lapsed !== null)
    return { text: lapsedWords(row.lapsed.kind, t).title, tone: "attention" };
  if (row.state === "scheduled" && row.nextRunAt !== null)
    return {
      text: nextWords(row.nextRunAt, nowMs, words, isElsewhere(row.def.schedule)),
      tone: "plain",
    };
  if (row.def.schedule.kind === "webhook" && !isSchedulePaused(row.automation))
    return { text: own("list.webhookNext"), tone: "quiet" };
  const line = scheduleWhenLine(row, nowMs, t, time);
  return {
    text: line.kind === "quiet" ? oneFullStop(line.text) : own("list.next", { when: line.at }),
    tone: "quiet",
  };
}

/** Approved changes of a project its machine could not make. */
export const failuresOf = (
  data: Pick<AutomationsSnapshot, "queues" | "dismissed" | "nowMs">,
  snapshot: AutomationCentreSnapshot,
  projectId: ProjectId,
) =>
  failedScheduleProposals({
    projectId,
    snapshot,
    queueProposals: [...data.queues.values()].flat(),
    dismissedLapsed: data.dismissed,
    nowMs: data.nowMs,
  });

function writeRows(
  data: AutomationsSnapshot,
  groups: ReturnType<AutomationsData["list"]>["groups"],
  editable: (environmentId: string) => boolean,
): Row[] {
  const { words, nowMs } = data;
  const { t, own, time } = words;
  return groups.flatMap((group) =>
    group.rows.map(({ key, item }, index): Row => {
      const { row } = item;
      const canChange = editable(item.environmentId);
      const next = nextOf(row, nowMs, words);
      const title = row.title.trim() || t("detail.untitled");
      return {
        id: key,
        reference: {
          environmentId: item.environmentId,
          projectId: item.projectId,
          automationId: row.id,
        },
        heading: index === 0 ? group.title : null,
        isFirst: index === 0,
        isLast: index === group.rows.length - 1,
        title,
        cadence: definitionCadence(row.def, nowMs, words),
        next: next.text,
        nextTone: next.tone,
        last:
          row.lastRun !== null
            ? own("list.lastRun", {
                rel: time.rel(toMs(row.lastRun.run.scheduledFor), nowMs),
                status: runStatusLabel(row.lastRun.run.status, t),
              })
            : row.automation !== null && row.dueRun === null && row.activeRun === null
              ? own("list.noRuns")
              : null,
        lastTone: row.lastRun?.run.status === "failed" ? "danger" : "quiet",
        ...switchOf(row, data.wanted.get(key), canChange),
        switchLabel: own("list.switch", { title }),
        decision:
          row.proposal === null
            ? null
            : decisionOf(row.proposal, words, canChange && !data.deciding.has(row.proposal.id)),
      };
    }),
  );
}

/** What asks for the person: runs a machine missed while it was off, and runs that wait. */
function asksOf(
  { deciding, nowMs, words }: AutomationsSnapshot,
  list: Pick<ReturnType<AutomationsData["list"]>, "missed" | "waiting">,
  editable: (environmentId: string) => boolean,
): Pick<ListValue["state"], "missed" | "waiting"> {
  const { own, t } = words;
  const missed = list.missed.map(({ environmentId, machineLabel, runs }) => {
    const { title, description, canRunNow } = missedRunsNoticeView(runs, {
      deviceLabel: machineLabel,
      nowMs,
      words: words.missed,
    });
    const [only] = runs;
    return {
      id: environmentId,
      title,
      text: description,
      dismiss: own("missed.dismiss"),
      proposalIds: runs.map((run) => run.proposalId),
      run:
        canRunNow && only !== undefined
          ? {
              proposalId: only.proposalId,
              reference: {
                environmentId,
                projectId: only.projectId,
                automationId: only.automationId,
              },
              label: own("missed.runNow"),
              isEnabled: editable(environmentId) && !deciding.has(only.proposalId),
            }
          : null,
    };
  });
  /** Runs the notice of their machine asks about already. */
  const isAsked = new Set(missed.flatMap((each) => (each.run ? [each.run.proposalId] : [])));
  return {
    missed,
    waiting: list.waiting.flatMap(({ due, environmentId, projectId, row, place }) =>
      due.proposalId === null || isAsked.has(due.proposalId)
        ? []
        : [
            {
              id: due.proposalId,
              reference: { environmentId, projectId, automationId: row.id },
              title: row.title.trim() || t("detail.untitled"),
              place,
              detail: [
                dueWords(due, nowMs, words),
                ...(due.coalescedOccurrences > 0
                  ? [own("detail.runMissed", { count: due.coalescedOccurrences })]
                  : []),
              ].join("\n"),
              approve: own("list.approveRun"),
              reject: own("list.reject"),
              isEnabled: editable(environmentId) && !deciding.has(due.proposalId),
            },
          ],
    ),
  };
}

const filterFor = (params: {
  readonly environmentId: string | null;
  readonly projectId: string | null;
}): ScheduledFilter => ({
  environmentId: params.environmentId === null ? null : EnvironmentId.make(params.environmentId),
  projectId: params.projectId === null ? null : ProjectId.make(params.projectId),
});

/** Automations the Tasks tab shows beside the runs that wait. */
const PREVIEW_ROWS = 2;

const STATE_ICONS: Partial<Record<ScheduleRow["state"], string>> = {
  "awaiting-approval": "hourglass",
  running: "play.circle",
  paused: "pause.circle",
  finished: "checkmark.circle",
  "pending-create": "clock.badge.questionmark",
  lapsed: "clock.badge.questionmark",
};

/** The few lines of them over the person's tasks, and the way to all. */
export function createSectionTopic(
  data: AutomationsData,
  params: SectionTopic["params"]["Type"],
): TopicSource<SectionTopic> {
  const filter = filterFor(params);
  const write = derived((snapshot: AutomationsSnapshot): TopicValue<SectionTopic> => {
    const { nowMs, words } = snapshot;
    const { own, t } = words;
    if (
      !snapshot.nodes.some(
        (node) => filter.environmentId === null || node.environmentId === filter.environmentId,
      )
    )
      return { state: { section: null }, lists: {} };
    const list = data.list(snapshot, filter);
    const { missed, waiting } = asksOf(snapshot, list, (id) => data.access(snapshot, id).editable);
    const preview = scheduledPreview(list, PREVIEW_ROWS);
    const total = list.rows.length;
    return {
      state: {
        section: {
          title: own("section.title"),
          waitingCount:
            waiting.length === 0 ? null : own("section.waiting", { count: waiting.length }),
          missed,
          waiting,
          rows: preview.map(({ key, place, item: { row, environmentId, projectId } }) => {
            const next =
              row.proposal === null
                ? nextOf(row, nowMs, words)
                : { text: proposalHead(row.proposal.kind, t), tone: "attention" as const };
            return {
              id: key,
              reference: { environmentId, projectId, automationId: row.id },
              title: row.title.trim() || t("detail.untitled"),
              detail: [
                definitionCadence(row.def, nowMs, words),
                ...(place === null || filter.projectId !== null ? [] : [place]),
              ].join(" · "),
              next: next.text,
              nextTone: next.tone,
              icon: STATE_ICONS[row.state] ?? "clock",
            };
          }),
          all:
            list.read && total === 0
              ? {
                  label: own("section.new"),
                  value: own("section.none"),
                  icon: "calendar.badge.plus",
                }
              : {
                  label: own("section.all"),
                  value:
                    total > preview.length + waiting.length
                      ? own("section.count", { count: total })
                      : null,
                  icon: "list.bullet",
                },
        },
      },
      lists: {},
    };
  });
  return { read: () => write(data.read()), subscribe: data.subscribe };
}

export function createListTopic(
  core: PhoneCore,
  data: AutomationsData,
  params: { readonly environmentId: string | null; readonly projectId: string | null },
): TopicSource<ListTopic> {
  const facts = machineFactsSource(core);
  const filter = filterFor(params);
  const write = derived(
    ({
      factsOf,
      ...snapshot
    }: AutomationsSnapshot & { readonly factsOf: MachineFactsOf }): ListValue => {
      const { own } = snapshot.words;
      const { nodes, checkouts, nowMs } = snapshot;
      const list = data.list(snapshot, filter);
      const editable = (id: string) => data.access(snapshot, id).editable;
      const shownNodes = nodes.filter(
        (node) => filter.environmentId === null || node.environmentId === filter.environmentId,
      );
      const isConnected = shownNodes.some(nodeConnected);
      const picker = buildMachinePickerModel({
        environments: nodes,
        selected: filter.environmentId,
        factsOf,
        now: nowMs,
      });
      const home = checkouts.find(
        (checkout) =>
          editable(checkout.environmentId) &&
          (filter.environmentId === null || checkout.environmentId === filter.environmentId) &&
          (filter.projectId === null || checkout.projectId === filter.projectId),
      );
      const { missed, waiting } = asksOf(snapshot, list, editable);
      const newIn =
        home === undefined
          ? null
          : { environmentId: home.environmentId, projectId: home.projectId };
      const isEmpty = list.rows.length === 0;
      const isReading = !list.read && list.unavailable === 0 && checkouts.length > 0;
      const empty = (): ListValue["state"]["empty"] => {
        if (!isEmpty || (isReading && isConnected)) return null;
        if (!list.read && isConnected && list.unavailable > 0)
          return {
            title: own("empty.unavailableTitle"),
            detail: own("empty.unavailableDetail"),
            action: "refresh",
            actionLabel: own("empty.retry"),
          };
        if (newIn === null && !isConnected && snapshot.switchedOff.length > 0)
          return {
            title: own("empty.offTitle"),
            detail: own("empty.offDetail", {
              machines: snapshot.switchedOff.map((node) => node.label).join(", "),
            }),
            action: "machines",
            actionLabel: own("empty.machines"),
          };
        if (newIn === null)
          return {
            title: own("empty.offlineTitle"),
            detail: own("empty.offlineDetail"),
            action: "machines",
            actionLabel: own("empty.machines"),
          };
        return {
          title: own("empty.title"),
          detail: own("empty.detail"),
          action: "new",
          actionLabel: own("empty.new"),
        };
      };
      const away = isEmpty
        ? []
        : shownNodes.filter(
            (node) =>
              !nodeConnected(node) &&
              list.rows.some((row) => row.item.environmentId === node.environmentId),
          );
      return {
        state: {
          title: own("title.list"),
          machinesTitle: own("machines.title"),
          machinesStatus: picker.allStatus,
          machinesDetail: picker.allDetail,
          machines: picker.rows.map((row) => ({
            id: row.environmentId,
            label: row.label,
            kind: factsOf(row.environmentId, row.label).kind,
            tone: row.tone,
            status: row.status,
            detail: row.detail,
          })),
          selectedMachineId: picker.rows.find((row) => row.selected)?.environmentId ?? null,
          loading: isEmpty && isReading && isConnected ? own("list.loading") : null,
          waitingTitle: own("list.waiting"),
          waiting,
          failed: checkouts.flatMap((checkout) => {
            const entry = snapshot.entries.get(
              automationCheckoutKey(checkout.environmentId, checkout.projectId),
            );
            const isShown =
              (filter.environmentId === null || checkout.environmentId === filter.environmentId) &&
              (filter.projectId === null || checkout.projectId === filter.projectId);
            if (!isShown || entry?.status !== "ready") return [];
            return failuresOf(snapshot, entry.snapshot, checkout.projectId).map((change) => {
              const title =
                (change.after ?? change.before)?.execution.title.trim() ||
                snapshot.words.t("detail.untitled");
              return {
                id: change.id,
                title:
                  change.kind === "create"
                    ? own("list.createFailed", { title })
                    : own("list.changeFailed", { title }),
                text: change.failure ?? "",
                dismiss: lapsedWords("edit", snapshot.words.t).dismiss,
              };
            });
          }),
          missed,
          notice:
            away.length > 0
              ? own("list.saved", {
                  count: away.length,
                  machines: away.map((node) => node.label).join(", "),
                })
              : !isEmpty && list.unavailable > 0 && isConnected
                ? own("list.unavailable")
                : null,
          empty: empty(),
          newLabel: own("title.new"),
          newIn,
        },
        lists: { rows: writeRows(snapshot, list.groups, editable) },
      };
    },
  );
  return {
    read: () => write({ ...data.read(), factsOf: facts.read() }),
    subscribe: (listener) => subscribeAll([data.subscribe, facts.subscribe], listener),
  };
}
