import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import { THREAD_FORK_COPY, threadForkShellPorts } from "@ryco/client-runtime/state/threads";
import {
  readCarriedForkApi,
  readCarriedForkSource,
  runCarriedFork,
} from "@ryco/client-runtime/state/threads/carriedFork";
import {
  carryOverContinueElsewhere,
  CONTINUE_ELSEWHERE_COPY,
  type ContinueElsewhereCarryOverInput,
  continueElsewhereExportCheck,
  type ContinueElsewherePhase,
  type ContinueElsewhereProgress,
  type ContinueElsewhereRetry,
  type ContinueElsewhereTarget,
  listContinueElsewhereLinkedTasks,
  startContinueElsewhere,
} from "@ryco/client-runtime/state/threads/continueElsewhere";
import {
  carriedForkProvidersOf,
  continueElsewhereBusy,
  continueElsewhereFailureNotice,
  continueElsewherePhaseLabel,
  continueElsewhereProgressFraction,
  continueElsewhereRelayed,
  continueElsewhereSourceLinks,
  continueElsewhereTargetTakes,
  readContinueElsewhereInspection,
} from "@ryco/client-runtime/state/threads/continueElsewhereView";
import type {
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadForkKey,
  ThreadForkResult,
} from "@ryco/contracts";
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { useSyncExternalStore } from "react";
import { Alert } from "react-native";

import { readEnvironmentApi, readRpcClient } from "../../connection/environmentApi";
import { mobileNodeMethodCapability } from "../../connection/nodeMethodCapability";
import { newCommandId } from "../../lib/ids";
import { uuidv4 } from "../../lib/uuid";
import { openThread as openThreadRoute } from "../../navigation/openThread";
import { createMobileConnectionRegistry } from "../../runtime/bootstrap";
import { readEnvironmentServerConfig } from "../../state/environmentServerConfigs";
import { isThreadPinned, setThreadPinned } from "../../state/threadPins";
import { useStore } from "../../state/threadsRuntime";
import { readMobileNodeCatalog } from "../projectCopy/mobileNodeCatalog";
import { readProjectCopyNotice, setProjectCopyNotice } from "../projectCopy/projectCopyNotice";
import { handOffComposerText } from "../threads/composerDraftHandoff";
import { captureThreadForkReadiness } from "../threads/forkActions";
import { beginLocalThreadArrival } from "../threads/threadFilesArrival";

/**
 * The phone's "Continue on another computer" (docs/thread-forks.md#continue-on-another-computer):
 * the shared move (`startContinueElsewhere`) wired to the phone's connections, with one run per
 * thread kept here, outside the move screen. The move opens the thread on the other machine as
 * soon as that machine made it, which closes the screen; the run goes on behind it (marking the
 * original, the files of a two-step move, what travels beside the thread), with its progress in
 * the app's copy notice and its end in an alert. Reopening the screen shows the run, or a failed
 * move's notice and its "Try again".
 *
 * Every call goes through the node's own connection and checks: the export and upload through
 * the project copy IO's leases, the request behind the target's reviewed send readiness, the
 * marking and every carried link behind the node's hosted capability and readiness.
 */

type Navigation = Parameters<typeof openThreadRoute>[0];

export interface ContinueElsewhereRunState {
  readonly phase: "idle" | ContinueElsewherePhase;
  readonly progress: ContinueElsewhereProgress | null;
  readonly notice: { readonly message: string; readonly detail: string | null } | null;
  /** How "Try again" goes on, and the machine it goes to whatever is picked now. */
  readonly retry: ContinueElsewhereRetry | null;
  readonly retryTarget: ContinueElsewhereTarget | null;
  readonly sourceLabel: string;
  readonly targetLabel: string | null;
}

const IDLE: ContinueElsewhereRunState = {
  phase: "idle",
  progress: null,
  notice: null,
  retry: null,
  retryTarget: null,
  sourceLabel: "this machine",
  targetLabel: null,
};

const runs = new Map<string, ContinueElsewhereRunState>();
const cancels = new Map<string, () => void>();
/** Move screens showing a thread's run: while one does, it shows the progress and the failure. */
const viewers = new Map<string, number>();
const listeners = new Set<() => void>();

function readRun(threadKey: string): ContinueElsewhereRunState {
  return runs.get(threadKey) ?? IDLE;
}

function patchRun(threadKey: string, patch: Partial<ContinueElsewhereRunState>): void {
  runs.set(threadKey, { ...readRun(threadKey), ...patch });
  for (const listener of Array.from(listeners)) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The thread's move as it stands, subscribed. */
export function useContinueElsewhereRun(threadRef: ScopedThreadRef): ContinueElsewhereRunState {
  const key = scopedThreadKey(threadRef);
  const read = () => readRun(key);
  return useSyncExternalStore(subscribe, read, read);
}

/** A move screen shows this thread's run; call the returned function when it goes. */
export function viewContinueElsewhereRun(threadRef: ScopedThreadRef): () => void {
  const key = scopedThreadKey(threadRef);
  viewers.set(key, (viewers.get(key) ?? 0) + 1);
  clearMoveNotice(key);
  return () => {
    const left = (viewers.get(key) ?? 1) - 1;
    if (left > 0) viewers.set(key, left);
    else viewers.delete(key);
    // Closed while the move runs: the app's notice shows it from now on.
    showMoveNotice(key);
  };
}

function viewed(threadKey: string): boolean {
  return (viewers.get(threadKey) ?? 0) > 0;
}

/** Stops the thread's move while nothing went to the other machine yet; ignored after. */
export function cancelContinueElsewhere(threadRef: ScopedThreadRef): void {
  cancels.get(scopedThreadKey(threadRef))?.();
}

/** Forgets a failed move's notice and retry (a new pick starts afresh). */
export function resetContinueElsewhereRun(threadRef: ScopedThreadRef): void {
  const key = scopedThreadKey(threadRef);
  if (continueElsewhereBusy(readRun(key).phase)) return;
  runs.delete(key);
  for (const listener of Array.from(listeners)) listener();
}

function noticeIdOf(threadKey: string): string {
  return `continue-elsewhere:${threadKey}`;
}

function clearMoveNotice(threadKey: string): void {
  if (readProjectCopyNotice()?.copyId === noticeIdOf(threadKey)) setProjectCopyNotice(null);
}

/** The run's progress in the app's notice, while no move screen shows it. */
function showMoveNotice(threadKey: string): void {
  const run = readRun(threadKey);
  if (viewed(threadKey) || !continueElsewhereBusy(run.phase)) return;
  const fraction = continueElsewhereProgressFraction(run.phase, run.progress);
  setProjectCopyNotice({
    copyId: noticeIdOf(threadKey),
    kind: "progress",
    view: {
      kind: "progress",
      title: CONTINUE_ELSEWHERE_COPY.title,
      description: continueElsewherePhaseLabel({
        phase: run.phase,
        progress: run.progress,
        sourceLabel: run.sourceLabel,
        targetLabel: run.targetLabel ?? "the other machine",
      }),
      percent: fraction === null ? null : fraction * 100,
      keepOpen: true,
      retryLabel: null,
    },
    primary: null,
    secondary: null,
  });
}

function machineLabel(environmentId: EnvironmentId, fallback: string): string {
  return (
    readMobileNodeCatalog().nodes.find((node) => node.environmentId === environmentId)?.label ??
    fallback
  );
}

/** Whether the move goes through the Hub: a machine reached by relay, or a Hub machine. */
function relayed(sourceEnvironmentId: EnvironmentId, targetEnvironmentId: EnvironmentId) {
  const nodes = readMobileNodeCatalog().nodes;
  return continueElsewhereRelayed({
    environmentIds: [sourceEnvironmentId, targetEnvironmentId],
    transportOf: (environmentId) =>
      nodes.find((node) => node.environmentId === environmentId)?.transport,
    // A machine this phone is not paired with directly is reached through the Hub.
    unknownIsRelay: (environmentId) =>
      createMobileConnectionRegistry().catalog.get(environmentId) === undefined,
  });
}

/** The source's export check for the thread's checkout (Git LFS changes, the Hub's cap). */
export async function continueElsewherePreflight(input: {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly targetEnvironmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly checkoutPath: string | null;
  readonly attachmentBytes: number;
}): Promise<string | null> {
  const inspection = await readContinueElsewhereInspection({
    exportInspect: readEnvironmentApi(input.sourceEnvironmentId)?.projects.exportInspect,
    projectId: input.projectId,
    checkoutPath: input.checkoutPath,
  });
  return continueElsewhereExportCheck({
    relayed: relayed(input.sourceEnvironmentId, input.targetEnvironmentId),
    inspection,
    attachmentBytes: input.attachmentBytes,
  });
}

/** One call on a node, behind its hosted capability and reviewed readiness. */
function guarded<Input, Output>(
  environmentId: EnvironmentId,
  method: string,
  call: (input: Input) => Promise<Output>,
): (input: Input) => Promise<Output> {
  return async (input) => {
    const capability = mobileNodeMethodCapability(environmentId, method);
    if (!capability.allowed) {
      throw new Error(capability.reason ?? "that machine accepts no changes right now");
    }
    captureReviewedSendReadiness(
      environmentId,
      () => createMobileConnectionRegistry().driver.supervisor.read(environmentId),
      "the connection changed",
    )();
    return call(input);
  };
}

/** Each node's calls the carry-over makes (pull requests, their watches, linked Tasks). */
function carryOverPorts(
  sourceEnvironmentId: EnvironmentId,
  targetEnvironmentId: EnvironmentId,
): ContinueElsewhereCarryOverInput["ports"] {
  const sourceApi = readEnvironmentApi(sourceEnvironmentId);
  const targetApi = readEnvironmentApi(targetEnvironmentId);
  const linkPullRequest = readRpcClient(targetEnvironmentId)?.sourceControl.linkWorktreePullRequest;
  const setTargetWatch = targetApi?.sourceControl.setPullRequestWatch;
  const setSourceWatch = sourceApi?.sourceControl.setPullRequestWatch;
  const listTasks = sourceApi?.server?.listLocalTasks;
  const updateTask = sourceApi?.server?.updateLocalTask;
  return {
    ...(linkPullRequest
      ? {
          linkPullRequest: guarded(
            targetEnvironmentId,
            WS_METHODS.sourceControlLinkWorktreePullRequest,
            (request: Parameters<typeof linkPullRequest>[0]) => linkPullRequest(request),
          ),
        }
      : {}),
    ...(setTargetWatch
      ? {
          setTargetWatch: guarded(
            targetEnvironmentId,
            WS_METHODS.sourceControlSetPullRequestWatch,
            setTargetWatch,
          ),
        }
      : {}),
    ...(setSourceWatch
      ? {
          setSourceWatch: guarded(
            sourceEnvironmentId,
            WS_METHODS.sourceControlSetPullRequestWatch,
            setSourceWatch,
          ),
        }
      : {}),
    ...(listTasks ? { listTasks } : {}),
    ...(updateTask
      ? { updateTask: guarded(sourceEnvironmentId, WS_METHODS.serverUpdateLocalTask, updateTask) }
      : {}),
  };
}

function mintForkKey(): ThreadForkKey {
  return `move-${uuidv4().replaceAll("-", "")}`;
}

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;

/**
 * Starts the thread's move to `picked` (a failed attempt to the same machine goes on with its
 * retry). Ignored while one runs. Opens the moved thread there through `navigation` as soon as
 * the other machine made it, and back to the original when its files then failed to follow.
 */
export function startPhoneContinueElsewhere(input: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  /** The thread's checkout: its worktree, else the project root. */
  readonly checkoutPath: string | null;
  readonly picked: ContinueElsewhereTarget;
  readonly navigation: Navigation;
}): void {
  const { threadRef, picked, navigation } = input;
  const key = scopedThreadKey(threadRef);
  const before = readRun(key);
  if (continueElsewhereBusy(before.phase) || !picked.enabled || picked.projectId === null) return;
  const targetProjectId = picked.projectId;
  const sourceEnvironmentId = threadRef.environmentId;
  const sourceLabel = machineLabel(sourceEnvironmentId, "This machine");
  const retry =
    before.retry !== null && before.retryTarget?.environmentId === picked.environmentId
      ? before.retry
      : null;
  patchRun(key, {
    phase: "reading",
    progress: null,
    notice: null,
    sourceLabel,
    targetLabel: picked.label,
  });
  const fail = (message: string) => {
    patchRun(key, { phase: "failed", notice: { message, detail: null } });
  };
  void (async () => {
    // The target connection the user picked under: if it changes before the request leaves,
    // nothing is sent and "Try again" sends the same request once it is back.
    const assertTargetReady = captureThreadForkReadiness(picked.environmentId);
    const sourceApi = readEnvironmentApi(sourceEnvironmentId);
    if (!sourceApi) return fail(THREAD_FORK_COPY.connectionChanged);
    const nodeIo = await import("@ryco/client-runtime/projectCopy/nodeIo").catch(() => null);
    const copyManager = await import("../projectCopy/mobileCopyManager").catch(() => null);
    if (nodeIo === null || copyManager === null) return fail(THREAD_FORK_COPY.connectionChanged);
    const io = copyManager.createMobileProjectCopyIo(nodeIo.createProjectCopyNodeIo);
    const takes = continueElsewhereTargetTakes(readEnvironmentServerConfig(picked.environmentId));
    // Two steps when the target takes them: the thread opens there at once, its files follow.
    const arriving =
      takes.arriving &&
      mobileNodeMethodCapability(picked.environmentId, WS_METHODS.threadsForkCarriedArrive).allowed;
    const listSourceTasks = sourceApi.server?.listLocalTasks;
    // Read before the move: the original's archive ends its watches.
    const sourceLinks = continueElsewhereSourceLinks(useStore.getState(), threadRef);
    const switchAbort = new AbortController();
    /** The moved thread this run opened on the other machine, if it did. */
    let openedRef: ScopedThreadRef | null = null;
    let endArrival: (() => void) | undefined;
    const openMoved = (result: ThreadForkResult) => {
      if (openedRef !== null) return;
      const targetRef = scopeThreadRef(picked.environmentId, result.threadId);
      openedRef = targetRef;
      const targetKey = scopedThreadKey(targetRef);
      if (arriving) endArrival = beginLocalThreadArrival(targetKey, sourceLabel);
      void threadForkShellPorts(picked.environmentId)
        .waitForShell(result, switchAbort.signal)
        .catch(() => false)
        .then(() => {
          if (switchAbort.signal.aborted) return;
          // Take the draft at the switch, including edits made while waiting for the shell.
          handOffComposerText(key, targetKey);
          // A slow stream still opens it: the thread screen loads it.
          openThread(navigation, targetRef);
        });
    };

    const run = startContinueElsewhere({
      source: {
        environmentId: sourceEnvironmentId,
        label: sourceLabel,
        threadId: threadRef.threadId,
        projectId: input.projectId,
        checkoutPath: input.checkoutPath,
      },
      target: {
        environmentId: picked.environmentId,
        label: picked.label,
        projectId: targetProjectId,
      },
      io,
      readSource: (signal) =>
        readCarriedForkSource({
          api: sourceApi,
          threadId: threadRef.threadId,
          signal,
          isCurrent: () => readEnvironmentApi(sourceEnvironmentId) === sourceApi,
        }),
      sourceProviders: () =>
        carriedForkProvidersOf(readEnvironmentServerConfig(sourceEnvironmentId)),
      checkSize: ({ attachmentBytes }) =>
        continueElsewherePreflight({
          sourceEnvironmentId,
          targetEnvironmentId: picked.environmentId,
          projectId: input.projectId,
          checkoutPath: input.checkoutPath,
          attachmentBytes,
        }),
      // The Tasks the thread belongs to stay here; the target names them on its divider.
      ...(takes.tasks && listSourceTasks !== undefined
        ? {
            linkedTasks: () =>
              listContinueElsewhereLinkedTasks({
                listTasks: listSourceTasks,
                threadId: threadRef.threadId,
              }),
          }
        : {}),
      carryOver: async (result, context) => {
        const targetKey = scopedThreadKey(scopeThreadRef(picked.environmentId, result.threadId));
        if (isThreadPinned(key)) setThreadPinned(targetKey, true);
        return carryOverContinueElsewhere({
          result,
          source: { threadId: threadRef.threadId },
          target: { environmentId: picked.environmentId, label: picked.label },
          ...sourceLinks,
          sourceMarked: context.sourceMarked,
          ports: carryOverPorts(sourceEnvironmentId, picked.environmentId),
        });
      },
      ...(arriving
        ? {
            forkCarriedArrive: async (request) => {
              const arrive = readEnvironmentApi(picked.environmentId)?.threads?.forkCarriedArrive;
              if (arrive === undefined) {
                return {
                  status: "failed",
                  message: THREAD_FORK_COPY.connectionChanged,
                  detail: null,
                };
              }
              try {
                assertTargetReady();
                return { status: "arrived", result: await arrive(request) };
              } catch (error) {
                return {
                  status: "failed",
                  message: errorMessage(error, "The files couldn't be laid into the worktree."),
                  detail: null,
                };
              }
            },
            discardOnTarget: async (targetThreadId) => {
              const api = readEnvironmentApi(picked.environmentId);
              if (!api) throw new Error("not connected");
              await api.orchestration.dispatchCommand({
                type: "thread.trash",
                commandId: newCommandId(),
                threadId: targetThreadId,
              });
            },
          }
        : {}),
      forkCarried: async (request) => {
        const api = readCarriedForkApi(readEnvironmentApi(picked.environmentId));
        if (api === null) {
          return {
            status: "refused",
            awaiting: true,
            message: THREAD_FORK_COPY.connectionChanged,
            error: null,
          };
        }
        return runCarriedFork({ api, input: request, assertMutationReady: assertTargetReady });
      },
      // An ordinary command on the source, by this user, under the shared capability policy.
      recordOnSource: (command) =>
        guarded(sourceEnvironmentId, ORCHESTRATION_WS_METHODS.dispatchCommand, async () => {
          const api = readEnvironmentApi(sourceEnvironmentId);
          if (!api) throw new Error("this machine is not connected");
          await api.orchestration.dispatchCommand(command);
        })(undefined),
      mintForkKey,
      uuid: uuidv4,
      now: () => new Date(),
      retry,
      onProgress: (progress) => {
        patchRun(key, { phase: progress.phase, progress });
        showMoveNotice(key);
      },
      // "Instant": switch to the thread as soon as the other machine made it (in two steps,
      // before its files arrive); the original is marked as moved behind it, once they did.
      onCreated: openMoved,
    });
    cancels.set(key, run.cancel);
    const outcome = await run.done.finally(() => endArrival?.());
    cancels.delete(key);
    io.dispose();
    clearMoveNotice(key);

    if (outcome.status === "moved") {
      patchRun(key, { phase: "idle", progress: null, retry: null, retryTarget: null });
      const notes = [
        ...outcome.warnings,
        ...(outcome.notMarkedReason === null
          ? []
          : [CONTINUE_ELSEWHERE_COPY.notMarked(picked.label, outcome.notMarkedReason)]),
      ];
      if (notes.length > 0) Alert.alert(`Moved to ${picked.label}`, notes.join("\n\n"));
      return;
    }
    switchAbort.abort();
    if (outcome.status === "failed" && outcome.afterSwitch !== undefined) {
      // The thread had opened there: back to the original, which stays as it was.
      patchRun(key, { phase: "idle", progress: null, retry: null, retryTarget: null });
      const moved: ScopedThreadRef | null = openedRef;
      if (moved !== null) {
        handOffComposerText(scopedThreadKey(moved), key);
        openThread(navigation, threadRef);
      }
      Alert.alert(outcome.message, CONTINUE_ELSEWHERE_COPY.arrivalFailed(sourceLabel));
      return;
    }
    if (outcome.status === "cancelled") {
      patchRun(key, { phase: "idle", progress: null });
      return;
    }
    const notice = continueElsewhereFailureNotice(outcome);
    patchRun(key, {
      phase: "failed",
      notice,
      retry: outcome.retry,
      retryTarget: outcome.retry === null ? null : picked,
    });
    if (!viewed(key)) Alert.alert(THREAD_FORK_COPY.titles.failed, notice.message);
  })().catch((error: unknown) => {
    cancels.delete(key);
    clearMoveNotice(key);
    fail(errorMessage(error, "The move failed."));
  });
}

function openThread(navigation: Navigation, ref: ScopedThreadRef): void {
  openThreadRoute(navigation, { environmentId: ref.environmentId, threadId: ref.threadId });
}
