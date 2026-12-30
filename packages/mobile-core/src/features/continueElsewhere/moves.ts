import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";
import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import type { ProjectCopyNodeIo } from "@ryco/client-runtime/projectCopy/nodeIo";
import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import type { NodeCatalogEntry } from "@ryco/client-runtime/state/nodes";
import { threadForkShellPorts, useStore } from "@ryco/client-runtime/state/threads";
import {
  readCarriedForkApi,
  readCarriedForkSource,
  runCarriedFork,
} from "@ryco/client-runtime/state/threads/carriedFork";
import {
  carryOverContinueElsewhere,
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
  continueElsewhereRelayed,
  continueElsewhereSourceLinks,
  continueElsewhereTargetTakes,
  readContinueElsewhereInspection,
} from "@ryco/client-runtime/state/threads/continueElsewhereView";
import type {
  EnvironmentApi,
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ServerConfig,
  ThreadForkKey,
  ThreadForkResult,
} from "@ryco/contracts";
import { CommandId } from "@ryco/contracts/base-schemas";
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";
import { WS_METHODS } from "@ryco/contracts/rpc";

import type { EnvironmentApis } from "../../connection/environmentApis.ts";
import type { NodeMethodCapability } from "../../connection/nodeMethodCapability.ts";

const translator = () => i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);

export interface ThreadMove {
  readonly phase: "idle" | ContinueElsewherePhase;
  readonly progress: ContinueElsewhereProgress | null;
  readonly notice: { readonly message: string; readonly detail: string | null } | null;
  /** How "Try again" goes on, and the machine it goes to whatever is picked now. */
  readonly retry: ContinueElsewhereRetry | null;
  readonly retryTarget: ContinueElsewhereTarget | null;
  readonly sourceLabel: string;
  readonly targetLabel: string | null;
  /** The other machine began: Stop does nothing any more, also while files follow the chat. */
  readonly begun: boolean;
}

const IDLE: ThreadMove = {
  phase: "idle",
  progress: null,
  notice: null,
  retry: null,
  retryTarget: null,
  sourceLabel: "",
  targetLabel: null,
  begun: false,
};

/** How a move that ran to its end left things; a cancelled one says nothing. */
export type ThreadMoveEnd = { readonly threadRef: ScopedThreadRef } & (
  | {
      readonly kind: "moved";
      readonly movedRef: ScopedThreadRef;
      readonly targetLabel: string;
      /** The moved chat opened by itself. */
      readonly opened: boolean;
      /** What did not come along, or could not be marked. */
      readonly notes: ReadonlyArray<string>;
    }
  | {
      /** The thread had opened there and its files could not follow: the original goes on. */
      readonly kind: "returned";
      readonly movedRef: ScopedThreadRef | null;
      readonly opened: boolean;
      readonly title: string;
      readonly message: string;
    }
  | {
      readonly kind: "failed";
      readonly title: string;
      readonly message: string;
      /** The move's own screen shows it already. */
      readonly viewed: boolean;
    }
);

export interface ThreadMovePorts {
  readonly readApi: (environmentId: EnvironmentId) => EnvironmentApi | undefined;
  readonly readClient: (environmentId: EnvironmentId) => WsRpcClient | null;
  readonly readConnection: EnvironmentApis["readConnection"];
  readonly capability: (environmentId: EnvironmentId, method: string) => NodeMethodCapability;
  readonly readConfig: (environmentId: EnvironmentId) => ServerConfig | null;
  readonly nodes: () => ReadonlyArray<NodeCatalogEntry>;
  /** False: the machine is reached through the Hub. */
  readonly isPairedDirectly: (environmentId: EnvironmentId) => boolean;
  readonly createIo: () => Promise<ProjectCopyNodeIo>;
  readonly newId: () => string;
  readonly pins: {
    readonly isPinned: (threadKey: string) => boolean;
    readonly setPinned: (threadKey: string, pinned: boolean) => void;
  };
  /** Takes the unsent text of one thread to another. */
  readonly moveDraft: (fromKey: string, toKey: string) => void;
  /** The thread's files are on their way; until the returned function is called nothing is sent. */
  readonly beginArrival: (threadKey: string, sourceLabel: string) => () => void;
  /** False when the moved chat was not opened, because the user is doing something else. */
  readonly openThread: (moved: ScopedThreadRef, original: ScopedThreadRef) => boolean;
  readonly ended: (end: ThreadMoveEnd) => void;
  /** The move as it stands while no screen shows it; null once one does, or it ended. */
  readonly progress?: (threadKey: string, move: ThreadMove | null) => void;
}

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;

/**
 * "Continue on another computer" (docs/thread-forks.md#continue-on-another-computer) for a phone:
 * the shared move (`startContinueElsewhere`) with one run per thread, kept outside the screen that
 * started it. The thread opens on the other machine as soon as that machine made it, which closes
 * the screen; the run goes on behind it (marking the original, the files of a two-step move, what
 * travels beside the thread). Reopening the screen shows the run, or a failed move's notice and
 * its "Try again".
 *
 * Every call goes through the node's own connection and checks: the export and upload through the
 * project copy IO's leases, the request behind the target's reviewed send readiness, the marking
 * and every carried link behind the node's hosted capability and readiness.
 */
export function createThreadMoves(ports: ThreadMovePorts) {
  const runs = new Map<string, ThreadMove>();
  const cancels = new Map<string, () => void>();
  /** Per thread the move that may still say something; one that was forgotten goes silent. */
  const attempts = new Map<string, { readonly targetId: EnvironmentId }>();
  /** Move screens showing a thread's run: while one does, it shows the progress and the failure. */
  const viewers = new Map<string, number>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of Array.from(listeners)) listener();
  };
  const readRun = (threadKey: string): ThreadMove => runs.get(threadKey) ?? IDLE;
  const patchRun = (threadKey: string, patch: Partial<ThreadMove>) => {
    runs.set(threadKey, { ...readRun(threadKey), ...patch });
    notify();
  };
  const viewed = (threadKey: string) => (viewers.get(threadKey) ?? 0) > 0;
  const reportProgress = (threadKey: string) => {
    const run = readRun(threadKey);
    if (!viewed(threadKey) && continueElsewhereBusy(run.phase)) ports.progress?.(threadKey, run);
  };
  const machineLabel = (environmentId: EnvironmentId, fallback: string) =>
    ports.nodes().find((node) => node.environmentId === environmentId)?.label ?? fallback;

  /** Whether the move goes through the Hub: a machine reached by relay, or a Hub machine. */
  function relayed(sourceEnvironmentId: EnvironmentId, targetEnvironmentId: EnvironmentId) {
    const nodes = ports.nodes();
    return continueElsewhereRelayed({
      environmentIds: [sourceEnvironmentId, targetEnvironmentId],
      transportOf: (environmentId) =>
        nodes.find((node) => node.environmentId === environmentId)?.transport,
      // A machine this phone is not paired with directly is reached through the Hub.
      unknownIsRelay: (environmentId) => !ports.isPairedDirectly(environmentId),
    });
  }

  /** The source's export check for the thread's checkout (Git LFS changes, the Hub's cap). */
  async function preflightReader(input: {
    readonly sourceEnvironmentId: EnvironmentId;
    readonly targetEnvironmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly checkoutPath: string | null;
    readonly attachmentBytes: number;
  }): Promise<() => string | null> {
    const inspection = await readContinueElsewhereInspection({
      exportInspect: ports.readApi(input.sourceEnvironmentId)?.projects.exportInspect,
      projectId: input.projectId,
      checkoutPath: input.checkoutPath,
    });
    // Keep the inspection while its page is open. Changing language needs no new machine read.
    const facts = {
      relayed: relayed(input.sourceEnvironmentId, input.targetEnvironmentId),
      inspection,
      attachmentBytes: input.attachmentBytes,
    };
    return () => continueElsewhereExportCheck(facts, translator());
  }

  /** Expo and the final check before a move need the current message only. */
  async function preflight(input: Parameters<typeof preflightReader>[0]): Promise<string | null> {
    const message = await preflightReader(input);
    return message();
  }

  /** One call on a node, behind its hosted capability and reviewed readiness. */
  function guarded<Input, Output>(
    environmentId: EnvironmentId,
    method: string,
    call: (input: Input) => Promise<Output>,
  ): (input: Input) => Promise<Output> {
    return async (input) => {
      const capability = ports.capability(environmentId, method);
      if (!capability.allowed) {
        throw new Error(capability.reason ?? translator()("move.couldNotChange"));
      }
      captureReviewedSendReadiness(
        environmentId,
        () => ports.readConnection(environmentId),
        translator()("move.connectionChanged"),
      )();
      return call(input);
    };
  }

  /** Each node's calls the carry-over makes (pull requests, their watches, linked Tasks). */
  function carryOverPorts(
    sourceEnvironmentId: EnvironmentId,
    targetEnvironmentId: EnvironmentId,
  ): ContinueElsewhereCarryOverInput["ports"] {
    const sourceApi = ports.readApi(sourceEnvironmentId);
    const targetApi = ports.readApi(targetEnvironmentId);
    const linkPullRequest =
      ports.readClient(targetEnvironmentId)?.sourceControl.linkWorktreePullRequest;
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
    return `move-${ports.newId().replaceAll("-", "")}`;
  }

  /**
   * Starts the thread's move to `picked` (a failed attempt to the same machine goes on with its
   * retry). Ignored while one runs. The moved thread opens as soon as the other machine made it.
   */
  function start(input: {
    readonly threadRef: ScopedThreadRef;
    readonly projectId: ProjectId;
    /** The thread's checkout: its worktree, else the project root. */
    readonly checkoutPath: string | null;
    readonly picked: ContinueElsewhereTarget;
  }): void {
    const { threadRef, picked } = input;
    const key = scopedThreadKey(threadRef);
    const before = readRun(key);
    if (continueElsewhereBusy(before.phase) || !picked.enabled || picked.projectId === null) return;
    const targetProjectId = picked.projectId;
    const sourceEnvironmentId = threadRef.environmentId;
    const sourceLabel = machineLabel(sourceEnvironmentId, translator()("move.thisMachine"));
    const retry =
      before.retry !== null && before.retryTarget?.environmentId === picked.environmentId
        ? before.retry
        : null;
    const attempt = { targetId: picked.environmentId };
    attempts.set(key, attempt);
    /** A machine of this move was removed here: nothing of it is kept, shown or said. */
    const isForgotten = () => attempts.get(key) !== attempt;
    patchRun(key, {
      phase: "reading",
      progress: null,
      notice: null,
      sourceLabel,
      targetLabel: picked.label,
      begun: false,
    });
    const endFailed = (message: string) =>
      ports.ended({
        kind: "failed",
        threadRef,
        title: translator()("move.failed"),
        message,
        viewed: viewed(key),
      });
    const fail = (message: string) => {
      if (isForgotten()) return;
      patchRun(key, { phase: "failed", notice: { message, detail: null } });
      endFailed(message);
    };
    void (async () => {
      // The target connection the user picked under: if it changes before the request leaves,
      // nothing is sent and "Try again" sends the same request once it is back.
      const assertTargetReady = captureReviewedSendReadiness(
        picked.environmentId,
        () => ports.readConnection(picked.environmentId),
        translator()("move.connectionChanged"),
      );
      const sourceApi = ports.readApi(sourceEnvironmentId);
      if (!sourceApi) return fail(translator()("move.connectionChanged"));
      const io = await ports.createIo().catch(() => null);
      if (io === null) return fail(translator()("move.connectionChanged"));
      if (isForgotten()) return io.dispose();
      const takes = continueElsewhereTargetTakes(ports.readConfig(picked.environmentId));
      // Two steps when the target takes them: the thread opens there at once, its files follow.
      const arriving =
        takes.arriving &&
        ports.capability(picked.environmentId, WS_METHODS.threadsForkCarriedArrive).allowed;
      const listSourceTasks = sourceApi.server?.listLocalTasks;
      // Read before the move: the original's archive ends its watches.
      const sourceLinks = continueElsewhereSourceLinks(useStore.getState(), threadRef);
      const switchAbort = new AbortController();
      /** The moved thread this run opened on the other machine, if it did. */
      let openedRef: ScopedThreadRef | null = null;
      let opened = false;
      let endArrival: (() => void) | undefined;
      /** The switch to the moved thread, once it began. */
      let switching: Promise<void> | null = null;
      const openMoved = (result: ThreadForkResult) => {
        if (openedRef !== null || isForgotten()) return;
        const targetRef = scopeThreadRef(picked.environmentId, result.threadId);
        openedRef = targetRef;
        const targetKey = scopedThreadKey(targetRef);
        if (arriving) endArrival = ports.beginArrival(targetKey, sourceLabel);
        switching = threadForkShellPorts(picked.environmentId)
          .waitForShell(result, switchAbort.signal)
          .catch(() => false)
          .then(() => {
            if (switchAbort.signal.aborted || isForgotten()) return;
            // Take the draft at the switch, including edits made while waiting for the shell.
            ports.moveDraft(key, targetKey);
            // A slow stream still opens it: the thread screen loads it.
            opened = ports.openThread(targetRef, threadRef);
          });
      };

      const run = startContinueElsewhere({
        translate: translator,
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
            isCurrent: () => ports.readApi(sourceEnvironmentId) === sourceApi,
          }),
        sourceProviders: () => carriedForkProvidersOf(ports.readConfig(sourceEnvironmentId)),
        checkSize: ({ attachmentBytes }) =>
          preflight({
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
          if (ports.pins.isPinned(key)) ports.pins.setPinned(targetKey, true);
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
                const arrive = ports.readApi(picked.environmentId)?.threads?.forkCarriedArrive;
                if (arrive === undefined) {
                  return {
                    status: "failed",
                    message: translator()("move.connectionChanged"),
                    detail: null,
                  };
                }
                try {
                  assertTargetReady();
                  return { status: "arrived", result: await arrive(request) };
                } catch (error) {
                  return {
                    status: "failed",
                    message: errorMessage(error, translator()("move.failedArrival")),
                    detail: null,
                  };
                }
              },
              discardOnTarget: async (targetThreadId) => {
                const api = ports.readApi(picked.environmentId);
                if (!api) throw new Error(translator()("move.disconnected"));
                await api.orchestration.dispatchCommand({
                  type: "thread.trash",
                  commandId: CommandId.make(ports.newId()),
                  threadId: targetThreadId,
                });
              },
            }
          : {}),
        forkCarried: async (request) => {
          const api = readCarriedForkApi(ports.readApi(picked.environmentId));
          if (api === null) {
            return {
              status: "refused",
              awaiting: true,
              message: translator()("move.connectionChanged"),
              error: null,
            };
          }
          return runCarriedFork({ api, input: request, assertMutationReady: assertTargetReady });
        },
        // An ordinary command on the source, by this user, under the shared capability policy.
        recordOnSource: (command) =>
          guarded(sourceEnvironmentId, ORCHESTRATION_WS_METHODS.dispatchCommand, async () => {
            const api = ports.readApi(sourceEnvironmentId);
            if (!api) throw new Error(translator()("move.disconnected"));
            await api.orchestration.dispatchCommand(command);
          })(undefined),
        mintForkKey,
        uuid: ports.newId,
        now: () => new Date(),
        retry,
        onProgress: (progress) => {
          if (isForgotten()) return;
          patchRun(key, {
            phase: progress.phase,
            progress,
            begun: readRun(key).begun || progress.phase === "creating",
          });
          reportProgress(key);
        },
        // "Instant": switch to the thread as soon as the other machine made it (in two steps,
        // before its files arrive); the original is marked as moved behind it, once they did.
        onCreated: openMoved,
      });
      cancels.set(key, run.cancel);
      const outcome = await run.done.finally(() => endArrival?.());
      io.dispose();
      if (isForgotten()) return switchAbort.abort();
      cancels.delete(key);
      // The chat opens before its end is told, so the end knows whether it did.
      if (outcome.status === "moved") await switching;
      if (isForgotten()) return;
      ports.progress?.(key, null);

      if (outcome.status === "moved") {
        patchRun(key, { phase: "idle", progress: null, retry: null, retryTarget: null });
        const notes = [
          ...outcome.warnings,
          ...(outcome.notMarkedReason === null
            ? []
            : [
                translator()("move.notMarked", {
                  machine: picked.label,
                  reason: outcome.notMarkedReason,
                }),
              ]),
        ];
        ports.ended({
          kind: "moved",
          threadRef,
          movedRef: scopeThreadRef(picked.environmentId, outcome.result.threadId),
          targetLabel: picked.label,
          opened,
          notes,
        });
        return;
      }
      switchAbort.abort();
      if (outcome.status === "failed" && outcome.afterSwitch !== undefined) {
        // The thread had opened there: back to the original, which stays as it was.
        patchRun(key, { phase: "idle", progress: null, retry: null, retryTarget: null });
        const moved: ScopedThreadRef | null = openedRef;
        if (moved !== null) {
          ports.moveDraft(scopedThreadKey(moved), key);
        }
        ports.ended({
          kind: "returned",
          threadRef,
          movedRef: moved,
          opened,
          title: outcome.message,
          message: translator()(
            outcome.afterSwitch.discarded ? "move.arrivalDiscarded" : "move.arrivalKept",
            { machine: sourceLabel },
          ),
        });
        return;
      }
      if (outcome.status === "cancelled") {
        patchRun(key, { phase: "idle", progress: null });
        return;
      }
      const notice = continueElsewhereFailureNotice(outcome, translator());
      patchRun(key, {
        phase: "failed",
        notice,
        retry: outcome.retry,
        retryTarget: outcome.retry === null ? null : picked,
      });
      endFailed(notice.message);
    })().catch((error: unknown) => {
      if (isForgotten()) return;
      cancels.delete(key);
      ports.progress?.(key, null);
      fail(errorMessage(error, translator()("move.failed")));
    });
  }

  return {
    /** The thread's move as it stands. */
    read: (threadRef: ScopedThreadRef) => readRun(scopedThreadKey(threadRef)),
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isViewed: (threadRef: ScopedThreadRef) => viewed(scopedThreadKey(threadRef)),
    /** A move screen shows this thread's run; call the returned function when it goes. */
    view: (threadRef: ScopedThreadRef): (() => void) => {
      const key = scopedThreadKey(threadRef);
      viewers.set(key, (viewers.get(key) ?? 0) + 1);
      ports.progress?.(key, null);
      return () => {
        const left = (viewers.get(key) ?? 1) - 1;
        if (left > 0) viewers.set(key, left);
        else viewers.delete(key);
        reportProgress(key);
      };
    },
    preflight,
    preflightReader,
    start,
    /** Stops the thread's move while nothing went to the other machine yet; ignored after. */
    cancel: (threadRef: ScopedThreadRef) => cancels.get(scopedThreadKey(threadRef))?.(),
    /** The machine was removed here: what a move from or to it kept of the thread goes. */
    forgetEnvironment: (environmentId: EnvironmentId) => {
      for (const [key, run] of Array.from(runs)) {
        if (
          parseScopedThreadKey(key)?.environmentId !== environmentId &&
          run.retryTarget?.environmentId !== environmentId &&
          attempts.get(key)?.targetId !== environmentId
        ) {
          continue;
        }
        cancels.get(key)?.();
        cancels.delete(key);
        attempts.delete(key);
        ports.progress?.(key, null);
        runs.delete(key);
      }
      notify();
    },
    /** Forgets a failed move's notice and retry (a new pick starts afresh). */
    reset: (threadRef: ScopedThreadRef) => {
      const key = scopedThreadKey(threadRef);
      if (continueElsewhereBusy(readRun(key).phase)) return;
      runs.delete(key);
      notify();
    },
  };
}

export type ThreadMoves = ReturnType<typeof createThreadMoves>;
