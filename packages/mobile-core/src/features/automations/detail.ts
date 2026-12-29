import {
  diffScheduleDefinitions,
  isSchedulePaused,
  scheduleModelLabel,
  scheduleRetryState,
  scheduleRunsIn,
} from "@ryco/client-runtime/state/agentControl";
import {
  lapsedWords,
  proposalNote,
  runHistoryText,
  runStatusLabel,
  scheduleWhenLine,
} from "@ryco/client-runtime/state/automations/words";
import type {
  AgentControlAutomationDefinition,
  AutomationCentreRun,
  ProjectId,
  RuntimeMode,
  ThreadId,
} from "@ryco/contracts";
import { isChatsAutomationScope } from "@ryco/shared/projectKind";
import { countdown, nextRun, toMs } from "@ryco/shared/automationSchedule";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import { runtimeModeConfig } from "../composer/model/sessionPolicyPresentation.ts";
import type { automationsContract } from "./contract.ts";
import type {
  AutomationReference,
  AutomationsData,
  AutomationsSnapshot,
  FoundAutomation,
} from "./data.ts";
import { decisionOf, failuresOf, switchOf } from "./list.ts";
import { scheduleModelPicker } from "./model/scheduleEditorModel.ts";
import {
  definitionCadence,
  isElsewhere,
  momentWords,
  modelOptionWords,
  oneFullStop,
  placeWords,
  type AutomationWords,
} from "./words.ts";

type DetailTopic = (typeof automationsContract)["topics"]["detail"];
type DetailValue = TopicValue<DetailTopic>;
type Detail = NonNullable<DetailValue["state"]["detail"]>;
type Card = Detail["cards"][number];
type Run = DetailValue["lists"]["runs"][number];
type Threads = ReturnType<AutomationsData["threads"]>;

const runtimeModeLabel = (mode: RuntimeMode) => runtimeModeConfig[mode].label;

/** What a proposed change changes: the shared rows, and what those leave out. */
function writeChanges(
  before: AgentControlAutomationDefinition,
  after: AgentControlAutomationDefinition,
  providers: ReturnType<AutomationsData["providersOf"]>,
  nowMs: number,
  words: AutomationWords,
): Card["changes"][number][] {
  const { t, own, time } = words;
  const rows = diffScheduleDefinitions(
    before,
    after,
    { nowMs, runtimeModeLabel, providers },
    t,
    time,
  ).map((row) => {
    const isPlace = row.key === "runsIn";
    const said = ({ execution }: typeof before) => placeWords(scheduleRunsIn(execution), words);
    return {
      id: String(row.key),
      label: row.label,
      before: isPlace ? said(before) : row.before,
      after: isPlace ? said(after) : row.after,
    };
  });
  // Written below: in the person's language, for every kind of schedule, and to the minute.
  const written = new Set(["when", "nextRun", "ends"]);
  const changes = rows.filter((row) => !written.has(row.id));
  const from = before.schedule;
  const to = after.schedule;
  const times: typeof changes = [];
  const cadence = (definition: AgentControlAutomationDefinition) =>
    definitionCadence(definition, nowMs, words);
  if ((from.kind !== to.kind || from.kind === "calendar") && cadence(before) !== cadence(after))
    times.push({
      id: "when",
      label: t("words.diff.when"),
      before: cadence(before),
      after: cadence(after),
    });
  const [next, newNext] = [nextRun(from, nowMs), nextRun(to, nowMs)];
  if (from.kind !== "once" && to.kind !== "once" && newNext !== null && next !== newNext)
    times.push({
      id: "nextRun",
      label: t("words.diff.nextRun"),
      before: next === null ? null : momentWords(next, nowMs, words, isElsewhere(from)),
      after: momentWords(newNext, nowMs, words, isElsewhere(to)),
    });
  const endOf = (schedule: typeof from) => ("endsAt" in schedule ? toMs(schedule.endsAt) : null);
  const [end, newEnd] = [endOf(from), endOf(to)];
  if (newEnd !== null && newEnd !== end) {
    const isSameDay = end !== null && time.date(end, nowMs) === time.date(newEnd, nowMs);
    const said = (at: number) => (isSameDay ? time.when(at, nowMs) : time.date(at, nowMs));
    times.push({
      id: "ends",
      label: t("words.diff.ends"),
      before: end === null ? null : said(end),
      after: said(newEnd),
    });
  }
  changes.unshift(...times);
  const [model, newModel] = [before.execution.modelSelection, after.execution.modelSelection];
  if (model.model === newModel.model && model.instanceId === newModel.instanceId) {
    const optionsOf = (selection: typeof model) =>
      scheduleModelPicker(providers, selection).options.map((option) =>
        modelOptionWords(option, words),
      );
    const known = new Map(optionsOf(model).map((option) => [option.id, option.value]));
    // The shared row has the effort alone.
    for (const option of optionsOf(newModel)) {
      const value = known.get(option.id) ?? null;
      if (value === option.value) continue;
      const shared = changes.findIndex((row) => row.id === "effort");
      if (shared >= 0) changes.splice(shared, 1);
      changes.push({
        id: `option.${option.id}`,
        label: option.label,
        before: value,
        after: option.value,
      });
    }
  }
  const approval = (definition: AgentControlAutomationDefinition) =>
    definition.runPolicy === "run-without-asking"
      ? own("detail.approvalNone")
      : own("detail.approvalEach");
  if (approval(before) !== approval(after))
    changes.push({
      id: "approval",
      label: own("detail.approval"),
      before: approval(before),
      after: approval(after),
    });
  return changes;
}

function writeCards(
  data: AutomationsSnapshot,
  { row, snapshot }: FoundAutomation,
  providers: ReturnType<AutomationsData["providersOf"]>,
  projectId: ProjectId,
  editable: boolean,
): Card[] {
  const { nowMs, words, deciding } = data;
  const { t, own, time } = words;
  const cards: Card[] = [];
  const { dueRun: due, activeRun, proposal, lapsed } = row;
  if (due !== null) {
    const left = due.expiresAtMs - nowMs;
    const when = time.when(due.scheduledForMs, nowMs);
    const isEnabled = editable && due.proposalId !== null && !deciding.has(due.proposalId);
    cards.push({
      id: due.proposalId ?? "due",
      symbol: "hourglass",
      title: own("detail.runWaiting"),
      text: [
        left > 0
          ? own("detail.runDue", { when, left: countdown(left) })
          : own("detail.runDueNow", { when }),
        ...(due.coalescedOccurrences > 0
          ? [own("detail.runMissed", { count: due.coalescedOccurrences })]
          : []),
      ].join(" "),
      isError: false,
      changes: [],
      buttons:
        due.proposalId === null
          ? []
          : [
              { action: "reject", label: own("list.reject"), isPrimary: false, isEnabled },
              { action: "approve", label: own("list.approveRun"), isPrimary: true, isEnabled },
            ],
    });
  }
  if (activeRun !== null) {
    cards.push({
      id: activeRun.run.runId,
      symbol: "play.circle",
      title: runStatusLabel(activeRun.run.status, t),
      text: own("detail.starting"),
      isError: false,
      changes: [],
      buttons: [],
    });
  }
  if (proposal !== null) {
    const { title, approve, reject, isEnabled } = decisionOf(
      proposal,
      words,
      editable && !deciding.has(proposal.id),
    );
    const left = proposal.expiresAtMs - nowMs;
    cards.push({
      id: proposal.id,
      symbol: "questionmark.circle",
      title,
      text: [
        oneFullStop(proposalNote(proposal, row.automation, nowMs, t, time)),
        ...(left > 0 ? [own("detail.expires", { left: countdown(left) })] : []),
      ]
        .filter(Boolean)
        .join(" "),
      isError: false,
      changes:
        proposal.kind === "edit" && proposal.before && proposal.after
          ? writeChanges(proposal.before, proposal.after, providers, nowMs, words)
          : [],
      buttons: [
        { action: "reject", label: reject, isPrimary: false, isEnabled },
        { action: "approve", label: approve, isPrimary: true, isEnabled },
      ],
    });
  }
  if (lapsed !== null) {
    const { title, body, dismiss } = lapsedWords(lapsed.kind, t);
    cards.push({
      id: lapsed.id,
      symbol: "clock.badge.xmark",
      title,
      text: body,
      isError: false,
      changes: [],
      buttons: [
        { action: "dismiss", label: dismiss, isPrimary: false, isEnabled: true },
        {
          action: "repropose",
          label: own("detail.repropose"),
          isPrimary: true,
          isEnabled: editable,
        },
      ],
    });
  }
  if (snapshot !== null) {
    for (const change of failuresOf(data, snapshot, projectId)) {
      if (change.automationId !== row.id) continue;
      cards.push({
        id: change.id,
        symbol: "exclamationmark.triangle",
        title: own("detail.changeFailed"),
        text: change.failure ?? "",
        isError: true,
        changes: [],
        buttons: [
          {
            action: "dismiss",
            label: lapsedWords("edit", t).dismiss,
            isPrimary: false,
            isEnabled: true,
          },
        ],
      });
    }
  }
  return cards;
}

function writeRun(
  entry: AutomationCentreRun,
  reference: AutomationReference,
  { rows }: FoundAutomation,
  data: AutomationsSnapshot,
  titleOf: (threadId: ThreadId) => string | null,
  editable: boolean,
): Run {
  const { t, own, time } = data.words;
  const threadId = entry.threadIds[0] ?? null;
  const said = runHistoryText(entry, threadId === null ? null : titleOf(threadId), t);
  const status = runStatusLabel(entry.run.status, t);
  const when = time.when(entry.run.scheduledFor, data.nowMs);
  const retry = scheduleRetryState(entry, rows);
  const detail = [said.missed, said.retry ? t("history.retryPrefix") : null, said.text]
    .filter(Boolean)
    .join("");
  return {
    id: entry.run.runId,
    status,
    tone: said.tone === "err" ? "danger" : threadId === null ? "quiet" : "plain",
    when,
    detail,
    isUnread: entry.unread,
    chat: threadId === null ? null : { environmentId: reference.environmentId, threadId },
    retry: retry.ok && editable ? t("history.retry") : null,
    accessibilityLabel: [status, when, detail, ...(entry.unread ? [own("detail.unread")] : [])]
      .filter(Boolean)
      .join(", "),
  };
}

export function createDetailTopic(
  data: AutomationsData,
  reference: AutomationReference,
): TopicSource<DetailTopic> {
  const write = derived(
    ({
      threads,
      ...snapshot
    }: AutomationsSnapshot & { readonly threads: Threads }): DetailValue => {
      const { words, nowMs, nodes, checkouts } = snapshot;
      const { t, own, time } = words;
      const found = data.find(snapshot, reference);
      const node = nodes.find((each) => each.environmentId === reference.environmentId);
      if (found === null) {
        return {
          state: { ...data.absence(snapshot, reference), detail: null },
          lists: { runs: [] },
        };
      }
      const { row, key } = found;
      const { editable, reason } = data.access(snapshot, reference.environmentId);
      const checkout = checkouts.find(
        (each) =>
          each.environmentId === reference.environmentId && each.projectId === reference.projectId,
      );
      const { execution } = row.def;
      const providers = data.providersOf(reference.environmentId);
      const titleOf = (threadId: ThreadId) =>
        threads
          .find(
            (thread) => thread.id === threadId && thread.environmentId === reference.environmentId,
          )
          ?.title.trim() || null;
      const target = execution.target ?? null;
      const line = scheduleWhenLine(row, nowMs, t, time);
      const title = row.title.trim() || t("detail.untitled");
      const isWebhook = row.def.schedule.kind === "webhook";
      const moment = (when: string) =>
        isElsewhere(row.def.schedule) ? own("words.yourTime", { when }) : when;
      const detail: Detail = {
        title,
        place: [checkout?.projectName, node?.label].filter(Boolean).join(" · "),
        cadence: definitionCadence(row.def, nowMs, words, { saysZone: true }),
        state:
          row.state === "finished"
            ? t("detail.finished")
            : isSchedulePaused(row.automation)
              ? t("detail.paused")
              : row.automation === null
                ? own("list.notActive")
                : null,
        readOnly: reason,
        cards: writeCards(snapshot, found, providers, row.projectId, editable),
        ...switchOf(row, snapshot.wanted.get(key), editable),
        switchLabel: isWebhook ? own("detail.enabledWebhook") : own("detail.enabled"),
        when: [
          isWebhook
            ? { id: "trigger", label: own("detail.trigger"), value: own("detail.triggerWebhook") }
            : line.kind === "quiet"
              ? { id: "next", label: own("detail.nextRun"), value: oneFullStop(line.text) }
              : line.kind === "first"
                ? { id: "next", label: own("detail.firstRun"), value: moment(line.at) }
                : {
                    id: "next",
                    label: own("detail.nextRun"),
                    value: `${moment(line.at)} (${time.rel(line.nextRunAt, nowMs)})`,
                  },
          ...(line.kind !== "quiet" && line.tail !== null
            ? [{ id: "rest", label: own("detail.ends"), value: line.tail }]
            : []),
          ...(row.lastRun !== null
            ? [
                {
                  id: "last",
                  label: isWebhook ? own("detail.lastCall") : own("detail.lastRun"),
                  value: `${runStatusLabel(row.lastRun.run.status, t)}, ${time.when(toMs(row.lastRun.run.scheduledFor), nowMs)}`,
                },
              ]
            : isWebhook && row.automation !== null
              ? [{ id: "last", label: own("detail.lastCall"), value: own("detail.noCalls") }]
              : []),
        ],
        eachRun: own("detail.eachRun"),
        prompt: execution.prompt,
        facts: [
          {
            id: "place",
            label: own("detail.runsIn"),
            value:
              target === null
                ? placeWords(scheduleRunsIn(execution), words)
                : (titleOf(target.threadId) ?? t("chat.unavailable")),
          },
          ...(target === null &&
          execution.envMode === "worktree" &&
          !isChatsAutomationScope(execution.projectId)
            ? [
                {
                  id: "branch",
                  label: own("detail.branch"),
                  value: execution.baseRef ?? own("detail.defaultBranch"),
                },
              ]
            : []),
          {
            id: "model",
            label: own("detail.model"),
            value:
              target === null
                ? scheduleModelLabel(execution.modelSelection, providers, { effort: true })
                : own("detail.chatModel"),
          },
          {
            id: "permissions",
            label: own("detail.permissions"),
            value: runtimeModeLabel(execution.runtimeMode),
          },
          {
            id: "approval",
            label: own("detail.approval"),
            value:
              row.def.runPolicy === "run-without-asking"
                ? own("detail.approvalNone")
                : own("detail.approvalEach"),
          },
        ],
        chat:
          target === null
            ? null
            : { environmentId: reference.environmentId, threadId: target.threadId },
        openChatLabel: own("detail.openChat"),
        // A proposed change is edited as proposed; a cancellation has to be answered first.
        canChange: editable && row.proposal?.kind !== "cancel",
        editLabel: own("detail.edit"),
        cancel:
          row.automation === null || row.proposal !== null || row.state === "finished"
            ? null
            : {
                label: own("detail.cancel"),
                title: own("detail.cancelTitle"),
                message: own("detail.cancelMessage"),
                confirm: own("detail.cancelConfirm"),
                keep: own("detail.keep"),
              },
        footer: own("detail.approvalNote"),
        runsTitle: own("detail.runs"),
        noRuns: own("detail.noRuns"),
      };
      return {
        state: { loading: null, missing: null, detail },
        lists: {
          runs: row.history.map((entry) =>
            writeRun(entry, reference, found, snapshot, titleOf, editable),
          ),
        },
      };
    },
  );
  return {
    read: () => write({ ...data.read(), threads: data.threads() }),
    subscribe: (listener) => subscribeAll([data.subscribe, data.subscribeThreads], listener),
  };
}
