import { canReadSavedReviews } from "./desktopReviewAccess.ts";
import type {
  DesktopThreadContentProjectionMap,
  DesktopWorkspaceScopeProjection,
  DesktopWorkspaceStateProjection,
  DesktopWorkspaceStatePush,
  DesktopWorkspaceStateSummary,
} from "@ryco/contracts";
import { EnvironmentId, ThreadId } from "@ryco/contracts";
import { PROJECT_COPY_ID_PATTERN } from "@ryco/client-runtime/state/nodes";
import { decodeCachedEnvironmentContent } from "@ryco/client-runtime/state/threads/threadContentCachePolicy";
import {
  isWorkspaceMetadataSnapshot,
  type WorkspaceConnectionScope,
  type WorkspaceMetadataSnapshot,
} from "@ryco/client-runtime/state/workspace";

import type { DesktopThreadContentCache } from "./desktopThreadContentCache.ts";
import type {
  DesktopWorkspaceClient,
  DesktopWorkspaceClientSnapshot,
} from "./desktopWorkspaceClient.ts";
export { DESKTOP_WORKSPACE_IPC } from "./desktopWorkspaceChannels.ts";

const BOUNDED_TEXT = 2_048;

function boundedText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= BOUNDED_TEXT;
}

function environmentId(value: unknown): EnvironmentId {
  if (!boundedText(value)) throw new Error("Desktop workspace environment is invalid.");
  return EnvironmentId.make(value);
}

function leaseId(value: unknown): string {
  if (!boundedText(value) || !/^desktop-workspace-[A-Za-z0-9_-]+$/u.test(value)) {
    throw new Error("Desktop workspace lease is invalid.");
  }
  return value;
}

function opaqueHandle(value: unknown): string {
  if (!boundedText(value) || !/^[A-Za-z0-9_-]{16,128}$/u.test(value)) {
    throw new Error("Desktop workspace operation handle is invalid.");
  }
  return value;
}

function parseScope(value: unknown): WorkspaceConnectionScope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Desktop workspace scope is invalid.");
  }
  const scope = value as Partial<DesktopWorkspaceScopeProjection>;
  switch (scope.type) {
    case "interactive":
      return { type: scope.type };
    case "thread-detail":
      if (!boundedText(scope.threadId)) throw new Error("Desktop workspace scope is invalid.");
      return { type: scope.type, threadId: ThreadId.make(scope.threadId) };
    case "vcs-status":
      if (!boundedText(scope.cwd)) throw new Error("Desktop workspace scope is invalid.");
      return { type: scope.type, cwd: scope.cwd };
    case "provider-status":
      if (scope.instanceId !== undefined && !boundedText(scope.instanceId)) {
        throw new Error("Desktop workspace scope is invalid.");
      }
      return scope.instanceId === undefined
        ? { type: scope.type }
        : { type: scope.type, instanceId: scope.instanceId };
    case "project-copy":
      if (typeof scope.copyId !== "string" || !PROJECT_COPY_ID_PATTERN.test(scope.copyId)) {
        throw new Error("Desktop workspace scope is invalid.");
      }
      return { type: scope.type, copyId: scope.copyId };
    default:
      throw new Error("Desktop workspace scope is invalid.");
  }
}

export function projectDesktopWorkspaceSummary(
  state: DesktopWorkspaceClientSnapshot,
): DesktopWorkspaceStateSummary {
  return {
    status: state.status,
    ...(state.sessionKnown ? { sessionKnown: true as const } : {}),
    accountId: state.accountId,
    localEnvironmentId: state.localEnvironmentId,
    machines: state.catalog.map((machine) => ({
      environmentId: machine.environmentId,
      nodeId: machine.nodeId,
      label: machine.label,
      ...(machine.platform.os === "unknown" ? {} : { platformOs: machine.platform.os }),
      online: machine.presence.online,
      ...(state.offHubEnvironmentIds.includes(machine.environmentId)
        ? { offHub: true as const }
        : {}),
      nativeTrust: machine.nativeTrust,
      connectionState: machine.connectionState,
      canReadMetadata: machine.canReadMetadata,
      canRename: machine.effectiveRole === "owner" && machine.canReadMetadata,
      canReadSavedReviews: canReadSavedReviews(machine),
      canConnect: machine.canConnect,
      canMutate: machine.canMutate,
      effectiveRole: machine.canConnect ? machine.effectiveRole : null,
      ...(machine.capabilities.threadSettlement !== undefined
        ? { threadSettlementSupported: machine.capabilities.threadSettlement }
        : {}),
      accessReasons: machine.accessReasons,
    })),
    queuedEnvironmentIds: state.queuedEnvironmentIds,
    activeConnectionCount: state.demand.connections.filter((entry) => entry.connected).length,
    ...(state.accountE2ee === null ? {} : { accountE2ee: state.accountE2ee }),
  };
}

/** The complete state, for a renderer that holds none (first load or reload). */
export function projectDesktopWorkspaceFullState(
  state: DesktopWorkspaceClientSnapshot,
): DesktopWorkspaceStateProjection {
  return { ...projectDesktopWorkspaceSummary(state), snapshots: state.snapshots };
}

/**
 * The state as pushed to the renderer: its snapshots only when they changed
 * since the previous publication.
 */
export function projectDesktopWorkspaceState(
  state: DesktopWorkspaceClientSnapshot,
): DesktopWorkspaceStatePush {
  return state.snapshotsUnchanged === true
    ? projectDesktopWorkspaceSummary(state)
    : projectDesktopWorkspaceFullState(state);
}

/** What the handlers need of the Desktop thread content cache. */
export type DesktopWorkspaceThreadContent = Pick<
  DesktopThreadContentCache,
  | "isEnabled"
  | "setEnabled"
  | "load"
  | "publish"
  | "publishChanges"
  | "publishTasks"
  | "loadTasks"
  | "loadReviews"
  | "editReview"
>;

/** The most thread ids a change may list; the cache keeps far fewer. */
const THREAD_CONTENT_CHANGES_MAX_ORDER = 1_024;

/** For a workspace client without a content cache: nothing is kept, and the setting reads off. */
const NO_THREAD_CONTENT: DesktopWorkspaceThreadContent = {
  isEnabled: async () => false,
  setEnabled: async () => undefined,
  load: async () => ({}),
  publish: async () => undefined,
  publishChanges: async () => false,
  publishTasks: async () => false,
  loadTasks: async () => null,
  loadReviews: async () => [],
  editReview: async () => false,
};

/**
 * Thread content is kept and served only for the signed-in account's machines
 * whose metadata may be shown, the same eligibility as their snapshots.
 */
function threadContentScope(state: DesktopWorkspaceClientSnapshot, environment: EnvironmentId) {
  if (state.status !== "ready" || state.accountId === null) return null;
  const eligible = state.catalog.some(
    (machine) =>
      machine.environmentId === environment &&
      machine.canReadMetadata &&
      machine.cacheDisposition === "available",
  );
  return eligible ? { accountId: state.accountId, environmentId: environment } : null;
}

function reviewScope(
  state: DesktopWorkspaceClientSnapshot,
  id: EnvironmentId,
  expectedAccount: unknown,
  expectedNode: unknown,
) {
  const scope = threadContentScope(state, id);
  const machine = state.catalog.find((entry) => entry.environmentId === id);
  if (
    !scope ||
    scope.accountId !== expectedAccount ||
    !machine?.nodeId ||
    machine.nodeId !== expectedNode ||
    !canReadSavedReviews(machine)
  )
    return null;
  return { ...scope, nodeId: machine.nodeId };
}

/**
 * Replies to invoked commands carry no snapshot bodies: the renderer learns of
 * changed snapshots from the pushed state and reads the full state with `getState`.
 */
export function createDesktopWorkspaceIpcHandlers(
  client: DesktopWorkspaceClient,
  threadContent: DesktopWorkspaceThreadContent = NO_THREAD_CONTENT,
) {
  return {
    getState: async () => projectDesktopWorkspaceFullState(client.snapshot()),
    refreshCatalog: async () => projectDesktopWorkspaceSummary(await client.refreshCatalog()),
    renameDevice: async (raw: unknown) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        throw new Error("Device name request is invalid.");
      const input = raw as { readonly environmentId?: unknown; readonly label?: unknown };
      if (typeof input.label !== "string" || !input.label.trim() || input.label.trim().length > 100)
        throw new Error("Use a device name of 1–100 characters.");
      return projectDesktopWorkspaceSummary(
        await client.renameDevice(environmentId(input.environmentId), input.label.trim()),
      );
    },
    publishSnapshot: async (raw: unknown) => {
      if (!isWorkspaceMetadataSnapshot(raw)) {
        throw new Error("Desktop workspace metadata snapshot is invalid.");
      }
      return projectDesktopWorkspaceSummary(
        await client.acceptWorkspaceSnapshot(raw as WorkspaceMetadataSnapshot),
      );
    },
    retainScope: async (raw: unknown) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new Error("Desktop workspace demand is invalid.");
      }
      const input = raw as { readonly environmentId?: unknown; readonly scope?: unknown };
      const retained = await client.retainScope({
        environmentId: environmentId(input.environmentId),
        scope: parseScope(input.scope),
      });
      return {
        leaseId: retained.leaseId,
        state: projectDesktopWorkspaceSummary(retained.snapshot),
      };
    },
    renewScope: async (raw: unknown, reply?: unknown) => {
      const state = await client.renewScope(leaseId(raw));
      return reply === "ack" ? null : projectDesktopWorkspaceSummary(state);
    },
    releaseScope: async (raw: unknown) =>
      projectDesktopWorkspaceSummary(await client.releaseScope(leaseId(raw))),
    setBackgrounded: async (raw: unknown) => {
      if (typeof raw !== "boolean") throw new Error("Desktop workspace lifecycle is invalid.");
      return projectDesktopWorkspaceSummary(await client.setBackgrounded(raw));
    },
    purgeCache: async (raw?: unknown) =>
      projectDesktopWorkspaceSummary(
        await client.purgeCache(raw === undefined ? undefined : environmentId(raw)),
      ),
    beginVerification: async (raw: unknown) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new Error("Desktop workspace verification is invalid.");
      }
      const input = raw as { readonly nodeId?: unknown; readonly environmentId?: unknown };
      if (!boundedText(input.nodeId)) {
        throw new Error("Desktop workspace verification is invalid.");
      }
      return client.beginVerification({
        nodeId: input.nodeId,
        environmentId: environmentId(input.environmentId),
      });
    },
    publishThreadContent: async (rawEnvironmentId: unknown, raw: unknown) => {
      const environment = environmentId(rawEnvironmentId);
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new Error("Desktop thread content is invalid.");
      }
      const scope = threadContentScope(client.snapshot(), environment);
      // The cache bounds what it is handed to the shared policy: thread count and record size.
      if (scope !== null) await threadContent.publish(scope, raw);
    },
    publishThreadContentChanges: async (rawEnvironmentId: unknown, raw: unknown) => {
      const environment = environmentId(rawEnvironmentId);
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new Error("Desktop thread content is invalid.");
      }
      const input = raw as { readonly order?: unknown; readonly changed?: unknown };
      if (
        !Array.isArray(input.order) ||
        input.order.length > THREAD_CONTENT_CHANGES_MAX_ORDER ||
        !input.order.every((threadId) => boundedText(threadId)) ||
        new Set(input.order).size !== input.order.length ||
        typeof input.changed !== "object" ||
        input.changed === null ||
        Array.isArray(input.changed)
      ) {
        throw new Error("Desktop thread content is invalid.");
      }
      const scope = threadContentScope(client.snapshot(), environment);
      if (scope === null) return false;
      // The cache bounds what it is handed to the shared policy: thread count and record size.
      return threadContent.publishChanges(scope, {
        order: input.order as ReadonlyArray<string>,
        changed: input.changed,
      });
    },
    getThreadContent: async (
      rawEnvironmentId: unknown,
    ): Promise<DesktopThreadContentProjectionMap> => {
      const environment = environmentId(rawEnvironmentId);
      const state = client.snapshot();
      const scope = threadContentScope(state, environment);
      const snapshot = state.snapshots.find((entry) => entry.environmentId === environment);
      if (scope === null || snapshot === undefined) return {};
      // Only threads the environment's own metadata lists, each decoded within the shared limits.
      return decodeCachedEnvironmentContent(
        { content: await threadContent.load(scope) },
        new Set(snapshot.threads.map((thread) => String(thread.id))),
      );
    },
    publishTaskList: async (rawEnvironmentId: unknown, raw: unknown) => {
      const environment = environmentId(rawEnvironmentId);
      if (raw !== null && (typeof raw !== "object" || Array.isArray(raw))) {
        throw new Error("Desktop task list is invalid.");
      }
      const scope = threadContentScope(client.snapshot(), environment);
      // The cache decodes and bounds the list to the shared saved-task-list limits.
      return scope === null ? false : threadContent.publishTasks(scope, raw);
    },
    getTaskList: async (rawEnvironmentId: unknown) => {
      const environment = environmentId(rawEnvironmentId);
      const scope = threadContentScope(client.snapshot(), environment);
      return scope === null ? null : threadContent.loadTasks(scope);
    },
    editOfflineReview: async (raw: unknown, account: unknown, nodeId: unknown, change: unknown) => {
      const id = environmentId(raw);
      const scope = reviewScope(client.snapshot(), id, account, nodeId);
      if (!scope) return false;
      const saved = await threadContent.editReview(scope, change);
      return saved && !!reviewScope(client.snapshot(), id, account, nodeId);
    },
    getOfflineReviews: async (raw: unknown, account: unknown, nodeId: unknown) => {
      const id = environmentId(raw);
      const scope = reviewScope(client.snapshot(), id, account, nodeId);
      if (!scope) return [];
      const copies = await threadContent.loadReviews(scope);
      return reviewScope(client.snapshot(), id, account, nodeId) ? copies : [];
    },
    getThreadContentCacheEnabled: async () => threadContent.isEnabled(),
    setThreadContentCacheEnabled: async (raw: unknown) => {
      if (typeof raw !== "boolean") throw new Error("Desktop thread content setting is invalid.");
      await threadContent.setEnabled(raw);
      return threadContent.isEnabled();
    },
    cancelVerification: async (raw: unknown) => client.cancelVerification(opaqueHandle(raw)),
    verifyApproval: async (raw: unknown) => {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new Error("Desktop workspace approval is invalid.");
      }
      const input = raw as {
        readonly nodeId?: unknown;
        readonly environmentId?: unknown;
        readonly payload?: unknown;
      };
      if (
        !boundedText(input.nodeId) ||
        typeof input.payload !== "string" ||
        input.payload.length === 0 ||
        input.payload.length > 4_096
      ) {
        throw new Error("Desktop workspace approval is invalid.");
      }
      return projectDesktopWorkspaceSummary(
        await client.verifyApproval({
          nodeId: input.nodeId,
          environmentId: environmentId(input.environmentId),
          payload: input.payload,
        }),
      );
    },
  };
}
