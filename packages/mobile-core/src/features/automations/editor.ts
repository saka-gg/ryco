// The form for a new automation and for a change to one. It lives in the core: the phone sends
// each edit and shows what comes back.
import {
  definitionFromDraft,
  scheduleDraftKey,
  scheduleModelLabel,
  scheduleRunsIn,
  validateScheduleDraft,
  type ScheduleDraft,
} from "@ryco/client-runtime/state/agentControl";
import {
  applyDraftFix,
  defaultScheduleModel,
  emptyModelSelection,
  modelMissing,
  withStart,
} from "@ryco/client-runtime/state/automations/editor";
import { dateFormat } from "@ryco/client-runtime/state/automations/timeWords";
import { automationCheckoutKey } from "@ryco/client-runtime/state/automations/projectCounts";
import type { ProviderOptionSelectionValue, RuntimeMode } from "@ryco/contracts";
import { AgentControlAutomationId } from "@ryco/contracts/agent-control";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { isChatProject, isChatsAutomationScope } from "@ryco/shared/projectKind";
import {
  AUTOMATION_LIMITS,
  countRuns,
  DAY_MS,
  detectUntilMode,
  endFor,
  firstRun,
  HOUR_MS,
  localTimeZone,
  MINUTE_MS,
  UNTIL_PRESETS,
  untilLimit,
  WEEK_MS,
  type ScheduleInput,
} from "@ryco/shared/automationSchedule";
import {
  selectProjectsAcrossEnvironments,
  sortThreads,
  useStore,
} from "@ryco/client-runtime/state/threads";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell, derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import {
  applyModelOption,
  listModelPickerEntries,
  resolveModelPickerSelection,
} from "../composer/model/modelPickerModel.ts";
import { offeredTokenModes, tokenModeConfig } from "../composer/model/sessionPolicyPresentation.ts";
import type { AutomationEdit, automationsContract } from "./contract.ts";
import type { AutomationsData, AutomationsSnapshot } from "./data.ts";
import {
  scheduleEditorOpening,
  scheduleModelPicker,
  schedulePolicyModel,
  scheduleRepeatOf,
  scheduleShowsModelPicker,
  scheduleTokenMode,
  withRepeat,
  withScheduleModel,
  type ScheduleEditorMode,
} from "./model/scheduleEditorModel.ts";
import { draftProblems, type DraftProblem } from "./problems.ts";
import {
  draftCadence,
  intervalWords,
  isElsewhere,
  modelOptionWords,
  momentWords,
  placeWords,
  zoneName,
} from "./words.ts";

type EditorTopic = (typeof automationsContract)["topics"]["editor"];
type EditorValue = TopicValue<EditorTopic>;
type Form = NonNullable<EditorValue["state"]["form"]>;

export interface EditorParams {
  readonly formId: string;
  readonly environmentId: string;
  readonly projectId: string;
  readonly mode: ScheduleEditorMode;
  readonly automationId: string | null;
}

type SaveAnswer = (typeof automationsContract)["commands"]["save"]["result"]["Type"];

interface OpenForm {
  readonly environmentId: string;
  readonly draft: ScheduleDraft;
  readonly initialKey: string;
  /** As it opened: anything else is the person's and not to be lost. */
  readonly openedKey: string;
  /** One that had a webhook when it opened has its address already. */
  readonly openedKind: ScheduleDraft["kind"];
  /** What the machine had when it opened: a change of it made elsewhere since is not overwritten. */
  readonly openedRevision: number | null;
  /** One for all tries to save, so that a machine that missed its answer knows it again. */
  readonly newId: AgentControlAutomationId;
  readonly isNew: boolean;
  /** "An existing chat" was picked, but not yet which. */
  readonly isChoosingChat: boolean;
  readonly attempted: boolean;
  readonly titleTouched: boolean;
  readonly saving: boolean;
  readonly refused: string | null;
}

/** A sheet that was covered or is redrawn finds its form again for this long. */
const KEEP_MS = 60_000;
const QUARTER_MS = 15 * MINUTE_MS;
const LONGEST_INTERVAL_MS = AUTOMATION_LIMITS.horizonMs;
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;
/** A Sunday, to name weekdays by. */
const SUNDAY = new Date(2024, 0, 7, 12).getTime();
const REPEATS = ["days", "interval", "once", "webhook"] as const;
const UNITS = ["minutes", "hours", "days"] as const;
const UNIT_START = { minutes: 30 * MINUTE_MS, hours: HOUR_MS, days: DAY_MS };
const PRESET_WORDS = new Map([
  [DAY_MS, "until.preset.day"],
  [WEEK_MS, "until.preset.week"],
  [2 * WEEK_MS, "until.preset.twoWeeks"],
  [30 * DAY_MS, "until.preset.thirtyDays"],
] as const);

const unitOf = (intervalMs: number) =>
  intervalMs >= DAY_MS && intervalMs % DAY_MS === 0
    ? "days"
    : intervalMs >= HOUR_MS && intervalMs % HOUR_MS === 0
      ? "hours"
      : "minutes";

/** The next rung: quarters below an hour, hours below a day, then days. */
export function steppedInterval(intervalMs: number, isLonger: boolean): number {
  // Going down, a full hour or day belongs to the rungs below it.
  const from = isLonger ? intervalMs : intervalMs - 1;
  const step = from >= DAY_MS ? DAY_MS : from >= HOUR_MS ? HOUR_MS : QUARTER_MS;
  const next = isLonger ? (Math.floor(from / step) + 1) * step : Math.floor(from / step) * step;
  return Math.min(LONGEST_INTERVAL_MS, Math.max(AUTOMATION_LIMITS.minIntervalMs, next));
}

const projectKey = (environmentId: string, projectId: string) =>
  JSON.stringify([environmentId, projectId]);

/** The weekdays are chosen on their own here; the shared form moves a weekly one with its start. */
const movedTo = (before: ScheduleDraft, after: ScheduleDraft): ScheduleDraft => ({
  ...after,
  weekdays: before.weekdays,
});

export function createEditors(core: PhoneCore, data: AutomationsData) {
  const forms = new Map<
    string,
    {
      readonly cell: ReturnType<typeof createCell<OpenForm | null>>;
      readers: number;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();

  function hold(formId: string) {
    const known = forms.get(formId);
    if (known !== undefined) return known;
    const made = { cell: createCell<OpenForm | null>(null), readers: 0, timer: null };
    forms.set(formId, made);
    return made;
  }

  /** Fills the form as soon as what it starts from is known. */
  function open(params: EditorParams) {
    const { cell } = hold(params.formId);
    if (cell.read() !== null) return;
    const { environmentId, projectId, mode, automationId } = params;
    const found =
      automationId === null
        ? null
        : data.find(data.read(), { environmentId, projectId, automationId });
    const opening = scheduleEditorOpening({
      mode,
      projectId: ProjectId.make(projectId),
      row: found?.row ?? null,
      providers: data.providersOf(environmentId),
      nowMs: Date.now(),
    });
    if (opening === null) return;
    // People think in days first: "every day at 09:00", not "every 24 hours".
    const draft = mode === "new" ? withRepeat(opening.draft, "days") : opening.draft;
    cell.write({
      environmentId,
      draft,
      initialKey: mode === "new" ? scheduleDraftKey(draft) : opening.initialKey,
      openedKey: scheduleDraftKey(draft),
      openedKind: draft.kind,
      openedRevision: found?.row.automation?.revision ?? null,
      newId: AgentControlAutomationId.make(core.platform.randomUUID()),
      isNew: opening.isNew,
      isChoosingChat: false,
      attempted: false,
      titleTouched: false,
      saving: false,
      refused: null,
    });
  }

  function validate(form: OpenForm, data_: AutomationsSnapshot) {
    const { environmentId, draft } = form;
    const providers = data.providersOf(environmentId);
    const entry = data_.entries.get(
      automationCheckoutKey(EnvironmentId.make(environmentId), draft.projectId),
    );
    const name = data_.checkouts.find(
      (each) => each.environmentId === environmentId && each.projectId === draft.projectId,
    )?.projectName;
    return {
      snapshot: entry?.status === "ready" ? entry.snapshot : null,
      ...validateScheduleDraft(draft, {
        nowMs: Date.now(),
        snapshot: entry?.status === "ready" ? entry.snapshot : null,
        ...(providers.length > 0 ? { providers } : {}),
        ...(name === undefined ? {} : { projectName: name }),
      }),
    };
  }

  /** The token modes a run of its own can have, and which it has; null where none is offered. */
  function tokenModeOf({ draft, environmentId, isChoosingChat }: OpenForm) {
    const settings = data.settingsOf(environmentId);
    const modes = offeredTokenModes(settings);
    return settings === undefined || modes.length === 0 || isChoosingChat || draft.target !== null
      ? null
      : { modes, selected: scheduleTokenMode(draft, settings.defaultAgentTokenMode) };
  }

  /** Goes through every day up to the end: not again for each letter typed. */
  const runCount = derived(({ schedule, minute }: { schedule: string; minute: number }) =>
    countRuns(JSON.parse(schedule) as ScheduleInput, minute * MINUTE_MS),
  );

  const problemsOf = (
    { draft, environmentId, attempted, titleTouched }: OpenForm,
    errors: Parameters<typeof draftProblems>[1],
    { words }: Pick<AutomationsSnapshot, "words">,
  ): DraftProblem[] =>
    draftProblems(
      draft,
      errors,
      {
        nowMs: Date.now(),
        attempted,
        titleTouched,
        modelLabel: scheduleModelLabel(draft.modelSelection, data.providersOf(environmentId)),
      },
      words,
    );

  const limitWords = (
    { draft, environmentId }: OpenForm,
    { words, checkouts }: Pick<AutomationsSnapshot, "words" | "checkouts">,
  ) =>
    words.own("problem.limit", {
      project:
        checkouts.find(
          (each) => each.environmentId === environmentId && each.projectId === draft.projectId,
        )?.projectName ?? words.own("problem.limitProject"),
      max: AUTOMATION_LIMITS.perProject,
    });

  const snapshotOf = (environmentId: string, projectId: ProjectId) => {
    const entry = data
      .read()
      .entries.get(automationCheckoutKey(EnvironmentId.make(environmentId), projectId));
    return entry?.status === "ready" ? entry.snapshot : null;
  };

  function changed(form: OpenForm, edit: AutomationEdit): OpenForm {
    const { draft } = form;
    const providers = data.providersOf(form.environmentId);
    const withDraft = (next: ScheduleDraft): OpenForm => ({ ...form, draft: next });
    switch (edit.kind) {
      case "text":
        return edit.field === "title"
          ? { ...withDraft({ ...draft, title: edit.text }), titleTouched: true }
          : withDraft(
              edit.field === "branch"
                ? { ...draft, baseRef: edit.text.trim() }
                : { ...draft, prompt: edit.text },
            );
      case "project": {
        const picked = data
          .read()
          .checkouts.find((each) => projectKey(each.environmentId, each.projectId) === edit.id);
        if (picked === undefined || !form.isNew) return form;
        const isMoving = picked.environmentId !== form.environmentId;
        const isChats = isChatsAutomationScope(picked.projectId);
        const taken = snapshotOf(picked.environmentId, picked.projectId);
        // Not every machine has webhooks: this one goes back to its days.
        const kept =
          draft.kind === "webhook" && taken?.webhooks !== true ? withRepeat(draft, "days") : draft;
        return {
          ...form,
          environmentId: picked.environmentId,
          isChoosingChat: false,
          draft: {
            ...kept,
            projectId: picked.projectId,
            // The standing approval was given for the other machine.
            runWithoutAsking:
              draft.runWithoutAsking && !isMoving && taken?.runWithoutAsking === true,
            target: null,
            envMode: isChats
              ? "local"
              : isChatsAutomationScope(draft.projectId)
                ? "worktree"
                : draft.envMode,
            // Branches are the project's own; the machine picks its default one.
            baseRef: "",
            // Another machine has its own providers.
            modelSelection: isMoving
              ? (defaultScheduleModel(data.providersOf(picked.environmentId)) ??
                emptyModelSelection())
              : draft.modelSelection,
            // And its own default for them.
            tokenMode: isMoving ? null : draft.tokenMode,
          },
        };
      }
      case "repeat":
        return withDraft(withRepeat(draft, edit.repeat));
      case "weekday": {
        const isOn = draft.weekdays.includes(edit.day);
        // An automation runs on one day at least.
        if (isOn && draft.weekdays.length === 1) return form;
        return withDraft({
          ...draft,
          weekdays: isOn
            ? draft.weekdays.filter((day) => day !== edit.day)
            : [...draft.weekdays, edit.day].toSorted((a, b) => a - b),
        });
      }
      case "start":
        return withDraft(movedTo(draft, withStart(draft, edit.at)));
      case "end":
        return withDraft({ ...draft, endsAt: edit.at });
      case "end-after":
        return withDraft({
          ...draft,
          endsAt:
            edit.id === "max"
              ? untilLimit(Date.now())
              : Math.min(endFor(draft.start, Number(edit.id)), untilLimit(Date.now())),
        });
      case "interval":
        return withDraft({
          ...draft,
          intervalMs: steppedInterval(draft.intervalMs, edit.isLonger),
        });
      case "unit":
        return unitOf(draft.intervalMs) === edit.unit
          ? form
          : withDraft({ ...draft, intervalMs: UNIT_START[edit.unit] });
      case "place":
        if (edit.id === "chat") return { ...form, isChoosingChat: draft.target === null };
        return {
          ...form,
          isChoosingChat: false,
          draft: {
            ...draft,
            target: null,
            envMode: edit.id === "worktree" ? "worktree" : "local",
          },
        };
      case "chat": {
        const chat = chatsOf(form, data.threads()).find((thread) => thread.id === edit.id);
        return chat === undefined
          ? form
          : {
              ...form,
              isChoosingChat: false,
              draft: { ...draft, target: { kind: "thread", threadId: chat.id } },
            };
      }
      case "model": {
        const selection = resolveModelPickerSelection(
          scheduleModelPicker(providers, draft.modelSelection),
          edit.id,
        );
        return selection === null
          ? form
          : withDraft(withScheduleModel(draft, providers, selection));
      }
      case "model-option": {
        const picker = scheduleModelPicker(providers, draft.modelSelection);
        const option = picker.options.find((each) => each.id === edit.option);
        const entry = listModelPickerEntries(picker).find((each) => each.selected);
        if (option === undefined || entry === undefined) return form;
        const value: ProviderOptionSelectionValue =
          option.kind === "boolean" ? edit.choice === "on" : edit.choice;
        return withDraft(
          withScheduleModel(
            draft,
            providers,
            applyModelOption(draft.modelSelection, entry.capabilities, option.id, value),
          ),
        );
      }
      case "permission": {
        const mode = schedulePolicyModel(draft, providers).access.segments.find(
          (segment) => segment.value === edit.id && !segment.disabled,
        );
        return mode === undefined ? form : withDraft({ ...draft, runtimeMode: mode.value });
      }
      case "token-mode": {
        const shown = tokenModeOf(form);
        const mode = shown?.modes.find((each) => each === edit.id);
        // The machine's default, picked again, stays its default.
        return mode === undefined || mode === shown?.selected
          ? form
          : withDraft({ ...draft, tokenMode: mode });
      }
      case "unattended":
        // It can always be taken back; given only where the machine knows it.
        return edit.isOn &&
          snapshotOf(form.environmentId, draft.projectId)?.runWithoutAsking !== true
          ? form
          : withDraft({ ...draft, runWithoutAsking: edit.isOn });
      case "fix": {
        const snapshot = data.read();
        const { field, fix } =
          problemsOf(form, validate(form, snapshot).errors, snapshot).find(
            (each) => each.field === edit.field,
          ) ?? {};
        return fix && (field === "start" || field === "interval" || field === "end")
          ? withDraft(movedTo(draft, applyDraftFix(draft, field, fix.value)))
          : form;
      }
    }
  }

  const write = derived(
    ({
      form,
      threads,
      mode,
      home,
      projectId,
      automationId,
      ...snapshot
    }: AutomationsSnapshot & {
      readonly form: OpenForm | null;
      readonly threads: ReturnType<AutomationsData["threads"]>;
      readonly mode: ScheduleEditorMode;
      readonly home: string;
      readonly projectId: string;
      readonly automationId: string | null;
    }): EditorValue => {
      const { own, t, time } = snapshot.words;
      const title = mode === "new" || form?.isNew ? own("title.new") : own("title.edit");
      const saveLabel = own("editor.save");
      if (form === null) {
        return {
          state: {
            title,
            saveLabel,
            ...data.absence(snapshot, { environmentId: home, projectId, automationId }),
            form: null,
          },
          lists: { projects: [], chats: [], models: [] },
        };
      }
      const nowMs = Date.now();
      const { draft, environmentId } = form;
      const providers = data.providersOf(environmentId);
      const { errors, snapshot: machine } = validate(form, snapshot);
      const repeat = scheduleRepeatOf(draft);
      const picker = scheduleModelPicker(providers, draft.modelSelection);
      const policy = schedulePolicyModel(draft, providers);
      const tokens = tokenModeOf(form);
      const selectedPermission = policy.access.segments.find((segment) => segment.selected);
      const permissionWords = (mode: RuntimeMode) => {
        const { label, description } = snapshot.words.permission(mode);
        return { label, detail: description };
      };
      const { editable, reason } = data.access(snapshot, environmentId);
      const isChats = isChatsAutomationScope(draft.projectId);
      const target = draft.target;
      const isChat = form.isChoosingChat || target !== null;
      const hasModel = !form.isChoosingChat && scheduleShowsModelPicker(draft, errors.model);
      const placeId = isChat
        ? "chat"
        : scheduleRunsIn({ projectId: draft.projectId, envMode: draft.envMode });
      const places = (
        isChats ? (["newChat", "chat"] as const) : (["worktree", "local", "chat"] as const)
      ).map((id) => ({
        id,
        label: placeWords(id, snapshot.words),
        detail: null,
        isSelected: id === placeId,
      }));
      const chats = chatsOf(form, threads);
      const timeZone = draft.kind === "calendar" ? draft.timeZone : localTimeZone();
      const cadence = draftCadence(draft, nowMs, snapshot.words);
      const isTimeValid = !errors.start && !errors.interval && !errors.end;
      const { schedule } = definitionFromDraft(draft);
      const until = detectUntilMode(draft.start, draft.endsAt, nowMs);
      const isDirty = form.isChoosingChat || scheduleDraftKey(draft) !== form.openedKey;
      const checkout = snapshot.checkouts.find(
        (each) => each.environmentId === environmentId && each.projectId === draft.projectId,
      );
      const hasSeveralMachines = snapshot.nodes.length > 1;
      const shown: Form = {
        words: {
          name: own("editor.name"),
          namePlaceholder: own("editor.namePlaceholder"),
          prompt: t("editor.prompt"),
          promptPlaceholder: t("editor.promptPlaceholder"),
          project: own("editor.project"),
          searchProjects: own("editor.searchProjects"),
          noProjects: own("editor.noProjects"),
          when: own("editor.when"),
          start: draft.kind === "once" ? own("editor.runAt") : own("editor.start"),
          end: own("editor.end"),
          every: own("editor.every"),
          shorter: own("editor.shorter"),
          longer: own("editor.longer"),
          eachRun: own("detail.eachRun"),
          runsIn: own("detail.runsIn"),
          branch: own("editor.branch"),
          branchPlaceholder: own("editor.branchPlaceholder"),
          branchNote: own("editor.branchNote"),
          chat: own("editor.chat"),
          searchChats: own("editor.searchChats"),
          noChats: own("editor.noChats"),
          model: own("editor.model"),
          searchModels: own("editor.searchModels"),
          noModels: own("editor.noModels"),
          permissions: own("detail.permissions"),
          tokens: own("editor.tokens"),
        },
        title: draft.title,
        prompt: draft.prompt,
        projectLabel: [checkout?.projectName, hasSeveralMachines ? checkout?.machineLabel : null]
          .filter(Boolean)
          .join(" · "),
        canChangeProject: form.isNew && mode === "new",
        repeat,
        repeats: REPEATS.filter(
          (id) => id !== "webhook" || repeat === "webhook" || machine?.webhooks === true,
        ).map((id) => ({ id, label: own(`editor.repeat.${id}`) })),
        webhookNote:
          repeat !== "webhook"
            ? null
            : form.isNew || form.openedKind !== "webhook"
              ? t("editor.webhookNoteNew")
              : t("editor.webhookNote"),
        branch: !isChat && !isChats && draft.envMode === "worktree" ? draft.baseRef : null,
        weekdays: WEEK.map((day) => {
          const at = SUNDAY + day * DAY_MS;
          return {
            day,
            label: time.weekday(at),
            name: dateFormat(t.locale, { weekday: "long" }).format(at),
            isOn: draft.weekdays.includes(day),
          };
        }),
        interval: {
          value: intervalWords(draft.intervalMs, snapshot.words),
          unit: unitOf(draft.intervalMs),
          units: UNITS.map((id) => ({ id, label: own(`editor.unit.${id}`) })),
          canShorten: draft.intervalMs > AUTOMATION_LIMITS.minIntervalMs,
          canLengthen: draft.intervalMs < LONGEST_INTERVAL_MS,
        },
        startsAt: draft.start,
        endsAt: draft.endsAt,
        latest: untilLimit(nowMs),
        timeZone,
        zoneNote:
          timeZone === localTimeZone() ? null : own("editor.zone", { zone: zoneName(timeZone) }),
        ends: [
          ...UNTIL_PRESETS.flatMap(({ ms }) => {
            const key = PRESET_WORDS.get(ms);
            return key === undefined
              ? []
              : [
                  {
                    id: String(ms),
                    label: t(key),
                    detail: null,
                    isSelected: until.kind === "dur" && until.ms === ms,
                  },
                ];
          }),
          { id: "max", label: t("until.max"), detail: null, isSelected: until.kind === "max" },
        ],
        summary:
          draft.kind === "webhook" || draft.kind === "once" || !isTimeValid
            ? `${cadence}.`
            : own("editor.summary", {
                cadence,
                count: runCount({
                  schedule: JSON.stringify(schedule),
                  minute: Math.floor(nowMs / MINUTE_MS),
                }),
                first: momentWords(
                  firstRun(schedule),
                  nowMs,
                  snapshot.words,
                  isElsewhere(schedule),
                ),
              }),
        places,
        placeLabel: placeWords(placeId, snapshot.words),
        chatLabel: !isChat
          ? null
          : target === null
            ? t("editor.pickChat")
            : threads
                .find((each) => each.id === target.threadId && each.environmentId === environmentId)
                ?.title.trim() || t("chat.unavailable"),
        modelLabel: !hasModel
          ? own("detail.chatModel")
          : modelMissing(draft.modelSelection)
            ? t("agent.pickModel")
            : picker.pillLabel,
        driver: !hasModel ? null : picker.pillProviderDriver,
        hasModel,
        options: picker.options.map((option) => modelOptionWords(option, snapshot.words)),
        permission:
          selectedPermission === undefined
            ? policy.pillLabel
            : snapshot.words.permission(selectedPermission.value).label,
        permissions: policy.access.segments
          .filter((segment) => !segment.disabled)
          .map((segment) => ({
            id: segment.value,
            ...permissionWords(segment.value),
            isSelected: segment.selected,
          })),
        tokenMode: tokens && {
          value: tokenModeConfig[tokens.selected].label,
          choices: tokens.modes.map((mode) => ({
            id: mode,
            label: tokenModeConfig[mode].label,
            detail: tokenModeConfig[mode].description,
            isSelected: mode === tokens.selected,
          })),
        },
        unattended:
          machine?.runWithoutAsking === true || draft.runWithoutAsking
            ? {
                label: own("editor.unattended"),
                detail: own("editor.unattendedDetail"),
                isOn: draft.runWithoutAsking,
              }
            : null,
        problems: problemsOf(form, errors, snapshot).map(({ field, text, fix }) => ({
          field,
          text,
          fix: fix?.label ?? null,
        })),
        refused:
          form.refused ??
          reason ??
          (form.attempted && errors.limit ? limitWords(form, snapshot) : null),
        note: !form.isNew
          ? own("editor.changeNote")
          : draft.runWithoutAsking
            ? own("editor.approvalNoteUnattended")
            : own("editor.approvalNote"),
        isDirty,
        discard: {
          title: form.isNew ? own("editor.discardTitle") : own("editor.discardTitleChanges"),
          message: own("editor.discardMessage"),
          confirm: own("editor.discard"),
          keep: own("editor.keepEditing"),
        },
        isSaving: form.saving,
        canSave: editable && !form.saving,
      };
      return {
        state: { title, saveLabel, loading: null, missing: null, form: shown },
        lists: {
          projects: snapshot.checkouts
            .filter((each) => data.access(snapshot, each.environmentId).editable)
            // The machine it was opened from first.
            .toSorted((a, b) => Number(b.environmentId === home) - Number(a.environmentId === home))
            .map((each) => ({
              id: projectKey(each.environmentId, each.projectId),
              label: each.projectName,
              detail: hasSeveralMachines ? each.machineLabel : null,
              isSelected: each === checkout,
            })),
          chats: chats.map((thread) => ({
            id: thread.id,
            label: thread.title.trim() || t("chat.untitled"),
            detail: time.rel(thread.updatedAt ?? thread.createdAt, nowMs),
            isSelected: thread.id === target?.threadId,
          })),
          models: picker.groups.flatMap((group) =>
            [...group.entries, ...group.legacyEntries]
              .filter((entry) => !entry.disabled)
              .map((entry) => ({
                id: entry.key,
                label: entry.label,
                detail: group.providerLabel,
                isSelected: entry.selected,
              })),
          ),
        },
      };
    },
  );

  return {
    topic(params: EditorParams): TopicSource<EditorTopic> {
      const held = hold(params.formId);
      return {
        read: () => {
          open(params);
          return write({
            ...data.read(),
            form: held.cell.read(),
            threads: data.threads(),
            mode: params.mode,
            home: params.environmentId,
            projectId: params.projectId,
            automationId: params.automationId,
          });
        },
        subscribe: (listener) => {
          held.readers += 1;
          if (held.timer !== null) clearTimeout(held.timer);
          held.timer = null;
          const stop = subscribeAll(
            [data.subscribe, data.subscribeThreads, held.cell.subscribe],
            listener,
          );
          return () => {
            stop();
            held.readers -= 1;
            if (held.readers > 0) return;
            held.timer = setTimeout(() => forms.delete(params.formId), KEEP_MS);
          };
        },
      };
    },
    edit(formId: string, edit: AutomationEdit) {
      const cell = forms.get(formId)?.cell;
      const form = cell?.read();
      if (!cell || !form || form.saving) return;
      cell.write({ ...changed(form, edit), refused: null });
    },
    /** Whether the machine has it, waiting for the person's approval. */
    async save(formId: string): Promise<SaveAnswer> {
      const cell = forms.get(formId)?.cell;
      const form = cell?.read();
      if (!cell || !form || form.saving) return { saved: false, problem: null };
      const snapshot = data.read();
      const { own, t } = snapshot.words;
      const { reason } = data.access(snapshot, form.environmentId);
      const { ok, errors, snapshot: saved } = validate(form, snapshot);
      const { draft } = form;
      const refuse = (refused: string): SaveAnswer => {
        cell.write({ ...form, attempted: true, saving: false, refused });
        return { saved: false, problem: { field: null, text: refused } };
      };
      if (reason !== null) return refuse(reason);
      if (form.isChoosingChat) return refuse(own("editor.needsChat"));
      if (!ok) {
        const attempted = { ...form, attempted: true, refused: null };
        cell.write(attempted);
        const [first] = problemsOf(attempted, errors, snapshot);
        return {
          saved: false,
          problem:
            first === undefined
              ? { field: null, text: limitWords(form, snapshot) }
              : { field: first.field, text: first.text },
        };
      }
      if (!form.isNew && scheduleDraftKey(draft) === form.initialKey)
        return refuse(own("editor.unchanged"));
      const revision =
        saved?.automations.find((each) => each.automationId === draft.id)?.revision ?? null;
      if (!form.isNew && saved !== null && revision !== form.openedRevision)
        return refuse(own("editor.changedElsewhere"));
      cell.write({ ...form, saving: true, refused: null });
      const result = await data.send(form.environmentId, {
        kind: "save",
        projectId: draft.projectId,
        automationId: draft.id ?? form.newId,
        expectedRevision: revision,
        definition: definitionFromDraft(draft),
      });
      if (!result.ok) return refuse(result.error || t("editor.saveRefused"));
      cell.write({ ...form, saving: false, attempted: true, refused: null });
      return { saved: true, problem: null };
    },
  };
}

/** The open chats a run could continue: the project's, or those without one. */
function chatsOf(form: OpenForm, threads: ReturnType<AutomationsData["threads"]>) {
  const { environmentId, draft } = form;
  const projects = selectProjectsAcrossEnvironments(useStore.getState());
  const isChats = isChatsAutomationScope(draft.projectId);
  const chatProjects = new Set(
    projects
      .filter((project) => project.environmentId === environmentId && isChatProject(project))
      .map((project) => project.id),
  );
  return sortThreads(
    threads.filter(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.archivedAt === null &&
        !thread.isHidden &&
        (isChats ? chatProjects.has(thread.projectId) : thread.projectId === draft.projectId),
    ),
    "updated_at",
  );
}
