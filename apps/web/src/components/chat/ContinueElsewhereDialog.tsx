// FILE: ContinueElsewhereDialog.tsx
// Purpose: "Continue on another computer": move a thread at rest, with its
//          unpushed commits and uncommitted changes, to another of the user's
//          machines (docs/thread-forks.md#continue-on-another-computer).
// Layer: Web UI, its own lazy chunk. Which machines can take the thread, the
//        carried conversation, the export and upload, the request, the retry
//        and the marking of the original are the shared client runtime's
//        (`@ryco/client-runtime/state/threads/continueElsewhere`); this file
//        reads the stores, wires each node's guarded calls and renders.
//        Every call goes through the node's own reviewed connection: the
//        export and upload through the copy IO's leases, the request through
//        the target's reviewed send readiness, the marking through the
//        source's dispatch capability and readiness.

import { formatCopyMegabytes } from "@ryco/client-runtime/projectCopy";
import { scopeProjectRef, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import {
  isArchivedThreadStub,
  THREAD_FORK_COPY,
  threadForkShellPorts,
  threadSummaryMoveBlocker,
} from "@ryco/client-runtime/state/threads";
import {
  carriedForkModel,
  readCarriedForkApi,
  readCarriedForkSource,
  runCarriedFork,
} from "@ryco/client-runtime/state/threads/carriedFork";
import {
  carryOverContinueElsewhere,
  CONTINUE_ELSEWHERE_COPY,
  continueElsewhereExportCheck,
  type ContinueElsewherePhase,
  type ContinueElsewhereProgress,
  type ContinueElsewhereRetry,
  type ContinueElsewhereTarget,
  listContinueElsewhereLinkedTasks,
  listContinueElsewhereTargets,
  startContinueElsewhere,
} from "@ryco/client-runtime/state/threads/continueElsewhere";
import {
  CommandId,
  type EnvironmentId,
  ORCHESTRATION_WS_METHODS,
  type ScopedThreadRef,
  type ThreadForkKey,
  type ThreadForkResult,
  WS_METHODS,
} from "@ryco/contracts";
import { isChatProject } from "@ryco/shared/projectKind";
import { threadProjectMoveBlockerMessage } from "@ryco/shared/threadMove";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRightLeftIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { readEnvironmentConnection } from "../../environments/runtime";
import { readHostedRpcCapability } from "../../hostedHub/capabilities";
import {
  readEnvironmentServerConfig,
  useEnvironmentServerConfig,
} from "../../hooks/useChatsAvailability";
import { useEvent } from "../../hooks/useEvent";
import { cn, randomUUID } from "../../lib/utils";
import {
  type AppState,
  selectEnvironmentState,
  selectProjectByRef,
  selectSidebarThreadSummaryByRef,
  useStore,
} from "../../store";
import { buildThreadRouteParams } from "../../threadRoutes";
import { createWebProjectCopyIo } from "../projectNodes/copyRuntime/webProjectCopyIo";
import { openCopyProject } from "../projectNodes/projectNodesDialogStore";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { providersOf, useCarriedForkCandidates } from "./carriedForkCandidates";
import {
  carryOverContinueElsewhereLocal,
  continueElsewhereCarryOverPorts,
  continueElsewhereInspection,
  continueElsewhereLoadedAttachmentBytes,
  continueElsewhereRelayed,
  continueElsewhereSourceLinks,
} from "./continueElsewhereCarryOver";
import { setContinueElsewhereArrival } from "./filesArrivingBanner";
import {
  closeContinueElsewhereDialog,
  continueElsewhereSourceSupported,
  useContinueElsewhereDialogStore,
} from "./continueElsewhereDialogStore";

const FORM_ID = "continue-elsewhere-form";

function mintForkKey(): ThreadForkKey {
  return `move-${randomUUID().replaceAll("-", "")}`;
}

/** The app's one move dialog. Mount once; open it with `openContinueElsewhereDialog`. */
export function ContinueElsewhereDialog() {
  const open = useContinueElsewhereDialogStore((state) => state.open);
  const token = useContinueElsewhereDialogStore((state) => state.token);
  const threadRef = useContinueElsewhereDialogStore((state) => state.threadRef);
  // While the move runs up to the request, only Cancel closes the dialog; after it, nothing.
  const busyRef = useRef(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busyRef.current) closeContinueElsewhereDialog();
      }}
    >
      <DialogPopup
        className="max-w-lg"
        data-testid="continue-elsewhere-dialog"
        bottomStickOnMobile={false}
      >
        {threadRef ? (
          <ContinueElsewhereBody
            key={token}
            threadRef={threadRef}
            onBusyChange={(busy) => {
              busyRef.current = busy;
            }}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

type Phase = "idle" | ContinueElsewherePhase;

function ContinueElsewhereBody(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const { threadRef, onBusyChange } = props;
  const sourceEnvironmentId = threadRef.environmentId;
  const navigate = useNavigate();
  const shell = useStore(
    useMemo(
      () => (state: AppState) =>
        selectEnvironmentState(state, sourceEnvironmentId).threadShellById[threadRef.threadId],
      [sourceEnvironmentId, threadRef.threadId],
    ),
  );
  const summary = useStore(
    useMemo(
      () => (state: AppState) => selectSidebarThreadSummaryByRef(state, threadRef),
      [threadRef],
    ),
  );
  const projectId = shell?.projectId;
  const project = useStore(
    useMemo(
      () => (state: AppState) =>
        projectId
          ? selectProjectByRef(state, { environmentId: sourceEnvironmentId, projectId })
          : undefined,
      [projectId, sourceEnvironmentId],
    ),
  );
  const sourceConfig = useEnvironmentServerConfig(sourceEnvironmentId);
  const candidates = useCarriedForkCandidates();
  const live = shell && !isArchivedThreadStub(shell) ? shell : null;

  const blockedReason = useMemo(() => {
    if (!project || isChatProject(project)) return CONTINUE_ELSEWHERE_COPY.blocked.chat;
    if (!continueElsewhereSourceSupported(sourceConfig)) {
      return CONTINUE_ELSEWHERE_COPY.blocked.sourceOutdated;
    }
    // An archived stub carries none of the idle fields: it is archived, which blocks a move.
    if (!summary || isArchivedThreadStub(summary)) {
      return threadProjectMoveBlockerMessage("thread-archived");
    }
    const blocker = threadSummaryMoveBlocker(summary);
    return blocker === null ? null : threadProjectMoveBlockerMessage(blocker);
  }, [project, sourceConfig, summary]);

  const targets = useMemo((): ReadonlyArray<ContinueElsewhereTarget> => {
    if (!live || !project || isChatProject(project)) return [];
    return listContinueElsewhereTargets({
      sourceEnvironmentId,
      source: {
        projectId: project.id,
        cwd: project.cwd,
        repositoryIdentity: project.repositoryIdentity ?? null,
      },
      driver: carriedForkModel(live.modelSelection, providersOf(sourceConfig))?.driver ?? null,
      candidates,
    });
  }, [candidates, live, project, sourceConfig, sourceEnvironmentId]);

  const [chosen, setChosen] = useState<EnvironmentId | null>(null);
  const target =
    targets.find((entry) => entry.environmentId === chosen && entry.enabled) ??
    targets.find((entry) => entry.enabled) ??
    null;
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState<ContinueElsewhereProgress | null>(null);
  const [notice, setNotice] = useState<{ message: string; detail: string | null } | null>(null);
  const [retry, setRetry] = useState<ContinueElsewhereRetry | null>(null);
  /** The machine a failed attempt went to: "Try again" goes there, whatever is picked now. */
  const [retryTarget, setRetryTarget] = useState<ContinueElsewhereTarget | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const busy = phase !== "idle" && phase !== "failed" && phase !== "cancelled";

  // Before confirming: can the checkout move (changed Git LFS files can't), and would the move
  // pass the Hub's cap? The checkout's export inspection and the loaded attachments, checked
  // again with every attachment once the move reads the thread.
  const pickedTarget = retryTarget ?? target;
  const attachmentBytes = useStore(
    useMemo(
      () => (state: AppState) => continueElsewhereLoadedAttachmentBytes(state, threadRef),
      [threadRef],
    ),
  );
  const [tooLarge, setTooLarge] = useState<string | null>(null);
  const checkoutPath = shell?.worktreePath ?? null;
  useEffect(() => {
    setTooLarge(null);
    if (!project || !pickedTarget?.enabled) return;
    const relayed = continueElsewhereRelayed(sourceEnvironmentId, pickedTarget.environmentId);
    let current = true;
    void continueElsewhereInspection({
      environmentId: sourceEnvironmentId,
      projectId: project.id,
      checkoutPath,
    }).then((inspection) => {
      if (!current) return;
      setTooLarge(continueElsewhereExportCheck({ relayed, inspection, attachmentBytes }));
    });
    return () => {
      current = false;
    };
  }, [attachmentBytes, checkoutPath, pickedTarget, project, sourceEnvironmentId]);
  const cancellable = phase === "reading" || phase === "packing" || phase === "uploading";
  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => cancelRef.current?.(), []);

  const opened = useEvent(
    async (result: ThreadForkResult, picked: ContinueElsewhereTarget, signal: AbortSignal) => {
      const arrived = await threadForkShellPorts(picked.environmentId)
        .waitForShell(result, signal)
        .catch(() => false);
      onBusyChange(false);
      closeContinueElsewhereDialog();
      const open = () => {
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(picked.environmentId, result.threadId)),
        });
      };
      if (arrived) {
        open();
        return;
      }
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: `Moved to ${picked.label}`,
          description: `It will appear in the sidebar once ${picked.label} syncs it.`,
          actionProps: { children: "Open", onClick: open },
        }),
      );
    },
  );

  const submit = useEvent(async () => {
    const picked = retry !== null && retryTarget !== null ? retryTarget : target;
    if (busy || blockedReason !== null || tooLarge !== null || picked === null || !picked.enabled)
      return;
    if (picked.projectId === null || !project) return;
    setNotice(null);
    // The target connection the user picked under: if it changes before the request leaves,
    // nothing is sent and "Try again" sends the same request once it is back.
    const assertTargetReady = captureReviewedSendReadiness(
      picked.environmentId,
      () => readEnvironmentConnection(picked.environmentId),
      THREAD_FORK_COPY.connectionChanged,
    );
    const sourceApi = readEnvironmentApi(sourceEnvironmentId);
    if (!sourceApi) {
      setNotice({ message: THREAD_FORK_COPY.connectionChanged, detail: null });
      return;
    }
    const sourceLabel =
      readEnvironmentConnection(sourceEnvironmentId)?.knownEnvironment.label ?? "This machine";
    const io = createWebProjectCopyIo();
    const navigateAbort = new AbortController();
    // Two steps when the target takes them: the thread opens there at once, its files follow.
    const arriving =
      readEnvironmentServerConfig(picked.environmentId)?.environment.capabilities
        ?.threadForkCarriedArriving === true &&
      readHostedRpcCapability(WS_METHODS.threadsForkCarriedArrive, picked.environmentId).allowed;
    /** The thread opened on the target before its files went; progress shows on it from then. */
    let openedRef: ScopedThreadRef | null = null;
    const listSourceTasks = sourceApi.server?.listLocalTasks;
    // Read before the move: the original's archive ends its watches.
    const sourceLinks = continueElsewhereSourceLinks(useStore.getState(), threadRef);
    setPhase("reading");
    const run = startContinueElsewhere({
      source: {
        environmentId: sourceEnvironmentId,
        label: sourceLabel,
        threadId: threadRef.threadId,
        projectId: project.id,
        checkoutPath: shell?.worktreePath ?? null,
      },
      target: {
        environmentId: picked.environmentId,
        label: picked.label,
        projectId: picked.projectId,
      },
      io,
      readSource: (signal) =>
        readCarriedForkSource({
          api: sourceApi,
          threadId: threadRef.threadId,
          signal,
          isCurrent: () => readEnvironmentApi(sourceEnvironmentId) === sourceApi,
        }),
      sourceProviders: () => providersOf(readEnvironmentServerConfig(sourceEnvironmentId)),
      checkSize: async ({ attachmentBytes: bytes }) => {
        const inspection = await continueElsewhereInspection({
          environmentId: sourceEnvironmentId,
          projectId: project.id,
          checkoutPath: shell?.worktreePath ?? null,
        });
        return continueElsewhereExportCheck({
          relayed: continueElsewhereRelayed(sourceEnvironmentId, picked.environmentId),
          inspection,
          attachmentBytes: bytes,
        });
      },
      // The Tasks the thread belongs to stay here; the target names them on its divider.
      ...(listSourceTasks !== undefined &&
      readEnvironmentServerConfig(picked.environmentId)?.environment.capabilities
        ?.threadForkCarriedTasks === true
        ? {
            linkedTasks: () =>
              listContinueElsewhereLinkedTasks({
                listTasks: listSourceTasks,
                threadId: threadRef.threadId,
              }),
          }
        : {}),
      carryOver: async (result, context) => {
        const targetRef = scopeThreadRef(picked.environmentId, result.threadId);
        carryOverContinueElsewhereLocal({ source: threadRef, target: targetRef });
        return carryOverContinueElsewhere({
          result,
          source: { threadId: threadRef.threadId },
          target: { environmentId: picked.environmentId, label: picked.label },
          ...sourceLinks,
          sourceMarked: context.sourceMarked,
          ports: continueElsewhereCarryOverPorts({
            sourceEnvironmentId,
            targetEnvironmentId: picked.environmentId,
          }),
        });
      },
      ...(arriving
        ? {
            forkCarriedArrive: async (input) => {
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
                return { status: "arrived", result: await arrive(input) };
              } catch (error) {
                return {
                  status: "failed",
                  message:
                    error instanceof Error && error.message.trim().length > 0
                      ? error.message
                      : "The files couldn't be laid into the worktree.",
                  detail: null,
                };
              }
            },
            discardOnTarget: async (targetThreadId) => {
              const api = readEnvironmentApi(picked.environmentId);
              if (!api) throw new Error("not connected");
              await api.orchestration.dispatchCommand({
                type: "thread.trash",
                commandId: CommandId.make(randomUUID()),
                threadId: targetThreadId,
              });
            },
          }
        : {}),
      forkCarried: async (input) => {
        const api = readCarriedForkApi(readEnvironmentApi(picked.environmentId));
        if (api === null) {
          return {
            status: "refused",
            awaiting: true,
            message: THREAD_FORK_COPY.connectionChanged,
            error: null,
          };
        }
        return runCarriedFork({ api, input, assertMutationReady: assertTargetReady });
      },
      recordOnSource: async (command) => {
        // An ordinary command on the source, by this user, under the shared capability policy.
        const capability = readHostedRpcCapability(
          ORCHESTRATION_WS_METHODS.dispatchCommand,
          sourceEnvironmentId,
        );
        if (!capability.allowed) {
          throw new Error(capability.reason ?? "this machine accepts no changes right now");
        }
        captureReviewedSendReadiness(
          sourceEnvironmentId,
          () => readEnvironmentConnection(sourceEnvironmentId),
          "the connection to this machine changed",
        )();
        const api = readEnvironmentApi(sourceEnvironmentId);
        if (!api) throw new Error("this machine is not connected");
        await api.orchestration.dispatchCommand(command);
      },
      mintForkKey,
      uuid: randomUUID,
      now: () => new Date(),
      retry,
      onProgress: (next) => {
        setProgress(next);
        setPhase(next.phase);
        if (openedRef !== null) setContinueElsewhereArrival(openedRef, next);
      },
      // "Instant": switch to the thread as soon as the other machine made it (in two steps, before
      // its files arrive); the original is marked as moved behind it, once they did.
      onCreated: (result) => {
        if (arriving) {
          openedRef = scopeThreadRef(picked.environmentId, result.threadId);
          setContinueElsewhereArrival(openedRef, {
            phase: "packing",
            uploadedBytes: 0,
            totalBytes: 0,
          });
        }
        void opened(result, picked, navigateAbort.signal);
      },
    });
    cancelRef.current = run.cancel;
    const outcome = await run.done;
    cancelRef.current = null;
    io.dispose();
    if (openedRef !== null) setContinueElsewhereArrival(openedRef, null);
    if (outcome.status === "failed" && outcome.afterSwitch !== undefined) {
      // The thread had opened there: back to the original, which stays as it was.
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: outcome.message,
          description: CONTINUE_ELSEWHERE_COPY.arrivalFailed(sourceLabel),
        }),
      );
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
      return;
    }
    if (outcome.status === "moved") {
      setRetry(null);
      for (const warning of outcome.warnings) {
        toastManager.add(stackedThreadToast({ type: "warning", title: warning }));
      }
      if (outcome.notMarkedReason !== null) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: `Moved to ${picked.label}`,
            description: CONTINUE_ELSEWHERE_COPY.notMarked(picked.label, outcome.notMarkedReason),
          }),
        );
      }
      return;
    }
    navigateAbort.abort();
    if (outcome.status === "cancelled") {
      setPhase("idle");
      return;
    }
    setRetry(outcome.retry);
    setRetryTarget(outcome.retry === null ? null : picked);
    setNotice({
      message: `${outcome.message} ${CONTINUE_ELSEWHERE_COPY.failedNothingChanged}`,
      detail: outcome.detail,
    });
  });

  const statusLabel = (() => {
    const machine = (retryTarget ?? target)?.label ?? "the other machine";
    switch (phase) {
      case "reading":
        return CONTINUE_ELSEWHERE_COPY.phases.reading;
      case "packing":
        return CONTINUE_ELSEWHERE_COPY.phases.packing(
          readEnvironmentConnection(sourceEnvironmentId)?.knownEnvironment.label ?? "this machine",
        );
      case "uploading":
        return CONTINUE_ELSEWHERE_COPY.phases.uploading(
          formatCopyMegabytes(progress?.uploadedBytes ?? 0),
          formatCopyMegabytes(progress?.totalBytes ?? 0),
        );
      case "creating":
        return CONTINUE_ELSEWHERE_COPY.phases.creating(machine);
      case "arriving":
        return CONTINUE_ELSEWHERE_COPY.phases.arriving(machine);
      case "marking":
      case "done":
        return CONTINUE_ELSEWHERE_COPY.phases.marking(machine);
      default:
        return "";
    }
  })();
  const fraction =
    phase === "uploading" && progress && progress.totalBytes > 0
      ? progress.uploadedBytes / progress.totalBytes
      : null;
  const projectRef = project ? scopeProjectRef(sourceEnvironmentId, project.id) : null;

  return (
    <>
      <DialogHeader>
        <div className="flex items-start gap-3 pe-8">
          <span
            aria-hidden
            className="grid size-9 shrink-0 place-items-center rounded-xl border border-primary/20 bg-primary/8 text-primary"
          >
            <ArrowRightLeftIcon className="size-4.5" />
          </span>
          <div className="flex min-w-0 flex-col gap-1.5">
            <DialogTitle>{CONTINUE_ELSEWHERE_COPY.title}</DialogTitle>
            <DialogDescription>{CONTINUE_ELSEWHERE_COPY.description}</DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <DialogPanel>
        <form
          id={FORM_ID}
          noValidate
          className="flex flex-col gap-5"
          data-continue-elsewhere-phase={phase}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {blockedReason !== null ? (
            <div
              role="status"
              className="rounded-xl border border-warning/30 bg-warning/6 px-3 py-2.5 text-sm"
              data-testid="continue-elsewhere-blocked"
            >
              {blockedReason}
            </div>
          ) : null}
          {notice ? (
            <div
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/6 px-3 py-2.5 text-sm text-destructive-foreground"
              data-testid="continue-elsewhere-notice"
            >
              <p className="font-medium">{THREAD_FORK_COPY.titles.failed}</p>
              <p className="text-xs">{notice.message}</p>
              {notice.detail ? <p className="text-xs opacity-80">{notice.detail}</p> : null}
            </div>
          ) : null}
          <div className="flex flex-col gap-2">
            <span id="continue-elsewhere-target-label" className="font-medium text-sm">
              {CONTINUE_ELSEWHERE_COPY.targetHeading}
            </span>
            {targets.length === 0 ? (
              <p className="text-xs text-muted-foreground">{CONTINUE_ELSEWHERE_COPY.noTargets}</p>
            ) : (
              <RadioGroup
                value={(retryTarget ?? target)?.environmentId ?? ""}
                onValueChange={(value) => setChosen(value as EnvironmentId)}
                aria-labelledby="continue-elsewhere-target-label"
                disabled={busy || retryTarget !== null}
                className="flex flex-col gap-2"
              >
                {targets.map((entry) => (
                  <div key={entry.environmentId} className="flex items-center gap-2">
                    <RadioPrimitive.Root
                      value={entry.environmentId}
                      disabled={!entry.enabled}
                      data-testid={`continue-elsewhere-target-${entry.environmentId}`}
                      className={cn(
                        "relative flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-0.5 rounded-lg border px-3 py-2.5 text-left outline-none",
                        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
                        "data-disabled:cursor-not-allowed data-disabled:opacity-60",
                        entry.environmentId === (retryTarget ?? target)?.environmentId
                          ? "border-primary bg-background shadow-sm ring-2 ring-primary/35"
                          : "border-border bg-background hover:border-foreground/20 hover:bg-muted/50",
                      )}
                    >
                      <span className="text-sm font-medium text-foreground">{entry.label}</span>
                      <span className="text-xs text-muted-foreground">
                        {!entry.enabled
                          ? entry.disabledReason
                          : entry.instance && live
                            ? CONTINUE_ELSEWHERE_COPY.target.model(
                                entry.instance.label,
                                live.modelSelection.model,
                              )
                            : null}
                      </span>
                    </RadioPrimitive.Root>
                    {!entry.enabled &&
                    projectRef !== null &&
                    entry.disabledReason ===
                      CONTINUE_ELSEWHERE_COPY.target.noProject(entry.label) ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        data-testid={`continue-elsewhere-copy-${entry.environmentId}`}
                        onClick={() => {
                          closeContinueElsewhereDialog();
                          openCopyProject({
                            source: projectRef,
                            targetEnvironmentId: entry.environmentId,
                            origin: "kebab",
                          });
                        }}
                      >
                        Copy project there…
                      </Button>
                    ) : null}
                  </div>
                ))}
              </RadioGroup>
            )}
          </div>
          <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            <p data-testid="continue-elsewhere-travels">{CONTINUE_ELSEWHERE_COPY.travels}</p>
            <p data-testid="continue-elsewhere-stays">{CONTINUE_ELSEWHERE_COPY.stays}</p>
            <p data-testid="continue-elsewhere-not-moving">{CONTINUE_ELSEWHERE_COPY.notMoving}</p>
          </div>
          {tooLarge !== null && !busy ? (
            <div
              role="status"
              className="rounded-xl border border-warning/30 bg-warning/6 px-3 py-2.5 text-sm"
              data-testid="continue-elsewhere-too-large"
            >
              {tooLarge}
            </div>
          ) : null}
          {busy ? (
            <div className="flex flex-col gap-1.5" data-testid="continue-elsewhere-progress">
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label={statusLabel}
                {...(fraction === null
                  ? {}
                  : { "aria-valuenow": Math.round(fraction * 100), "aria-valuemax": 100 })}
              >
                <div
                  className={cn(
                    "h-full rounded-full bg-primary transition-[width]",
                    fraction === null && "w-1/3 animate-pulse",
                  )}
                  style={fraction === null ? undefined : { width: `${fraction * 100}%` }}
                />
              </div>
            </div>
          ) : null}
        </form>
      </DialogPanel>
      <DialogFooter className="sm:items-center">
        <p
          aria-live="polite"
          className="min-w-0 text-muted-foreground text-xs empty:hidden sm:me-auto max-sm:order-last"
          data-testid="continue-elsewhere-status"
        >
          {busy ? statusLabel : ""}
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={busy && !cancellable}
          onClick={() => {
            if (busy) {
              cancelRef.current?.();
              return;
            }
            closeContinueElsewhereDialog();
          }}
        >
          {CONTINUE_ELSEWHERE_COPY.cancel}
        </Button>
        <Button
          type="submit"
          form={FORM_ID}
          data-testid="continue-elsewhere-submit"
          disabled={
            busy || blockedReason !== null || tooLarge !== null || (retryTarget ?? target) === null
          }
        >
          {busy ? (
            <>
              <Spinner className="size-3.5" />
              {statusLabel}
            </>
          ) : retry !== null ? (
            CONTINUE_ELSEWHERE_COPY.retry
          ) : (
            CONTINUE_ELSEWHERE_COPY.submit
          )}
        </Button>
      </DialogFooter>
    </>
  );
}
