import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";
import {
  getEnvironmentServerConfigsSnapshot,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { scopedThreadKey, scopeProjectRef, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  isArchivedThreadStub,
  selectEnvironmentState,
  selectProjectByRef,
  selectSidebarThreadSummaryByRef,
  useStore,
} from "@ryco/client-runtime/state/threads";
import {
  carriedForkModel,
  CARRIED_FORK_COPY,
} from "@ryco/client-runtime/state/threads/carriedFork";
import {
  CONTINUE_ELSEWHERE_COPY,
  type ContinueElsewhereTarget,
  listContinueElsewhereTargets,
} from "@ryco/client-runtime/state/threads/continueElsewhere";
import {
  carriedForkProvidersOf,
  continueElsewhereBlockedReason,
  continueElsewhereBusy,
  continueElsewhereCancellable,
  continueElsewhereLoadedAttachmentBytes,
  continueElsewhereOffersProjectCopy,
  continueElsewhereProgressFraction,
} from "@ryco/client-runtime/state/threads/continueElsewhereView";
import { formatCopyMegabytes } from "@ryco/client-runtime/projectCopy";
import type { ScopedThreadRef } from "@ryco/contracts";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { isChatProject } from "@ryco/shared/projectKind";

import { implementFeature, type Feature } from "../../bridge/implement.ts";
import { createCell, subscribeAll } from "../../bridge/source.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import type { PhoneCore } from "../../runtime.ts";
import { continueElsewhereContract } from "./contract.ts";
import { buildContinueElsewhereCandidates } from "./model/candidatesModel.ts";
import type { ThreadMove } from "./moves.ts";

const translator = () => i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);

/** The answer to "can the checkout go there?", for the pick and checkout it was asked for. */
interface Preflight {
  readonly key: string;
  readonly message: () => string | null;
}

const refOf = (params: { readonly environmentId: string; readonly threadId: string }) =>
  scopeThreadRef(EnvironmentId.make(params.environmentId), ThreadId.make(params.threadId));

/** The machine's part of the page, in this phone's language. */
function targetDetail(
  target: ContinueElsewhereTarget,
  model: string,
  driver: string | null,
): string {
  const t = translator();
  const machine = target.label;
  if (target.enabled) {
    return target.instance === null
      ? ""
      : t("move.with", { model, provider: target.instance.label });
  }
  const { target: reasons } = CONTINUE_ELSEWHERE_COPY;
  switch (target.disabledReason) {
    case reasons.offline:
      return t("move.offline");
    case reasons.notAllowed:
      return t("move.notAllowed");
    case reasons.outdated(machine):
      return t("move.outdated", { machine });
    case reasons.noProject(machine):
      return t("move.noProject", { machine });
    case reasons.ambiguousProject(machine):
      return t("move.ambiguousProject", { machine });
    case CARRIED_FORK_COPY.targetNoProvider(driver ?? "matching"):
      return driver === null ? t("move.noMatchingProvider") : t("move.noProvider", { driver });
    default:
      return target.disabledReason ?? "";
  }
}

function phaseLabel({ phase, progress, sourceLabel, targetLabel }: ThreadMove): string {
  const t = translator();
  const machine = targetLabel ?? "";
  switch (phase) {
    case "reading":
      return t("move.reading");
    case "packing":
      return t("move.packing", { machine: sourceLabel });
    case "uploading":
      return t("move.uploading", {
        sent: formatCopyMegabytes(progress?.uploadedBytes ?? 0),
        total: formatCopyMegabytes(progress?.totalBytes ?? 0),
      });
    case "creating":
      return t("move.creating", { machine });
    case "arriving":
      return t("move.arriving", { machine });
    default:
      return t("move.marking", { machine });
  }
}

export function continueElsewhereFeature(core: PhoneCore): Feature {
  const { moves } = core;
  const { apis, environments } = core.composer.services;
  /** The machine picked for each chat; none picked is the first that can take it. */
  const picks = new Map<string, string>();
  const picked = createCell({});
  const pick = (key: string, targetId: string) => {
    picks.set(key, targetId);
    picked.write({});
  };

  /** What the page shows and Start checks: one reading. */
  function read(ref: ScopedThreadRef) {
    const { environmentId, threadId } = ref;
    const state = useStore.getState();
    const shell = selectEnvironmentState(state, environmentId).threadShellById[threadId];
    const live = shell && !isArchivedThreadStub(shell) ? shell : null;
    const project =
      shell && selectProjectByRef(state, scopeProjectRef(environmentId, shell.projectId));
    const configs = getEnvironmentServerConfigsSnapshot();
    const sourceConfig = configs.get(environmentId) ?? null;
    const machines = environments.read();
    const driver =
      live === null
        ? null
        : (carriedForkModel(live.modelSelection, carriedForkProvidersOf(sourceConfig))?.driver ??
          null);
    const targets =
      live === null || !project || isChatProject(project)
        ? []
        : listContinueElsewhereTargets({
            sourceEnvironmentId: environmentId,
            source: {
              projectId: project.id,
              cwd: project.cwd,
              repositoryIdentity: project.repositoryIdentity ?? null,
            },
            driver,
            candidates: buildContinueElsewhereCandidates({
              machines,
              configs,
              projectsOf: (machine) =>
                Object.values(selectEnvironmentState(state, machine).projectById).flatMap((entry) =>
                  entry ? [entry] : [],
                ),
              hubAccessOf: (machine) => {
                const capability = readNodeMethodCapability(
                  apis.readConnection(machine),
                  machine,
                  WS_METHODS.threadsForkCarried,
                );
                return capability.hub ? { allowed: capability.allowed } : null;
              },
            }),
          });
    const run = moves.read(ref);
    // "Try again" goes to the machine the failed attempt went to, whatever is picked now.
    const isRetry = run.retry !== null && run.retryTarget !== null;
    const chosen = picks.get(scopedThreadKey(ref));
    const target = isRetry
      ? run.retryTarget
      : (targets.find((entry) => entry.environmentId === chosen && entry.enabled) ??
        targets.find((entry) => entry.enabled) ??
        null);
    const projectId = project && !isChatProject(project) ? project.id : null;
    const checkoutPath = live?.worktreePath ?? null;
    return {
      shell,
      live,
      project,
      machineLabel:
        machines.find((machine) => machine.environmentId === environmentId)?.label ?? "Ryco",
      blocked: continueElsewhereBlockedReason(
        {
          project,
          sourceConfig,
          summary: selectSidebarThreadSummaryByRef(state, ref),
        },
        translator(),
      ),
      driver,
      targets,
      run,
      isBusy: continueElsewhereBusy(run.phase),
      isRetry,
      target,
      projectId,
      checkoutPath,
      attachmentBytes: continueElsewhereLoadedAttachmentBytes(state, ref),
    };
  }
  type Reading = ReturnType<typeof read>;

  function preflightKey({ target, projectId, checkoutPath, attachmentBytes }: Reading) {
    return target?.enabled && projectId !== null
      ? JSON.stringify([target.environmentId, projectId, checkoutPath, attachmentBytes])
      : null;
  }

  const factsOf = (source: string) => {
    const t = translator();
    return [
      { id: "moves" as const, title: t("move.moves"), text: t("move.movesDetail") },
      {
        id: "stays" as const,
        title: t("move.stays", { machine: source }),
        text: t("move.staysDetail"),
      },
      { id: "ends" as const, title: t("move.ends"), text: t("move.endsDetail") },
    ];
  };

  function pageState(reading: Reading, preflight: Preflight | null) {
    const t = translator();
    const { live, run, isBusy, isRetry, target, blocked } = reading;
    const known = preflight !== null && preflight.key === preflightKey(reading);
    const warning = known && !isBusy ? preflight.message() : null;
    return {
      state: {
        title: t("move.title"),
        missing:
          reading.shell === undefined
            ? { title: t("move.missing"), detail: t("move.missingDetail") }
            : null,
        projectId: reading.projectId,
        intro: t("move.intro"),
        // A chat that just moved is archived; its last step still shows.
        blocked: isBusy ? null : blocked,
        failure:
          run.phase === "failed" && run.notice !== null
            ? { title: t("move.failed"), ...run.notice }
            : null,
        targetsTitle: t("move.targets"),
        noTargets: reading.targets.length === 0 && blocked === null ? t("move.noTargets") : null,
        warning,
        facts: factsOf(reading.machineLabel),
        progress: isBusy
          ? {
              label: phaseLabel(run),
              fraction: continueElsewhereProgressFraction(run.phase, run.progress),
              hint: t("move.keepOpen"),
            }
          : null,
        start: isRetry
          ? t("move.retry")
          : target === null
            ? t("move.start")
            : t("move.startOn", { machine: target.label }),
        canStart: !isBusy && blocked === null && target !== null && warning === null,
        stop: continueElsewhereCancellable(run.phase) && !run.begun ? t("move.stop") : null,
      },
      lists: {
        targets: reading.targets.map((entry) => ({
          id: entry.environmentId,
          label: entry.label,
          detail: targetDetail(entry, live?.modelSelection.model ?? "", reading.driver),
          enabled: entry.enabled && !isBusy && !isRetry,
          selected: entry.environmentId === target?.environmentId,
          copyProject:
            continueElsewhereOffersProjectCopy(entry) && reading.projectId !== null && !isBusy
              ? t("move.copyProject")
              : null,
        })),
      },
    };
  }

  return implementFeature(continueElsewhereContract, {
    topics: {
      page: (params) => {
        const ref = refOf(params);
        const answer = createCell<Preflight | null>(null);
        /** The key last asked for. */
        let asked: string | null = null;
        /** Can the checkout go there (changed Git LFS files can't), and does it fit the Hub's cap? */
        const ask = () => {
          const reading = read(ref);
          const key = preflightKey(reading);
          if (key === asked || reading.isBusy) return;
          asked = key;
          if (key === null || !reading.target || reading.projectId === null) return;
          void moves
            .preflightReader({
              sourceEnvironmentId: ref.environmentId,
              targetEnvironmentId: reading.target.environmentId,
              projectId: reading.projectId,
              checkoutPath: reading.checkoutPath,
              attachmentBytes: reading.attachmentBytes,
            })
            .then((message) => {
              if (asked === key) answer.write({ key, message });
            });
        };
        return {
          read: () => pageState(read(ref), answer.read()),
          subscribe: (onChange) => {
            const leave = moves.view(ref);
            const stop = subscribeAll(
              [
                (changed) => useStore.subscribe(changed),
                environments.subscribe,
                subscribeEnvironmentServerConfigs,
                moves.subscribe,
                picked.subscribe,
                i18n.subscribe,
              ],
              () => {
                ask();
                onChange();
              },
            );
            const stopAnswer = answer.subscribe(onChange);
            ask();
            return () => {
              asked = null;
              stopAnswer();
              stop();
              leave();
            };
          },
        };
      },
      arrival: () => ({
        read: () => ({ state: moves.arrival.read(), lists: {} }),
        subscribe: moves.arrival.subscribe,
      }),
    },
    commands: {
      pick: async ({ targetId, ...params }) => {
        const ref = refOf(params);
        // A new pick starts afresh: the failed attempt's notice and retry go.
        if (moves.read(ref).phase === "failed") moves.reset(ref);
        pick(scopedThreadKey(ref), targetId);
        return {};
      },
      start: async (params) => {
        const ref = refOf(params);
        const { blocked, target, projectId, checkoutPath, isBusy } = read(ref);
        if (isBusy || blocked !== null || target === null || projectId === null) return {};
        moves.start({ threadRef: ref, projectId, checkoutPath, picked: target });
        return {};
      },
      stop: async (params) => {
        moves.cancel(refOf(params));
        return {};
      },
    },
  });
}
