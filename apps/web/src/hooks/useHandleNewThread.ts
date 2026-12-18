import { orderedDraftProjects } from "./newDraftProjects";
import { nodeMutationLeaseIsCurrent } from "@ryco/client-runtime/authorization/nodeMutationLease";
import { toastManager } from "../components/ui/toastManager";
import { resolveNewDraftModelSelection } from "@ryco/client-runtime/state/settings";
import { providerUsageExhaustion } from "@ryco/shared/providerUsageLimit";
import { getClientSettingsSnapshot } from "./clientSettingsStore";
import { readEnvironmentApi } from "../environmentApi";
import { useOfflineEnvironmentIds } from "../environments/nodeReachability";
import { isElectron, isHostedHubMode } from "../env";
import { preloadRouteChunk } from "../lib/routeChunkPreload";
import {
  readNewDraftDefaults,
  sameSeededDraftDefaults,
  seededDraftDefaultsOf,
} from "./newDraftDefaults";
import { resolveNodeConfigSource } from "./nodeConfigSource";
import { useDeviceName } from "../deviceName";
import { scopedProjectKey } from "@ryco/client-runtime/scoped";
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
import { isChatProject } from "@ryco/shared/projectKind";
import {
  buildChatDraftTarget,
  isPendingChatDraft,
  resolveChatsAvailability,
  type DraftThreadEnvMode,
  type DraftThreadState,
  type DraftId,
  useComposerDraftStore,
} from "../composerDraftStore";
import { newDraftId, newProjectId, newThreadId } from "../lib/utils";
import { useNewThreadUsageFallbackStore } from "../newThreadUsageFallbackStore";
import { useChatsAvailability } from "./useChatsAvailability";
import { deriveLogicalProjectKeyFromSettings } from "../logicalProject";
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
import { usePrimaryEnvironmentId } from "../environments/primary";
import { errorMessage } from "~/lib/errorMessage";
import { isTransportConnectionErrorMessage } from "@ryco/client-runtime/errors";
import { draftNodeUnavailable } from "./draftNodeConnection";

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

// Keep recovery off the normal thread load path and the dynamic import outside React Compiler.
function loadUnavailableDraftNode() {
  return import("./unavailableDraftNode").catch(() => null);
}

/** Desktop drafts may open on another node; hosted ones stay with the node their lease names. */
function canFallBack(): boolean {
  return isElectron && !isHostedHubMode();
}

/**
 * Opens the draft somewhere else after `failure` stopped it on its node. Resolves whether it did;
 * the caller shows the original error when it did not.
 */
type DraftConnectionRecovery = (failure: string) => Promise<boolean>;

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

export function useDraftCreation() {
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
      /** A connection failure tries this before it is shown as the draft's error. */
      readonly recover?: DraftConnectionRecovery;
    }): Promise<void> =>
      (async () => {
        // The draft route's chunk downloads while the defaults are read.
        void preloadRouteChunk("/_chat/draft/$draftId");
        const hosted = nodeIdForHostedEnvironment(input.environmentId) !== null;
        const leaseBefore = hosted ? readHostedNodeMutationLease(input.environmentId) : null;
        const api = readEnvironmentApi(input.environmentId);
        // An offline node says so by name rather than as a missing API.
        if (!api) {
          const recovery = await loadUnavailableDraftNode();
          throw new Error(
            recovery?.unreachableNodeMessage(input.environmentId) ??
              "This device is not connected.",
          );
        }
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
      })().catch(async (cause) => {
        const description = errorMessage(cause, "Reconnect to this node and try again.");
        // A node whose relay or socket fails (4401 "Relay unavailable") must not leave the user
        // without a draft: another node takes it, and the warning carries this error.
        const recovered =
          input.recover !== undefined &&
          isTransportConnectionErrorMessage(description) &&
          (await input.recover(description).catch(() => false));
        if (recovered) return;
        toastManager.add({ type: "error", title: input.failureTitle, description });
      }),
    [router],
  );

  return {
    createAndOpenDraft,
    getCurrentRouteTarget,
    pendingHostedLease,
    projectGroupingSettings,
    projects,
    router,
  };
}

function useNewThreadState() {
  const {
    createAndOpenDraft,
    getCurrentRouteTarget,
    pendingHostedLease,
    projectGroupingSettings,
    projects,
    router,
  } = useDraftCreation();
  const seededDrafts = useRef(
    new Map<
      DraftId,
      {
        composer: ReturnType<ReturnType<typeof useComposerDraftStore.getState>["getComposerDraft"]>;
        session: DraftThreadState | undefined;
      }
    >(),
  );
  const openProjectDraft = useCallback(
    (
      projectRef: ScopedProjectRef,
      options?: NewThreadOptions,
      recover?: DraftConnectionRecovery,
    ): Promise<void> => {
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
          ...(recover ? { recover } : {}),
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
      const openNewChat = (
        environmentId: EnvironmentId,
        recover?: DraftConnectionRecovery,
      ): Promise<void> => {
        const leaseWait = pendingHostedLease(environmentId);
        if (leaseWait) {
          return leaseWait.then((ready) =>
            ready ? openNewChat(environmentId, recover) : undefined,
          );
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
          resume: () => openNewChat(environmentId, recover),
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
          ...(recover ? { recover } : {}),
        });
      };
      if (!options?.localFallback || !canFallBack()) return openNewChat(environmentId);
      if (draftNodeUnavailable(environmentId)) {
        return loadUnavailableDraftNode().then((recovery) =>
          openNewChat(recovery?.localChatFallback(environmentId) ?? environmentId),
        );
      }
      // The second attempt has no recovery of its own: one failure there is shown as is.
      return openNewChat(environmentId, (failure) =>
        loadUnavailableDraftNode().then((recovery) => {
          const target = recovery?.localChatFallback(environmentId, failure);
          return target ? openNewChat(target).then(() => true) : false;
        }),
      );
    },
    [createAndOpenDraft, getCurrentRouteTarget, pendingHostedLease, router],
  );

  const handleNewThread = useCallback(
    (ref: ScopedProjectRef, options?: NewThreadOptions): Promise<void> => {
      // A selection handed to a draft belongs to this node and never moves.
      if (options?.freshDraft || !canFallBack()) return openProjectDraft(ref, options);
      // Without a choice of its own, a caller keeps its project and only changes the node.
      const fallback = options?.localFallback ?? "same-project";
      const fallbackTarget = (failure?: string) =>
        loadUnavailableDraftNode().then(
          (recovery) =>
            recovery?.localThreadFallback(ref, fallback, projectGroupingSettings, failure) ?? null,
        );
      // Branches, worktrees and model selections belong to the unavailable node.
      const openFallback = (target: ScopedProjectRef | { environmentId: EnvironmentId }) =>
        "projectId" in target ? openProjectDraft(target) : handleNewChat(target.environmentId);
      if (draftNodeUnavailable(ref.environmentId)) {
        return fallbackTarget().then((target) =>
          target ? openFallback(target) : openProjectDraft(ref, options),
        );
      }
      // The second attempt has no recovery of its own: one failure there is shown as is.
      return openProjectDraft(ref, options, (failure) =>
        fallbackTarget(failure).then((target) =>
          target ? openFallback(target).then(() => true) : false,
        ),
      );
    },
    [handleNewChat, openProjectDraft, projectGroupingSettings],
  );

  return { handleNewThread, handleNewChat };
}

export function useNewThreadHandler() {
  const { handleNewThread, handleNewChat } = useNewThreadState();

  return {
    handleNewThread,
    handleNewChat,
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
