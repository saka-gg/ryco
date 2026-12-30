import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";
import {
  copyAlreadyOn,
  copyDestinationCards,
  copyFolderNote,
  copyFolderTag,
  copyNoTargetMessage,
  copyOptionsSummary,
  copyOverallPercent,
  copyProgressFooter,
  copyProgressSteps,
  copySegmentsText,
  type CopyProgressContext,
  type CopyTextSegment,
} from "@ryco/client-runtime/projectCopy/dialog";
import type { ProjectCopyEntry } from "@ryco/client-runtime/projectCopy/manager";
import { projectCopyView } from "@ryco/client-runtime/projectCopy/progressView";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { displayProjectPath } from "@ryco/shared/projectPaths";

import { implementFeature, type Feature, type TopicValue } from "../../bridge/implement.ts";
import { createCell, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { projectCopyContract } from "./contract.ts";
import {
  createCopyForm,
  type CopyForm,
  type CopyFormReading,
  type StartedCopy,
} from "./copyForm.ts";
import { copyModeRows } from "./model/copyScreenModel.ts";

type PageTopic = (typeof projectCopyContract)["topics"]["page"];
type PageParams = PageTopic["params"]["Type"];
type PageValue = TopicValue<PageTopic>;

type NoticeKind = NonNullable<
  (typeof projectCopyContract)["topics"]["notice"]["state"]["Type"]["notice"]
>["kind"];

/** What was filled in stays for the pages opened last. */
const MAX_PAGES = 4;

const translator = () => i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);
const segmentsOf = (segments: ReadonlyArray<CopyTextSegment>) =>
  segments.map(({ text, mono }) => ({ text, mono: mono === true }));

interface Page {
  readonly form: CopyForm;
  /** The copy its form started. */
  readonly started: ReturnType<typeof createCell<StartedCopy | null>>;
}

const pageKey = (params: PageParams) =>
  JSON.stringify([
    params.environmentId,
    params.projectId,
    params.targetEnvironmentId,
    params.copyId,
    params.resumeCopyId,
  ]);

/** What a copy's steps are worded with when it was not started from this page. */
function contextOf(entry: ProjectCopyEntry, targetLabel: string): CopyProgressContext {
  return {
    sourceLabel: entry.sourceLabel,
    targetLabel,
    mode: entry.action === "link" ? "link" : "clone",
    remoteUrl: null,
    branch: null,
    destinationPath: entry.progress.importSnapshot?.destinationPath ?? "",
    targetHome: null,
    changeCount: 0,
    setupCommand: null,
    uploads: false,
    bringsCommits: false,
    bringsChanges: false,
    copiesSettings: false,
    followUp: false,
  };
}

const NO_LISTS: PageValue["lists"] = {
  sources: [],
  targets: [],
  modes: [],
  bring: [],
  after: [],
  steps: [],
};

function progressPage(entry: ProjectCopyEntry, started: StartedCopy | null): PageValue {
  const t = translator();
  const project = started?.title ?? entry.title ?? t("copy.aProject");
  const machine = started?.targetLabel ?? entry.targetLabel ?? t("copy.theMachine");
  const { progress, throughput, action, sourceLabel } = entry;
  const view = projectCopyView(
    progress,
    { title: project, sourceLabel, targetLabel: machine, action },
    throughput,
    t,
  );
  const steps = copyProgressSteps(
    progress,
    started?.context ?? contextOf(entry, machine),
    throughput,
    t,
  );
  const isRunning = entry.running && view.kind === "progress";
  // Following an accepted import again needs only its saved IDs, never another clone request.
  const canRetry =
    entry.hasPlan || (entry.record.stage === "importing" && progress.error?.retry === "resume");
  const copied = view.kind === "done" ? entry.project : null;
  return {
    state: {
      title: t(`copy.title.${action}`, { project }),
      missing: null,
      form: null,
      progress: {
        heading: view.title,
        detail: view.description,
        percent: copyOverallPercent(steps, progress),
        hasFailed: view.kind === "failed",
        footer: isRunning ? copyProgressFooter(progress, machine, throughput, t) : null,
        background: isRunning ? t("copy.background") : null,
        cancel: isRunning ? t("copy.cancel") : null,
        retry: view.kind === "failed" && canRetry ? view.retryLabel : null,
        startTask: copied && t("copy.startTask", { machine }),
        openProject: copied && t("copy.openProject"),
        done: isRunning ? null : t("copy.done"),
        project: copied && {
          environmentId: copied.environmentId,
          projectId: copied.projectId,
        },
      },
    },
    lists: {
      ...NO_LISTS,
      steps: steps.map((step) => ({
        id: step.id,
        label: segmentsOf(step.label),
        status: step.status,
        statusLabel: t(`copy.step.${step.status}`),
        percent: step.status === "running" ? step.percent : null,
        log: step.log,
      })),
    },
  };
}

function formPage(form: CopyFormReading, wasCancelled: boolean): PageValue {
  const t = translator();
  const { title: project, targetLabel: machine, pin, options, mode, inspected, folder } = form;
  if (form.members.length === 0) {
    return {
      state: {
        title: t("copy.title.copy", { project: t("copy.aProject") }),
        missing: { title: t("copy.missing"), detail: t("copy.missingDetail") },
        form: null,
        progress: null,
      },
      lists: NO_LISTS,
    };
  }
  const { suggestion, hints } = folder;
  const hasTarget = pin !== null || form.cards.some((card) => card.selectable);
  const already = copyAlreadyOn(form.cards).map((card) => card.node.label);
  const changes = inspected
    ? inspected.workingTree.trackedChangeCount + inspected.workingTree.untrackedCount
    : 0;
  const manual = form.parentFolder.path;
  const tag = copyFolderTag(suggestion, t);
  const note = copyFolderNote(
    {
      suggestion,
      manual: manual !== null || form.exactPath !== null,
      remembered: form.parentFolder.remembered,
      sourceLabel: form.sourceLabel,
      targetLabel: machine,
      targetHome: hints?.homeDirectory ?? null,
      projectTitle: project,
    },
    t,
  );
  const summary =
    options &&
    copySegmentsText(
      copyOptionsSummary(
        {
          mode,
          changes: options.choices.bringChanges ? changes : 0,
          commits: options.choices.bringCommits ? options.bringCommits.unpushedCommitCount : 0,
          ignoredFiles: 0,
          copySettings: options.choices.copySettings,
          setupCommand: form.runSetup ? form.setupCommand : null,
          followUp: form.followUpOn,
        },
        t,
      ),
    );
  const problem = form.error ?? (hasTarget ? form.blockedReason : null);
  const start = form.starting
    ? t("copy.starting")
    : t(mode === "link" ? "copy.linkOn" : "copy.copyTo", { machine });
  const row = (id: string, label: string, detail: string, enabled: boolean, selected: boolean) => ({
    id,
    label,
    detail,
    enabled: enabled && !form.starting,
    selected,
  });
  return {
    state: {
      title: t("copy.title.copy", { project }),
      missing: null,
      progress: null,
      form: {
        notice: wasCancelled
          ? { text: t("copy.wasCancelled"), discard: null }
          : pin && {
              text: t("copy.resumeNotice", { machine: form.resumeLabel }),
              discard: form.starting ? null : t("copy.discardStopped"),
            },
        from: t("copy.fromMachine", { machine: form.sourceLabel }),
        fromPath: form.sourceRow?.displayPath ?? "",
        sourcesTitle: t("copy.from"),
        targetsTitle: t("copy.to"),
        noTargets: hasTarget ? null : copyNoTargetMessage(project, form.cards, t),
        alreadyOn:
          already.length > 0 ? t("copy.alreadyOn", { machines: already.join(", ") }) : null,
        folder: hasTarget
          ? {
              title: t("copy.folder"),
              path: suggestion && displayProjectPath(suggestion.path, hints?.homeDirectory),
              tag: tag?.text ?? null,
              tagStandsOut: tag?.tone === "warning",
              note: segmentsOf(note.segments),
              isProblem: note.tone === "negative",
              change:
                form.exactPath !== null || hints === null || form.starting
                  ? null
                  : t(manual === null ? "copy.chooseFolder" : "copy.changeFolder"),
              parentLabel: t("copy.parentFolder", { machine }),
              parentPlaceholder: hints ? hints.homeDirectory : "",
              parent: manual ?? hints?.homeDirectory ?? "",
              use: t("copy.useFolder"),
              cancel: t("copy.keepFolder"),
              suggested: manual === null ? null : t("copy.useSuggestion"),
            }
          : null,
        modesTitle: t("copy.how"),
        bringTitle: t("copy.bring"),
        afterTitle: t("copy.after"),
        setup:
          hasTarget && options && form.runSetup
            ? {
                label: t("copy.setupLabel"),
                placeholder: t("copy.setupPlaceholder"),
                command: form.setupCommand,
              }
            : null,
        followUp:
          hasTarget && options && form.followUpOn
            ? { label: t("copy.followUpLabel"), prompt: form.followUpPrompt }
            : null,
        status: problem ?? (hasTarget ? summary || null : null),
        statusIsProblem: form.error !== null || (problem !== null && form.canCheckAgain),
        checkAgain: form.canCheckAgain ? t("copy.checkAgain") : null,
        start,
        canStart: form.canStart,
      },
    },
    lists: {
      ...NO_LISTS,
      sources:
        form.sourceRows.length > 1 && pin === null
          ? form.sourceRows.map((entry) =>
              row(
                entry.key,
                entry.label,
                entry.reason ?? entry.displayPath,
                entry.selectable,
                entry.key === form.sourceRow?.key,
              ),
            )
          : [],
      targets:
        pin !== null
          ? [
              row(
                pin.targetEnvironmentId,
                form.resumeLabel,
                t(pin.waitingReason === null ? "copy.resumeTarget" : "copy.resumeAway"),
                pin.waitingReason === null,
                true,
              ),
            ]
          : hasTarget
            ? copyDestinationCards(form.cards).map((card) =>
                row(
                  card.node.environmentId,
                  card.node.label,
                  card.reason ?? card.sub,
                  card.selectable,
                  card.node.environmentId === form.targetId,
                ),
              )
            : [],
      modes:
        hasTarget && options
          ? copyModeRows(options, {
              labels: {
                clone: t("copy.mode.clone"),
                "send-files": t("copy.mode.send"),
                link: t("copy.mode.link"),
              },
              clones: t("copy.mode.cloneDetail"),
              cloneUnavailable: t("copy.mode.noRemote"),
              unreachable: t("copy.mode.unreachable", { machine }),
              sends: t("copy.mode.sendDetail"),
              sendUnavailable: t("copy.mode.cannotSend"),
              links: t("copy.mode.linkDetail"),
            }).map((entry) =>
              row(entry.mode, entry.label, entry.detail, entry.available, entry.mode === mode),
            )
          : [],
      bring:
        hasTarget && options && mode !== "link"
          ? [
              {
                id: "commits",
                kind: "commits" as const,
                label: t("copy.commits"),
                detail:
                  options.bringCommits.reason ??
                  t("copy.commitsDetail", { count: options.bringCommits.unpushedCommitCount }),
                on: options.choices.bringCommits,
                enabled: options.bringCommits.available && !options.bringCommits.forced,
              },
              {
                id: "changes",
                kind: "changes" as const,
                label: t("copy.changes"),
                detail:
                  options.bringChanges.reason ??
                  (inspected ? t("copy.changesDetail", { count: changes }) : null),
                on: options.choices.bringChanges,
                enabled: options.bringChanges.available && mode !== "send-files",
              },
              {
                id: "settings",
                kind: "settings" as const,
                label: t("copy.settings"),
                detail: t("copy.settingsDetail"),
                on: options.choices.copySettings,
                enabled: options.copySettings.available,
              },
            ]
          : [],
      after:
        hasTarget && options
          ? [
              {
                id: "setup",
                kind: "setup" as const,
                label: t("copy.setup"),
                detail: options.setup.osNote,
                on: form.runSetup,
                enabled: true,
              },
              {
                id: "followUp",
                kind: "followUp" as const,
                label: t("copy.followUp"),
                detail: form.followUp.unavailableReason ?? t("copy.followUpDetail", { machine }),
                on: form.followUpOn,
                enabled: form.followUp.modelSelection !== null,
              },
            ]
          : [],
    },
  };
}

export function projectCopyFeature(core: PhoneCore): Feature {
  const { copies, copyNodes } = core;
  const { manager } = copies;
  const { apis } = core.composer.services;
  const pages = new Map<string, Page>();

  function pageOf(params: PageParams): Page {
    const key = pageKey(params);
    const known = pages.get(key);
    if (known) return known;
    const target = params.targetEnvironmentId;
    const page: Page = {
      started: createCell<StartedCopy | null>(null),
      form: createCopyForm(
        { apis, copyNodes, copies, now: core.platform.now },
        {
          project: {
            environmentId: EnvironmentId.make(params.environmentId),
            projectId: ProjectId.make(params.projectId),
          },
          targetEnvironmentId: target === null ? null : EnvironmentId.make(target),
          resumeCopyId: params.resumeCopyId,
        },
      ),
    };
    pages.set(key, page);
    for (const old of [...pages.keys()].slice(0, -MAX_PAGES)) pages.delete(old);
    return page;
  }
  const copyIdOf = (params: PageParams) => pageOf(params).started.read()?.copyId ?? params.copyId;
  const entryOf = (params: PageParams) => {
    const copyId = copyIdOf(params);
    return copyId === null ? null : manager.readProjectCopyEntry(copyId);
  };
  /** A tracked import has no form to return to. The project it would create may not exist. */
  const returnsToForm = (entry: ProjectCopyEntry | null) =>
    entry !== null && entry.hasPlan && !entry.running && entry.progress.phase === "cancelled";

  const onForm = (params: PageParams, run: (form: CopyForm) => void) => {
    run(pageOf(params).form);
    return {};
  };

  return implementFeature(projectCopyContract, {
    topics: {
      page: (params) => ({
        read: () => {
          const { form, started } = pageOf(params);
          const entry = entryOf(params);
          return entry !== null && !returnsToForm(entry)
            ? progressPage(entry, started.read())
            : formPage(form.read(), returnsToForm(entry));
        },
        subscribe: (onChange) => {
          const { form, started } = pageOf(params);
          // Undefined before the first reading, null while showing the form.
          let shown: string | null | undefined;
          let leaveCopy = () => {};
          let leaveForm = () => {};
          /** Either the copy is followed, or the machines are held for the form. */
          const follow = () => {
            const entry = entryOf(params);
            const next = entry === null || returnsToForm(entry) ? null : entry.copyId;
            if (next === shown) return;
            leaveCopy();
            leaveForm();
            leaveCopy = next === null ? () => {} : copies.view(next);
            leaveForm = next === null ? form.subscribe(onChange) : () => {};
            shown = next;
          };
          const stop = subscribeAll(
            [(changed) => manager.store.subscribe(changed), started.subscribe, i18n.subscribe],
            () => {
              follow();
              onChange();
            },
          );
          follow();
          return () => {
            stop();
            leaveForm();
            leaveCopy();
            // A copy that was started is followed by the notice; the next page is a new one.
            if (started.read() !== null) pages.delete(pageKey(params));
          };
        },
      }),
      notice: () => ({
        read: () => {
          const t = translator();
          const notice = copies.readNotice();
          if (notice === null) return { state: { notice: null }, lists: {} };
          // A notice can outlive a language change. Read its current facts without
          // replaying an action or altering what a tap does.
          const entry = manager.readProjectCopyEntry(notice.copyId);
          const stopped =
            notice.kind === "interrupted" ? manager.readProjectCopyRecord(notice.copyId) : null;
          const view =
            entry && !stopped
              ? projectCopyView(entry.progress, entry, entry.throughput, t)
              : "kind" in notice.view
                ? notice.view
                : null;
          const text = stopped ? manager.interruptedView(stopped, t) : (view ?? notice.view);
          const kind: NoticeKind =
            notice.kind === "interrupted" || view === null
              ? "stopped"
              : view.kind === "progress"
                ? "running"
                : view.kind;
          return {
            state: {
              notice: {
                copyId: notice.copyId,
                kind,
                title: text.title,
                detail: text.description,
                fraction: view !== null && view.percent !== null ? view.percent / 100 : null,
                primary:
                  notice.primary === null
                    ? null
                    : notice.primary.action === "retry"
                      ? (view?.retryLabel ?? t("copy.retry"))
                      : t(`copy.${notice.primary.action}`),
                discard: notice.discard === null ? null : t("copy.discard"),
                dismiss: t("copy.dismiss"),
              },
            },
            lists: {},
          };
        },
        subscribe: (onChange) => subscribeAll([copies.subscribeNotice, i18n.subscribe], onChange),
      }),
      opening: () => ({
        read: () => {
          const { count, page, project } = copies.opening.read();
          return {
            state: {
              count,
              project,
              page: page && {
                environmentId: page.project.environmentId,
                projectId: page.project.projectId,
                targetEnvironmentId: page.targetEnvironmentId,
                copyId: page.copyId,
                resumeCopyId: page.resumeCopyId,
              },
            },
            lists: {},
          };
        },
        subscribe: copies.opening.subscribe,
      }),
    },
    commands: {
      pickSource: async ({ id, ...params }) =>
        onForm(params, (form) => form.pick({ sourceKey: id })),
      pickTarget: async ({ id, ...params }) =>
        onForm(params, (form) => form.pick({ targetId: EnvironmentId.make(id) })),
      pickMode: async ({ id, ...params }) =>
        onForm(params, (form) => {
          if (id === "clone" || id === "send-files" || id === "link") form.choose({ mode: id });
        }),
      setOption: async ({ option, on, ...params }) =>
        onForm(params, (form) => {
          switch (option) {
            case "commits":
              return form.choose({ bringCommits: on });
            case "changes":
              return form.choose({ bringChanges: on });
            case "settings":
              return form.choose({ copySettings: on });
            case "setup":
              return form.pick({ runSetup: on });
            case "followUp":
              return form.pick({ followUp: on });
          }
        }),
      setParent: async ({ path, ...params }) =>
        onForm(params, (form) => {
          const parent = path?.trim() ?? "";
          form.pick({
            parent: parent === "" ? null : { targetId: form.read().targetId, path: parent },
            usesSuggestion: parent === "",
          });
        }),
      setSetupCommand: async ({ command, ...params }) =>
        onForm(params, (form) => form.pick({ setupCommand: command })),
      setFollowUpPrompt: async ({ prompt, ...params }) =>
        onForm(params, (form) => form.pick({ followUpPrompt: prompt })),
      checkAgain: async (params) => onForm(params, (form) => form.checkAgain()),
      discardStopped: async (params) => onForm(params, (form) => form.discardStopped()),
      start: async (params) => {
        const { form, started } = pageOf(params);
        const copy = await form.start();
        if (!copy) return {};
        // Closed meanwhile: the notice tells how it goes, and the next page is a new one.
        if (!form.isLookedAt()) {
          pages.delete(pageKey(params));
          manager.showProjectCopyProgress(copy.copyId);
        }
        started.write(copy);
        return {};
      },
      cancel: async (params) => {
        const copyId = copyIdOf(params);
        if (copyId !== null) manager.cancelProjectCopy(copyId);
        return {};
      },
      retry: async (params) => {
        const copyId = copyIdOf(params);
        if (copyId !== null) await manager.retryProjectCopy(copyId, { toast: false });
        return {};
      },
      runNotice: async ({ copyId, action }) => {
        copies.runNotice(copyId, action);
        return {};
      },
    },
  });
}
