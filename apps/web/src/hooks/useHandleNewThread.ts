import { pickableProjectGroups } from "@ryco/client-runtime/projectSettings/organization";
import { nodeMutationLeaseIsCurrent } from "@ryco/client-runtime/authorization/nodeMutationLease";
import { toastManager } from "../components/ui/toastManager";
import { resolveNewDraftModelSelection } from "@ryco/client-runtime/state/settings";
import { providerUsageExhaustion } from "@ryco/shared/providerUsageLimit";
import { getClientSettingsSnapshot } from "./clientSettingsStore";
import { readEnvironmentApi } from "../environmentApi";
import {
  unreachableNodeMessage,
  unreachableNodeReason,
  useOfflineEnvironmentIds,
} from "../environments/nodeReachability";
import { isElectron, isHostedHubMode } from "../env";
import { preloadRouteChunk } from "../lib/routeChunkPreload";
import {
  readNewDraftDefaults,
  sameSeededDraftDefaults,
  seededDraftDefaultsOf,
} from "./newDraftDefaults";
import { resolveNodeConfigSource } from "./nodeConfigSource";
import { useDeviceName } from "../deviceName";
import { scopedProjectKey, scopeProjectRef } from "@ryco/client-runtime/scoped";
import {
  DEFAULT_AGENT_TOKEN_MODE,
  DEFAULT_RUNTIME_MODE,
  type EffectiveProjectPreferences,
  type EnvironmentId,
  type ProjectId,
  type ScopedProjectRef,
  type ServerConfig,
  type ModelSelection,
  type RuntimeMode,
  type AgentTokenMode,
  type ThreadId,
} from "@ryco/contracts";
import { useParams, useRouter } from "@tanstack/react-router";
import { useCallback, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { excludeChatProjects, isChatProject } from "@ryco/shared/projectKind";
import {
  buildChatDraftTarget,
  isPendingChatDraft,
  resolveChatsAvailability,
  type DraftThreadEnvMode,
  type DraftThreadState,
  type DraftId,
  type DraftWorktreeSource,
  useComposerDraftStore,
} from "../composerDraftStore";
import { newDraftId, newProjectId, newThreadId } from "../lib/utils";
import { useNewThreadUsageFallbackStore } from "../newThreadUsageFallbackStore";
import { readEnvironmentServerConfig, useChatsAvailability } from "./useChatsAvailability";
import { orderItemsByPreferredIds } from "../components/Sidebar.logic";
import { deriveLogicalProjectKeyFromSettings, getProjectOrderKey } from "../logicalProject";
import { selectProjectsAcrossEnvironments, useStore } from "../store";
import { createThreadStructureSelectorByRef } from "../storeSelectors";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import { useProjectGroupingSettings } from "./useProjectGroupingSettings";
import { useDesktopWorkspaceState } from "../platform/desktopWorkspace";
import {
  resolveWorkspaceDefaultProjectRef,
  withDirectDesktopExecutionMachine,
} from "../platform/desktopWorkspaceTarget";
import {
  nodeIdForHostedEnvironment,
  readHostedNodeMutationLease,
  useHostedWorkspaceState,
  waitForHostedNodeMutationLease,
} from "../hostedHub/hostedConnectionCoordinator";
import { hostedWebConnectionScopes } from "../hostedHub/hostedConnectionScopes";
import { useHostedHubStore } from "../hostedHub/state";
import { readPrimaryEnvironmentDescriptor, usePrimaryEnvironmentId } from "../environments/primary";
import { errorMessage } from "~/lib/errorMessage";

/**
 * The usage fallback's decision and copy, loaded only when some account of the node is out of
 * usage; null otherwise or when the chunk fails to load (the draft then opens on its default).
 * Outside the hooks: the React Compiler cannot compile a dynamic import.
 */
function loadUsageFallbackFor(
  providers: ServerConfig["providers"],
): Promise<typeof import("@ryco/client-runtime/state/settings/usageFallback") | null> {
  const nowMs = Date.now();
  if (!providers.some((provider) => providerUsageExhaustion(provider, nowMs).exhausted)) {
    return Promise.resolve(null);
  }
  return import("@ryco/client-runtime/state/settings/usageFallback").catch(() => null);
}

function samePreferences(
  left: EffectiveProjectPreferences,
  right: EffectiveProjectPreferences | null,
): boolean {
  return right !== null && JSON.stringify(left) === JSON.stringify(right);
}

function orderedDraftProjects(
  projects: ReturnType<typeof selectProjectsAcrossEnvironments>,
  projectOrder: string[],
) {
  return pickableProjectGroups(
    orderItemsByPreferredIds({
      items: excludeChatProjects(projects),
      preferredIds: projectOrder,
      getId: getProjectOrderKey,
    }),
    (project) => [project],
  );
}

// Desktop directory presence can say "online" even without a connection.
// Check the API at click time, before reusing a draft or seeding its defaults.
function localFallbackFor(environmentId: EnvironmentId): EnvironmentId | null {
  if (!isElectron || isHostedHubMode() || readEnvironmentApi(environmentId)) return null;
  const local = readPrimaryEnvironmentDescriptor()?.environmentId;
  return local && local !== environmentId && readEnvironmentApi(local) ? local : null;
}

function warnLocalFallback(environmentId: EnvironmentId, projectName?: string) {
  toastManager.add({
    type: "warning",
    title: unreachableNodeReason(environmentId),
    description: projectName
      ? `Opening a draft in ${projectName} on this device instead.`
      : "Opening a chat on this device instead.",
  });
}

export interface NewThreadOptions {
  /** Only a general New thread action may choose a different project. */
  localFallback?: "same-project" | "default";
  modelSelection?: ModelSelection;
  branch?: string | null;
  worktreePath?: string | null;
  envMode?: DraftThreadEnvMode;
  /** The caller owns this stable identity across failed navigation attempts. */
  freshDraft?: {
    draftId: DraftId;
    threadId: ThreadId;
    prompt: string;
    modelSelection: ModelSelection;
    runtimeMode: RuntimeMode;
    tokenMode: AgentTokenMode;
    isCurrent: () => boolean;
  };
}

/** A task's draft (`components/tasks/taskDraft.ts`): its first message and its new worktree. */
export interface TaskChatDraftSeed {
  readonly taskId: string;
  readonly prompt: string;
  /** A pull request, issue or Jira item the worktree is created for. */
  readonly worktreeSource: DraftWorktreeSource | null;
  /** The branch the new worktree branches from; `null` for the default branch. */
  readonly baseBranch: string | null;
  readonly worktreeBranchName: string | null;
  /** Whether the worktree starts from the origin's copy of `baseBranch` (fetched first). */
  readonly fetchOrigin: boolean;
}

/** The task's draft that opened; `created` is false for its unsent draft reopened. */
export interface OpenedTaskChatDraft {
  readonly draftId: DraftId;
  readonly created: boolean;
}

function useNewThreadState() {
  const seededDrafts = useRef(
    new Map<
      DraftId,
      {
        composer: ReturnType<ReturnType<typeof useComposerDraftStore.getState>["getComposerDraft"]>;
        session: DraftThreadState | undefined;
      }
    >(),
  );
  const projects = useStore(useShallow((store) => selectProjectsAcrossEnvironments(store)));
  const projectGroupingSettings = useProjectGroupingSettings();
  const router = useRouter();
  const getCurrentRouteTarget = useCallback(() => {
    const currentRouteParams = router.state.matches[router.state.matches.length - 1]?.params ?? {};
    return resolveThreadRouteTarget(currentRouteParams);
  }, [router]);

  /**
   * Hosted nodes accept drafts only under a current mutation lease. Returns
   * null when no wait is needed, else whether a lease arrived. The wait holds
   * the node's demand, so a node without a live session connects for it: the
   * page a draft is started from does not route the node it is started on.
   */
  const pendingHostedLease = useCallback(
    (environmentId: EnvironmentId): Promise<boolean> | null => {
      if (nodeIdForHostedEnvironment(environmentId) === null) return null;
      if (readHostedNodeMutationLease(environmentId) !== null) return null;
      const release = hostedWebConnectionScopes.retain(environmentId, { type: "interactive" });
      return waitForHostedNodeMutationLease(environmentId)
        .then((lease) => lease !== null)
        .finally(release);
    },
    [],
  );

  /**
   * The shared tail of every fresh draft: read the owning node's defaults,
   * register the draft session, seed sticky and initial model state, and open
   * it. `register` decides what kind of draft it is (project or chat).
   */
  const createAndOpenDraft = useCallback(
    (input: {
      readonly environmentId: EnvironmentId;
      readonly draftId: DraftId;
      /** Project whose effective preferences apply; undefined reads the node defaults. */
      readonly preferencesProjectId: ProjectId | undefined;
      readonly explicitModelSelection: ModelSelection | undefined;
      /** Another creation won while the defaults RPC was in flight. */
      readonly superseded: () => boolean;
      readonly resume: () => Promise<void>;
      readonly register: (
        config: ServerConfig,
        effective: EffectiveProjectPreferences | null,
      ) => void;
      /** Writes the draft's content once, after its first seed (a later reseed leaves it alone). */
      readonly seedContent?: () => void;
      readonly failureTitle: string;
    }): Promise<void> =>
      (async () => {
        // The draft route's chunk downloads while the defaults are read.
        void preloadRouteChunk("/_chat/draft/$draftId");
        const hosted = nodeIdForHostedEnvironment(input.environmentId) !== null;
        const leaseBefore = hosted ? readHostedNodeMutationLease(input.environmentId) : null;
        const api = readEnvironmentApi(input.environmentId);
        // An offline node says so by name rather than as a missing API.
        if (!api) throw new Error(unreachableNodeMessage(input.environmentId));
        // Hosted targets trust only the scoped connection's live config for
        // the current socket attempt and hosted generation: the primary cache
        // can still contain the previous node's settings while switching
        // targets. Without a current one they read the config fresh. Every
        // other target's cached config is the live one its config stream keeps
        // current, so only the preferences read stays on the path to the draft.
        const { config, effective, fresh } = await readNewDraftDefaults({
          api,
          environmentId: input.environmentId,
          ...resolveNodeConfigSource(input.environmentId, {
            currentOnly: hosted || isHostedHubMode(),
          }),
          projectId: input.preferencesProjectId,
        });
        const leaseAfter = hosted ? readHostedNodeMutationLease(input.environmentId) : null;
        if (
          hosted &&
          (!leaseBefore ||
            !leaseAfter ||
            !nodeMutationLeaseIsCurrent(leaseBefore, input.environmentId, leaseAfter))
        )
          throw new Error("The workspace connection changed. Try creating the draft again.");
        // A background answer counts only while the hosted session that asked
        // is still the current one.
        const stillCurrent = () => {
          if (!hosted || !leaseAfter) return true;
          const leaseNow = readHostedNodeMutationLease(input.environmentId);
          return (
            leaseNow !== null &&
            nodeMutationLeaseIsCurrent(leaseAfter, input.environmentId, leaseNow)
          );
        };
        if (input.superseded()) return input.resume();
        const usageFallbackModule = await loadUsageFallbackFor(config.providers);
        if (!stillCurrent())
          throw new Error("The workspace connection changed. Try creating the draft again.");
        if (input.superseded()) return input.resume();
        const seed = (preferences: EffectiveProjectPreferences | null) => {
          input.register(config, preferences);
          const store = useComposerDraftStore.getState();
          store.applyStickyState(input.draftId);
          const initialModel = resolveNewDraftModelSelection({
            effective: preferences,
            explicit: input.explicitModelSelection,
            sticky: store,
            providers: config.providers,
          });
          // A default whose account is out of usage gives way to another account, or another
          // provider is offered (or switched to, per the node's setting); the composer says so.
          const stickyApplied = useComposerDraftStore.getState();
          const composerDraft = stickyApplied.getComposerDraft(input.draftId);
          const draftSession = stickyApplied.draftThreadsByThreadKey[input.draftId];
          const usageFallback =
            usageFallbackModule?.resolveNodeNewDraftUsageFallback({
              config,
              selection: initialModel,
              explicit: input.explicitModelSelection,
              sticky: store,
              favorites: getClientSettingsSnapshot().favorites,
              runtimeMode: composerDraft?.runtimeMode ?? draftSession?.runtimeMode,
              interactionMode: composerDraft?.interactionMode ?? draftSession?.interactionMode,
              nowMs: Date.now(),
            }) ?? null;
          useNewThreadUsageFallbackStore.getState().set(
            input.draftId,
            usageFallback && usageFallbackModule
              ? {
                  fallback: usageFallback,
                  copy: usageFallbackModule.describeNewDraftUsageFallback(
                    usageFallback,
                    config.providers,
                  ),
                }
              : null,
          );
          const openingModel =
            usageFallback?.action === "switched" ? usageFallback.to : initialModel;
          if (openingModel) store.setModelSelection(input.draftId, openingModel);
          const seeded = useComposerDraftStore.getState();
          return seededDraftDefaultsOf(
            seeded.getComposerDraft(input.draftId),
            seeded.draftThreadsByThreadKey[input.draftId],
          );
        };
        const seeded = seed(effective);
        input.seedContent?.();
        if (fresh) {
          // Opened with this session's last answer for the project. The node's
          // current one replaces it only if it differs and the seeded defaults
          // are still as seeded: a choice the user already made is never
          // overwritten, while typing or the composer mounting does not count.
          void fresh
            .then((current) => {
              if (current === null || samePreferences(current, effective) || !stillCurrent()) {
                return;
              }
              const state = useComposerDraftStore.getState();
              const now = seededDraftDefaultsOf(
                state.getComposerDraft(input.draftId),
                state.draftThreadsByThreadKey[input.draftId],
              );
              if (!sameSeededDraftDefaults(now, seeded)) return;
              seed(current);
            })
            .catch(() => undefined);
        }

        await router.navigate({
          to: "/draft/$draftId",
          params: { draftId: input.draftId },
        });
      })().catch((cause) => {
        toastManager.add({
          type: "error",
          title: input.failureTitle,
          description: errorMessage(cause, "Reconnect to this node and try again."),
        });
      }),
    [router],
  );

  const openProjectDraft = useCallback(
    (projectRef: ScopedProjectRef, options?: NewThreadOptions): Promise<void> => {
      // Retries recurse through this local: a self-referencing named function
      // expression makes the React Compiler skip the whole hook, which then
      // hands its callers a new handler on every render.
      const openNewThread = (
        projectRef: ScopedProjectRef,
        options?: NewThreadOptions,
      ): Promise<void> => {
        const leaseWait = pendingHostedLease(projectRef.environmentId);
        if (leaseWait) {
          return leaseWait.then((ready) => {
            if (!ready) {
              if (options?.freshDraft)
                throw new Error("The workspace is unavailable. Your selection draft is preserved.");
              return;
            }
            return openNewThread(projectRef, options);
          });
        }
        const {
          getDraftSessionByLogicalProjectKey,
          getDraftSession,
          getDraftThread,
          setDraftThreadContext,
          setLogicalProjectDraftThreadId,
        } = useComposerDraftStore.getState();
        const currentRouteTarget = getCurrentRouteTarget();
        const project = projects.find(
          (candidate) =>
            candidate.id === projectRef.projectId &&
            candidate.environmentId === projectRef.environmentId,
        );
        const logicalProjectKey = project
          ? deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings)
          : scopedProjectKey(projectRef);
        if (options?.freshDraft) {
          const fresh = options.freshDraft;
          if (!fresh.isCurrent())
            throw new Error("The source chat changed. Your selection draft was not sent.");
          const drafts = useComposerDraftStore.getState();
          const assertOwnership = () => {
            const state = useComposerDraftStore.getState();
            const previous = seededDrafts.current.get(fresh.draftId);
            if (
              state.draftThreadsByThreadKey[fresh.draftId] &&
              (!previous ||
                state.getComposerDraft(fresh.draftId) !== previous.composer ||
                state.draftThreadsByThreadKey[fresh.draftId] !== previous.session)
            ) {
              throw new Error(
                "The destination draft changed elsewhere. Both drafts are preserved; open the destination to continue.",
              );
            }
          };
          assertOwnership();
          drafts.createDetachedDraftSession(logicalProjectKey, projectRef, fresh.draftId, {
            threadId: fresh.threadId,
            branch: options.branch ?? null,
            worktreePath: options.worktreePath ?? null,
            envMode: options.envMode ?? "local",
            runtimeMode: fresh.runtimeMode,
            tokenMode: fresh.tokenMode,
          });
          drafts.setPrompt(fresh.draftId, fresh.prompt);
          drafts.setModelSelection(fresh.draftId, fresh.modelSelection);
          drafts.setRuntimeMode(fresh.draftId, fresh.runtimeMode);
          drafts.setTokenMode(fresh.draftId, fresh.tokenMode);
          drafts.setDraftThreadContext(fresh.draftId, {
            branch: options.branch ?? null,
            envMode: options.envMode ?? "local",
          });
          seededDrafts.current.clear();
          seededDrafts.current.set(fresh.draftId, {
            composer: drafts.getComposerDraft(fresh.draftId),
            session: useComposerDraftStore.getState().draftThreadsByThreadKey[fresh.draftId],
          });
          return (async () => {
            await router.navigate({ to: "/draft/$draftId", params: { draftId: fresh.draftId } });
            // The destination composer may initialize non-content defaults on mount.
            // Only user content changes cancel the already-authorized handoff here;
            // retries above still require ownership of the complete draft state.
            const current = useComposerDraftStore.getState().getComposerDraft(fresh.draftId);
            const seeded = seededDrafts.current.get(fresh.draftId)?.composer;
            if (
              current?.prompt !== fresh.prompt ||
              current?.images !== seeded?.images ||
              current?.terminalContexts !== seeded?.terminalContexts ||
              current?.sourceControlContexts !== seeded?.sourceControlContexts
            ) {
              throw new Error(
                "The destination draft changed. Send from the full composer to keep your edits.",
              );
            }
            const target = getCurrentRouteTarget();
            if (target?.kind !== "draft" || target.draftId !== fresh.draftId) {
              throw new Error("Navigation was cancelled. Your selection draft is preserved.");
            }
          })();
        }
        const hasBranchOption = options?.branch !== undefined;
        const hasWorktreePathOption = options?.worktreePath !== undefined;
        const hasEnvModeOption = options?.envMode !== undefined;
        const storedDraftThread = getDraftSessionByLogicalProjectKey(logicalProjectKey);
        const latestActiveDraftThread: DraftThreadState | null = currentRouteTarget
          ? currentRouteTarget.kind === "server"
            ? getDraftThread(currentRouteTarget.threadRef)
            : getDraftSession(currentRouteTarget.draftId)
          : null;
        if (storedDraftThread) {
          return (async () => {
            if (hasBranchOption || hasWorktreePathOption || hasEnvModeOption) {
              setDraftThreadContext(storedDraftThread.draftId, {
                ...(hasBranchOption ? { branch: options?.branch ?? null } : {}),
                ...(hasWorktreePathOption ? { worktreePath: options?.worktreePath ?? null } : {}),
                ...(hasEnvModeOption ? { envMode: options?.envMode } : {}),
              });
            }
            setLogicalProjectDraftThreadId(
              logicalProjectKey,
              projectRef,
              storedDraftThread.draftId,
              {
                threadId: storedDraftThread.threadId,
              },
            );
            if (
              currentRouteTarget?.kind === "draft" &&
              currentRouteTarget.draftId === storedDraftThread.draftId
            ) {
              return;
            }
            await router.navigate({
              to: "/draft/$draftId",
              params: { draftId: storedDraftThread.draftId },
            });
          })();
        }

        if (
          latestActiveDraftThread &&
          currentRouteTarget?.kind === "draft" &&
          latestActiveDraftThread.logicalProjectKey === logicalProjectKey &&
          latestActiveDraftThread.promotedTo == null &&
          // A task's draft stays the task's: a new thread gets a draft of its own.
          !latestActiveDraftThread.localTaskId
        ) {
          if (hasBranchOption || hasWorktreePathOption || hasEnvModeOption) {
            setDraftThreadContext(currentRouteTarget.draftId, {
              ...(hasBranchOption ? { branch: options?.branch ?? null } : {}),
              ...(hasWorktreePathOption ? { worktreePath: options?.worktreePath ?? null } : {}),
              ...(hasEnvModeOption ? { envMode: options?.envMode } : {}),
            });
          }
          setLogicalProjectDraftThreadId(
            logicalProjectKey,
            projectRef,
            currentRouteTarget.draftId,
            {
              threadId: latestActiveDraftThread.threadId,
              createdAt: latestActiveDraftThread.createdAt,
              runtimeMode: latestActiveDraftThread.runtimeMode,
              interactionMode: latestActiveDraftThread.interactionMode,
              tokenMode: latestActiveDraftThread.tokenMode ?? DEFAULT_AGENT_TOKEN_MODE,
              ...(hasBranchOption ? { branch: options?.branch ?? null } : {}),
              ...(hasWorktreePathOption ? { worktreePath: options?.worktreePath ?? null } : {}),
              ...(hasEnvModeOption ? { envMode: options?.envMode } : {}),
            },
          );
          return Promise.resolve();
        }

        const draftId = newDraftId();
        const threadId = newThreadId();
        const createdAt = new Date().toISOString();
        return createAndOpenDraft({
          environmentId: projectRef.environmentId,
          draftId,
          preferencesProjectId: projectRef.projectId,
          explicitModelSelection: options?.modelSelection,
          superseded: () => getDraftSessionByLogicalProjectKey(logicalProjectKey) !== null,
          resume: () => openNewThread(projectRef, options),
          register: (config, effective) =>
            setLogicalProjectDraftThreadId(logicalProjectKey, projectRef, draftId, {
              threadId,
              createdAt,
              branch: options?.branch ?? null,
              worktreePath: options?.worktreePath ?? null,
              envMode:
                options?.envMode ??
                effective?.defaultThreadEnvMode.value ??
                config.settings.defaultThreadEnvMode,
              runtimeMode: DEFAULT_RUNTIME_MODE,
              tokenMode: config.settings.defaultAgentTokenMode,
            }),
          failureTitle: "Could not create a draft",
        });
      };
      return openNewThread(projectRef, options);
    },
    [
      createAndOpenDraft,
      getCurrentRouteTarget,
      pendingHostedLease,
      projectGroupingSettings,
      router,
      projects,
    ],
  );

  /**
   * Opens a "No project" chat draft on an environment: the environment's
   * unsent chat draft when there is one, else a fresh one with a
   * client-generated project id that the first send asks the server to create.
   */
  const handleNewChat = useCallback(
    (environmentId: EnvironmentId, options?: { localFallback?: boolean }): Promise<void> => {
      const openNewChat = (environmentId: EnvironmentId): Promise<void> => {
        const leaseWait = pendingHostedLease(environmentId);
        if (leaseWait) {
          return leaseWait.then((ready) => (ready ? openNewChat(environmentId) : undefined));
        }
        const existing = useComposerDraftStore.getState().getPendingChatDraftSession(environmentId);
        if (existing) {
          const currentRouteTarget = getCurrentRouteTarget();
          if (
            currentRouteTarget?.kind === "draft" &&
            currentRouteTarget.draftId === existing.draftId
          )
            return Promise.resolve();
          return router
            .navigate({ to: "/draft/$draftId", params: { draftId: existing.draftId } })
            .then(() => undefined);
        }
        const draftId = newDraftId();
        const threadId = newThreadId();
        const target = buildChatDraftTarget(environmentId, newProjectId());
        const createdAt = new Date().toISOString();
        return createAndOpenDraft({
          environmentId,
          draftId,
          // The chat project does not exist yet; the node's defaults apply.
          preferencesProjectId: undefined,
          explicitModelSelection: undefined,
          superseded: () =>
            useComposerDraftStore.getState().getPendingChatDraftSession(environmentId) !== null,
          resume: () => openNewChat(environmentId),
          register: (config) => {
            const availability = resolveChatsAvailability(config);
            if (!availability.available) throw new Error(availability.message);
            useComposerDraftStore
              .getState()
              .setLogicalProjectDraftThreadId(
                target.logicalProjectKey,
                target.projectRef,
                draftId,
                {
                  threadId,
                  createdAt,
                  envMode: "local",
                  runtimeMode: DEFAULT_RUNTIME_MODE,
                  tokenMode: config.settings.defaultAgentTokenMode,
                  pendingChat: true,
                },
              );
          },
          failureTitle: "Could not start a chat",
        });
      };
      const local = options?.localFallback && localFallbackFor(environmentId);
      if (local && resolveChatsAvailability(readEnvironmentServerConfig(local)).available) {
        warnLocalFallback(environmentId);
        return openNewChat(local);
      }
      return openNewChat(environmentId);
    },
    [createAndOpenDraft, getCurrentRouteTarget, pendingHostedLease, router],
  );

  const handleNewThread = useCallback(
    (ref: ScopedProjectRef, options?: NewThreadOptions): Promise<void> => {
      const local =
        options?.localFallback && !options.freshDraft && localFallbackFor(ref.environmentId);
      if (!local) return openProjectDraft(ref, options);

      const requested = projects.find(
        (project) => project.environmentId === ref.environmentId && project.id === ref.projectId,
      );
      const key =
        requested && deriveLogicalProjectKeyFromSettings(requested, projectGroupingSettings);
      const candidates = orderedDraftProjects(
        projects.filter((project) => project.environmentId === local),
        useUiStateStore.getState().projectOrder,
      );
      const target =
        candidates.find(
          (project) =>
            deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings) === key,
        ) ?? (options.localFallback === "default" ? candidates[0] : undefined);
      if (target) {
        warnLocalFallback(ref.environmentId, target.name);
        // Branches, worktrees and model selections belong to the unavailable node.
        return openProjectDraft(scopeProjectRef(local, target.id));
      }
      if (
        options.localFallback === "default" &&
        resolveChatsAvailability(readEnvironmentServerConfig(local)).available
      ) {
        warnLocalFallback(ref.environmentId);
        return handleNewChat(local);
      }
      return openProjectDraft(ref, options);
    },
    [handleNewChat, openProjectDraft, projectGroupingSettings, projects],
  );

  /**
   * Opens the draft that starts a chat for a task: the task's unsent draft in
   * the project when there is one, else a fresh draft beside the project's own
   * (which stays untouched) with the task's message and worktree, seeded with
   * the project's defaults like any new thread. The draft keeps the task, so
   * its first message starts the task's chat. `null` when no draft opened.
   */
  const handleNewTaskChat = useCallback(
    (
      projectRef: ScopedProjectRef,
      seed: TaskChatDraftSeed,
    ): Promise<OpenedTaskChatDraft | null> => {
      const taskDraftOf = (environmentId: EnvironmentId) =>
        useComposerDraftStore
          .getState()
          .getLocalTaskDraftSession(environmentId, seed.taskId, projectRef.projectId);
      const openTaskChat = (): Promise<OpenedTaskChatDraft | null> => {
        const leaseWait = pendingHostedLease(projectRef.environmentId);
        if (leaseWait) return leaseWait.then((ready) => (ready ? openTaskChat() : null));
        const existing = taskDraftOf(projectRef.environmentId);
        if (existing) {
          const opened = { draftId: existing.draftId, created: false };
          const currentRouteTarget = getCurrentRouteTarget();
          if (
            currentRouteTarget?.kind === "draft" &&
            currentRouteTarget.draftId === existing.draftId
          )
            return Promise.resolve(opened);
          return router
            .navigate({ to: "/draft/$draftId", params: { draftId: existing.draftId } })
            .then(() => opened);
        }
        const project = projects.find(
          (candidate) =>
            candidate.id === projectRef.projectId &&
            candidate.environmentId === projectRef.environmentId,
        );
        const logicalProjectKey = project
          ? deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings)
          : scopedProjectKey(projectRef);
        const draftId = newDraftId();
        const threadId = newThreadId();
        const createdAt = new Date().toISOString();
        let created = false;
        return createAndOpenDraft({
          environmentId: projectRef.environmentId,
          draftId,
          preferencesProjectId: projectRef.projectId,
          explicitModelSelection: undefined,
          superseded: () => taskDraftOf(projectRef.environmentId) !== null,
          resume: () => openTaskChat().then(() => undefined),
          register: (config) => {
            const drafts = useComposerDraftStore.getState();
            drafts.createDetachedDraftSession(logicalProjectKey, projectRef, draftId, {
              threadId,
              createdAt,
              branch: seed.baseBranch,
              worktreePath: null,
              envMode: "worktree",
              runtimeMode: DEFAULT_RUNTIME_MODE,
              tokenMode: config.settings.defaultAgentTokenMode,
              localTaskId: seed.taskId,
            });
            drafts.setDraftThreadContext(draftId, {
              worktreeSource: seed.worktreeSource,
              worktreeBranchName: seed.worktreeBranchName,
              fetchOrigin: seed.fetchOrigin,
            });
          },
          seedContent: () => {
            useComposerDraftStore.getState().setPrompt(draftId, seed.prompt);
            created = true;
          },
          failureTitle: "Could not open the task’s draft",
        }).then(() => {
          if (created) return { draftId, created };
          // Another start of the task opened its draft meanwhile (or this one failed).
          const draft = taskDraftOf(projectRef.environmentId);
          return draft ? { draftId: draft.draftId, created: false } : null;
        });
      };
      return openTaskChat();
    },
    [
      createAndOpenDraft,
      getCurrentRouteTarget,
      pendingHostedLease,
      projectGroupingSettings,
      projects,
      router,
    ],
  );
  return { handleNewThread, handleNewChat, handleNewTaskChat };
}

export function useNewThreadHandler() {
  const { handleNewThread, handleNewChat, handleNewTaskChat } = useNewThreadState();

  return {
    handleNewThread,
    handleNewChat,
    handleNewTaskChat,
  };
}

export function useHandleNewThread() {
  const projectOrder = useUiStateStore((store) => store.projectOrder);
  const projectGroupingSettings = useProjectGroupingSettings();
  const routeTarget = useParams({
    strict: false,
    select: (params) => resolveThreadRouteTarget(params),
  });
  const routeThreadRef = routeTarget?.kind === "server" ? routeTarget.threadRef : null;
  const activeThread = useStore(
    useMemo(() => createThreadStructureSelectorByRef(routeThreadRef), [routeThreadRef]),
  );
  const getDraftThread = useComposerDraftStore((store) => store.getDraftThread);
  const activeDraftThread = useComposerDraftStore(() =>
    routeTarget
      ? routeTarget.kind === "server"
        ? getDraftThread(routeTarget.threadRef)
        : useComposerDraftStore.getState().getDraftSession(routeTarget.draftId)
      : null,
  );
  const projects = useStore(useShallow((store) => selectProjectsAcrossEnvironments(store)));
  const offlineEnvironmentIds = useOfflineEnvironmentIds();
  const orderedProjects = useMemo(() => {
    // A chat or an archived project is never the default target of "new thread";
    // a pinned one leads.
    const ordered = orderedDraftProjects(projects, projectOrder);
    // A node that is offline cannot take a draft: the default is a project on
    // a node that can, unless every node is offline.
    const reachable = ordered.filter(
      (project) => !offlineEnvironmentIds.has(project.environmentId),
    );
    return reachable.length > 0 ? reachable : ordered;
  }, [offlineEnvironmentIds, projectOrder, projects]);
  const { handleNewThread, handleNewChat } = useNewThreadState();
  const primaryDeviceName = useDeviceName();
  const desktopWorkspace = useDesktopWorkspaceState();
  const hostedWorkspace = useHostedWorkspaceState();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const selectedHostedEnvironmentId = useHostedHubStore(
    (state) => state.selectedNode?.environmentId ?? null,
  );
  const workspace = useMemo(
    () =>
      hostedWorkspace.status === "signed-out"
        ? {
            machines: withDirectDesktopExecutionMachine({
              machines: desktopWorkspace.machines,
              ready: desktopWorkspace.status === "ready",
              primaryEnvironmentId,
              localHubEnvironmentId: desktopWorkspace.localEnvironmentId,
              primaryLabel: primaryDeviceName,
            }),
            ready: desktopWorkspace.status === "ready",
            localEnvironmentId: primaryEnvironmentId,
          }
        : {
            machines: hostedWorkspace.machines.map((machine) => ({
              ...machine,
              online: machine.presence.online,
            })),
            ready: hostedWorkspace.status === "ready",
            localEnvironmentId: null,
          },
    [desktopWorkspace, hostedWorkspace, primaryEnvironmentId, primaryDeviceName],
  );
  const defaultProjectRef = useMemo(
    () =>
      resolveWorkspaceDefaultProjectRef({
        orderedProjects,
        ...workspace,
        logicalKey: (project) =>
          deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings),
        ...(hostedWorkspace.status === "signed-out"
          ? {}
          : { preferredEnvironmentId: selectedHostedEnvironmentId }),
      }),
    [
      hostedWorkspace.status,
      orderedProjects,
      projectGroupingSettings,
      selectedHostedEnvironmentId,
      workspace,
    ],
  );

  const actionActiveThread =
    selectedHostedEnvironmentId !== null &&
    activeThread?.environmentId !== selectedHostedEnvironmentId
      ? undefined
      : activeThread;
  const actionActiveDraftThread =
    selectedHostedEnvironmentId !== null &&
    activeDraftThread?.environmentId !== selectedHostedEnvironmentId
      ? null
      : activeDraftThread;
  // "No project" context: an unsent chat draft or a thread inside a chat project.
  const activeContextProjectRef = actionActiveThread ?? actionActiveDraftThread ?? null;
  const activeContextIsChat =
    isPendingChatDraft(actionActiveDraftThread) ||
    (activeContextProjectRef !== null &&
      isChatProject(
        projects.find(
          (project) =>
            project.id === activeContextProjectRef.projectId &&
            project.environmentId === activeContextProjectRef.environmentId,
        ),
      ));
  // An active thread on an offline node is no place to start the next one.
  const activeContextOffline =
    activeContextProjectRef !== null &&
    offlineEnvironmentIds.has(activeContextProjectRef.environmentId);
  // Chats start where the user already is, else on the default project's node.
  const chatEnvironmentId =
    (activeContextOffline ? null : activeContextProjectRef?.environmentId) ??
    defaultProjectRef?.environmentId ??
    selectedHostedEnvironmentId ??
    primaryEnvironmentId;
  const chatsAvailability = useChatsAvailability(chatEnvironmentId);
  const chatTarget = useMemo(
    () =>
      chatEnvironmentId && chatsAvailability.available
        ? { environmentId: chatEnvironmentId }
        : null,
    [chatEnvironmentId, chatsAvailability.available],
  );

  return {
    activeDraftThread: actionActiveDraftThread,
    activeThread: actionActiveThread,
    activeContextIsChat,
    activeContextOffline,
    defaultProjectRef,
    handleNewThread,
    handleNewChat,
    /** Where "No project" chats start right now; null hides every chat entry point. */
    chatTarget,
    chatsAvailability,
    routeThreadRef,
  };
}
