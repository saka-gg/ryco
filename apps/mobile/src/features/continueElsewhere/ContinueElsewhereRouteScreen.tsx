import { StackActions, type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { scopeProjectRef, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { isArchivedThreadStub, THREAD_FORK_COPY } from "@ryco/client-runtime/state/threads";
import { carriedForkModel } from "@ryco/client-runtime/state/threads/carriedFork";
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
  continueElsewherePhaseLabel,
  continueElsewhereProgressFraction,
} from "@ryco/client-runtime/state/threads/continueElsewhereView";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { isChatProject } from "@ryco/shared/projectKind";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
import { useShallow } from "zustand/react/shallow";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { mobileNodeMethodCapability } from "../../connection/nodeMethodCapability";
import { cn } from "../../lib/cn";
import { useThemeColor } from "../../lib/useThemeColor";
import { useEnvironmentServerConfigs } from "../../state/environmentServerConfigs";
import {
  selectEnvironmentState,
  selectProjectByRef,
  selectSidebarThreadSummaryByRef,
  useStore,
} from "../../state/threadsRuntime";
import { useHomeEnvironments } from "../home/useHomeEnvironments";
import { buildContinueElsewhereCandidates } from "@ryco/mobile-core/features/continueElsewhere/model/candidatesModel";
import {
  cancelContinueElsewhere,
  continueElsewherePreflight,
  resetContinueElsewhereRun,
  startPhoneContinueElsewhere,
  useContinueElsewhereRun,
  viewContinueElsewhereRun,
} from "./continueElsewhereRun";

type ContinueElsewhereRouteScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
}>;

/**
 * "Continue on another computer": moves a thread at rest, with its unpushed commits and
 * uncommitted changes, to another of the user's machines. Which machines can take it, the move
 * and its retry are the shared runtime's; the run lives in `continueElsewhereRun` so it goes on
 * after this sheet closes (the moved thread opens as soon as the other machine made it).
 */
export function ContinueElsewhereRouteScreen(props: ContinueElsewhereRouteScreenProps) {
  const navigation = useNavigation();
  const environmentId = EnvironmentId.make(props.route.params.environmentId);
  const threadId = ThreadId.make(props.route.params.threadId);
  const threadRef = useMemo(
    () => scopeThreadRef(environmentId, threadId),
    [environmentId, threadId],
  );
  const iconColor = String(useThemeColor("--color-icon"));

  const shell = useStore(
    (state) => selectEnvironmentState(state, environmentId).threadShellById[threadId],
  );
  const summary = useStore((state) => selectSidebarThreadSummaryByRef(state, threadRef));
  const projectId = shell?.projectId ?? null;
  const project = useStore((state) =>
    projectId ? selectProjectByRef(state, scopeProjectRef(environmentId, projectId)) : undefined,
  );
  const live = shell && !isArchivedThreadStub(shell) ? shell : null;
  const configs = useEnvironmentServerConfigs();
  const sourceConfig = configs.get(environmentId) ?? null;
  const machines = useHomeEnvironments();
  const projectRecords = useStore(
    useShallow((state) =>
      machines.map((machine) => selectEnvironmentState(state, machine.environmentId).projectById),
    ),
  );

  const blockedReason = continueElsewhereBlockedReason({ project, sourceConfig, summary });
  const targets = useMemo((): ReadonlyArray<ContinueElsewhereTarget> => {
    if (!live || !project || isChatProject(project)) return [];
    const recordsById = new Map(
      machines.map((machine, index) => [machine.environmentId, projectRecords[index]]),
    );
    return listContinueElsewhereTargets({
      sourceEnvironmentId: environmentId,
      source: {
        projectId: project.id,
        cwd: project.cwd,
        repositoryIdentity: project.repositoryIdentity ?? null,
      },
      driver:
        carriedForkModel(live.modelSelection, carriedForkProvidersOf(sourceConfig))?.driver ?? null,
      candidates: buildContinueElsewhereCandidates({
        machines,
        configs,
        projectsOf: (machineId) =>
          Object.values(recordsById.get(machineId) ?? {}).flatMap((entry) =>
            entry ? [entry] : [],
          ),
        hubAccessOf: (machineId) => {
          const capability = mobileNodeMethodCapability(machineId, WS_METHODS.threadsForkCarried);
          return capability.hub ? { allowed: capability.allowed } : null;
        },
      }),
    });
  }, [configs, environmentId, live, machines, project, projectRecords, sourceConfig]);

  const run = useContinueElsewhereRun(threadRef);
  useEffect(() => viewContinueElsewhereRun(threadRef), [threadRef]);
  const [chosen, setChosen] = useState<EnvironmentId | null>(null);
  const target =
    targets.find((entry) => entry.environmentId === chosen && entry.enabled) ??
    targets.find((entry) => entry.enabled) ??
    null;
  // "Try again" goes to the machine the failed attempt went to, whatever is picked now.
  const picked = run.retry !== null && run.retryTarget !== null ? run.retryTarget : target;
  const busy = continueElsewhereBusy(run.phase);
  const cancellable = continueElsewhereCancellable(run.phase) && !run.begun;

  // Before confirming: can the checkout move (changed Git LFS files can't), and would it pass
  // the Hub's cap? Checked again with every attachment once the move reads the thread.
  const attachmentBytes = useStore((state) =>
    continueElsewhereLoadedAttachmentBytes(state, threadRef),
  );
  // The answer for the pick and checkout it was asked for; another pick reads none until its own.
  const [preflightAnswer, setPreflightAnswer] = useState<{
    readonly key: string;
    readonly message: string | null;
  } | null>(null);
  const pickedEnvironmentId = picked?.enabled ? picked.environmentId : null;
  const sourceProjectId = project && !isChatProject(project) ? project.id : null;
  const worktreePath = live?.worktreePath ?? null;
  const preflightKey = `${pickedEnvironmentId}\u0000${sourceProjectId}\u0000${worktreePath}\u0000${attachmentBytes}`;
  const preflight = preflightAnswer?.key === preflightKey ? preflightAnswer.message : null;
  useEffect(() => {
    if (sourceProjectId === null || pickedEnvironmentId === null) return;
    let current = true;
    void continueElsewherePreflight({
      sourceEnvironmentId: environmentId,
      targetEnvironmentId: pickedEnvironmentId,
      projectId: sourceProjectId,
      checkoutPath: worktreePath,
      attachmentBytes,
    }).then((message) => {
      if (current) setPreflightAnswer({ key: preflightKey, message });
    });
    return () => {
      current = false;
    };
  }, [
    attachmentBytes,
    environmentId,
    pickedEnvironmentId,
    preflightKey,
    sourceProjectId,
    worktreePath,
  ]);

  const close = () => navigation.dispatch(StackActions.pop());
  const submit = () => {
    if (busy || blockedReason !== null || preflight !== null || picked === null) return;
    if (!project || isChatProject(project)) return;
    startPhoneContinueElsewhere({
      threadRef,
      projectId: project.id,
      checkoutPath: worktreePath,
      picked,
      navigation,
    });
  };

  if (!shell) {
    return (
      <View className="flex-1 bg-screen p-5">
        <EmptyState
          variant="plain"
          title="Thread not found"
          detail="It may have moved or been deleted on another device."
        />
      </View>
    );
  }

  const statusLabel = continueElsewherePhaseLabel({
    phase: run.phase,
    progress: run.progress,
    sourceLabel: run.sourceLabel,
    targetLabel: run.targetLabel ?? picked?.label ?? "the other machine",
  });
  const fraction = continueElsewhereProgressFraction(run.phase, run.progress);
  const canSubmit = !busy && blockedReason === null && preflight === null && picked !== null;

  return (
    <ScrollView
      className="flex-1 bg-screen"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 20, gap: 18, paddingBottom: 56 }}
    >
      <Text className="text-sm text-foreground-muted">{CONTINUE_ELSEWHERE_COPY.description}</Text>

      {blockedReason !== null ? (
        <View className="rounded-2xl border border-warning-border bg-warning-bg px-3.5 py-3">
          <Text className="text-sm text-foreground">{blockedReason}</Text>
        </View>
      ) : null}

      {run.phase === "failed" && run.notice ? (
        <View
          accessibilityLiveRegion="polite"
          className="gap-1 rounded-2xl border border-danger-border bg-danger px-3.5 py-3"
        >
          <Text className="font-ryco-medium text-sm text-danger-foreground">
            {THREAD_FORK_COPY.titles.failed}
          </Text>
          <Text className="text-xs text-danger-foreground">{run.notice.message}</Text>
          {run.notice.detail ? (
            <Text className="text-xs text-danger-foreground opacity-80" selectable>
              {run.notice.detail}
            </Text>
          ) : null}
        </View>
      ) : null}

      <View className="gap-2">
        <Text className="px-1 text-sm font-ryco-medium text-foreground-muted">
          {CONTINUE_ELSEWHERE_COPY.targetHeading}
        </Text>
        {targets.length === 0 ? (
          <Text className="px-1 text-xs text-foreground-muted">
            {CONTINUE_ELSEWHERE_COPY.noTargets}
          </Text>
        ) : (
          <View className="overflow-hidden rounded-2xl border border-border bg-card">
            {targets.map((entry, index) => {
              const selected = entry.environmentId === picked?.environmentId;
              const locked = busy || (run.retry !== null && run.retryTarget !== null);
              return (
                <View
                  key={entry.environmentId}
                  className={cn(index > 0 && "border-t border-border-subtle")}
                >
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected, disabled: !entry.enabled || locked }}
                    disabled={!entry.enabled || locked}
                    onPress={() => {
                      setChosen(entry.environmentId);
                      // A new pick starts afresh: the failed attempt's notice and retry go.
                      if (run.phase === "failed") resetContinueElsewhereRun(threadRef);
                    }}
                    className="flex-row items-center gap-3 px-4 py-3 active:bg-subtle"
                  >
                    <SymbolView
                      name={selected ? "checkmark.circle.fill" : "circle"}
                      size={20}
                      tintColor={iconColor}
                      type="monochrome"
                    />
                    <View className={cn("min-w-0 flex-1 gap-0.5", !entry.enabled && "opacity-60")}>
                      <Text className="text-base font-ryco-medium text-foreground">
                        {entry.label}
                      </Text>
                      <Text className="text-xs text-foreground-muted">
                        {!entry.enabled
                          ? entry.disabledReason
                          : entry.instance && live
                            ? CONTINUE_ELSEWHERE_COPY.target.model(
                                entry.instance.label,
                                live.modelSelection.model,
                              )
                            : null}
                      </Text>
                    </View>
                  </Pressable>
                  {continueElsewhereOffersProjectCopy(entry) && projectId !== null ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={() =>
                        navigation.dispatch(
                          StackActions.replace("CopyProject", {
                            environmentId,
                            projectId,
                            targetEnvironmentId: entry.environmentId,
                          }),
                        )
                      }
                      className="mx-4 mb-3 self-start rounded-full bg-subtle px-3 py-1.5 active:opacity-70 disabled:opacity-40"
                    >
                      <Text className="text-xs font-ryco-medium text-foreground">
                        Copy project there…
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
      </View>

      <View className="gap-1.5 px-1">
        <Text className="text-xs text-foreground-muted">{CONTINUE_ELSEWHERE_COPY.travels}</Text>
        <Text className="text-xs text-foreground-muted">{CONTINUE_ELSEWHERE_COPY.stays}</Text>
        <Text className="text-xs text-foreground-muted">{CONTINUE_ELSEWHERE_COPY.notMoving}</Text>
      </View>

      {preflight !== null && !busy ? (
        <View className="rounded-2xl border border-warning-border bg-warning-bg px-3.5 py-3">
          <Text className="text-sm text-foreground">{preflight}</Text>
        </View>
      ) : null}

      {busy ? (
        <View accessibilityLiveRegion="polite" className="gap-2">
          <View className="flex-row items-center gap-2">
            <ActivityIndicator size="small" />
            <Text className="min-w-0 flex-1 text-sm text-foreground-muted">{statusLabel}</Text>
          </View>
          <View
            accessibilityRole="progressbar"
            accessibilityLabel={statusLabel}
            {...(fraction === null
              ? {}
              : { accessibilityValue: { min: 0, max: 100, now: Math.round(fraction * 100) } })}
            className="h-1.5 overflow-hidden rounded-full bg-subtle"
          >
            <View
              className="h-full rounded-full bg-primary"
              style={{ width: fraction === null ? "33%" : `${fraction * 100}%` }}
            />
          </View>
        </View>
      ) : null}

      <View className="gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityHint={blockedReason ?? preflight ?? undefined}
          disabled={!canSubmit}
          onPress={submit}
          className="h-12 items-center justify-center rounded-full bg-primary px-5 active:opacity-80 disabled:opacity-40"
        >
          <Text className="text-base font-ryco-bold text-primary-foreground">
            {busy
              ? statusLabel
              : run.retry !== null
                ? CONTINUE_ELSEWHERE_COPY.retry
                : CONTINUE_ELSEWHERE_COPY.submit}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={busy && !cancellable}
          onPress={() => (busy ? cancelContinueElsewhere(threadRef) : close())}
          className="h-12 items-center justify-center rounded-full bg-subtle px-5 active:opacity-70 disabled:opacity-40"
        >
          <Text className="text-base font-ryco-medium text-foreground">
            {CONTINUE_ELSEWHERE_COPY.cancel}
          </Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}
