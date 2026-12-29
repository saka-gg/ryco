import {
  AGENT_CONTROL_COPY_ACCEPT_RETRY_DELAY_MS,
  AGENT_CONTROL_COPY_EXECUTING_TIMEOUT_MS,
  agentControlCopyNodeReads,
  type AgentControlCopyExecutorDeps,
  type AgentControlCopyExecutorSource,
  rebuildAgentControlCopyPlanWith,
  startAgentControlCopyExecutor,
} from "@ryco/client-runtime/projectCopy/agentControlExecutor";
import {
  COPY_DESTINATIONS_STORAGE_KEY,
  createCopyDestinationMemory,
  RememberedCopyDestinations,
} from "@ryco/client-runtime/projectCopy/destinationMemory";
import {
  createInMemoryProjectCopyClaims,
  createProjectCopyManager,
  type ProjectCopyEntry,
  type ProjectCopyRuntime,
} from "@ryco/client-runtime/projectCopy/manager";
import type { ProjectCopyView } from "@ryco/client-runtime/projectCopy/progressView";
import { readEnvironmentServerConfig } from "@ryco/client-runtime/rpc";
import { selectProjectByRef, useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ScopedProjectRef } from "@ryco/contracts";
import * as Schema from "effect/Schema";

import { createCell, subscribeAll } from "../../bridge/source.ts";
import type { EnvironmentApis } from "../../connection/environmentApis.ts";
import { getCachedHubNodeRoster } from "../../hostedHub/nodeRoster.ts";
import { createStoredLoad, parseStored } from "../../persistence/storedLoad.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { CopyNodes } from "./copies.ts";

const RECORDS_KEY = "ryco.projectCopy.records";
const STARTS_KEY = "ryco.projectCopy.agentControlStarts";
const STORED_KEYS = [RECORDS_KEY, STARTS_KEY, COPY_DESTINATIONS_STORAGE_KEY] as const;
type StoredKey = (typeof STORED_KEYS)[number];

/** How long a copy that ended well says so. */
const RESULT_NOTICE_MS = 8_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const isRemembered = Schema.is(RememberedCopyDestinations);

/** The copy that says how it goes while no copy screen shows it. */
export interface CopyNotice {
  readonly copyId: string;
  readonly kind: "progress" | "result" | "interrupted";
  readonly view: ProjectCopyView | { readonly title: string; readonly description: string };
  /** Runs what the notice offers; null when there is nothing to do but dismiss it. */
  readonly primary: { readonly action: "show" | "open" | "retry" | "resume"; run(): void } | null;
  readonly discard: (() => void) | null;
}

/** What a tap on a notice opens: the copy page, or a copied project. */
export interface CopyOpening {
  /** Counts them: the same page can be opened twice. */
  readonly count: number;
  readonly page: {
    readonly project: ScopedProjectRef;
    readonly targetEnvironmentId: EnvironmentId | null;
    readonly copyId: string | null;
    readonly resumeCopyId: string | null;
  } | null;
  readonly project: ScopedProjectRef | null;
}

/**
 * Where a running copy's page opens: on the checkout it started from, else (a clone or link) on the
 * project it makes there. Null while neither is known.
 */
function pageProjectOf(entry: ProjectCopyEntry): ScopedProjectRef | null {
  if (entry.sourceRef !== null) return entry.sourceRef;
  const { record, project } = entry;
  if (record.sourceEnvironmentId && record.sourceProjectId) {
    return { environmentId: record.sourceEnvironmentId, projectId: record.sourceProjectId };
  }
  const projectId = project?.projectId ?? record.projectId ?? null;
  return projectId === null ? null : { environmentId: record.targetEnvironmentId, projectId };
}

/**
 * This phone's project copies: the shared manager over the phone's storage, machines and
 * connections. A copy goes on when its page closes, and one that stopped with the app is offered
 * again at the next start.
 */
export function createPhoneCopies({
  platform,
  apis,
  copyNodes,
}: Pick<PhoneCore, "platform"> & {
  readonly apis: EnvironmentApis;
  readonly copyNodes: CopyNodes;
}) {
  const { kv, randomUUID: uuid } = platform;
  const notice = createCell<CopyNotice | null>(null);
  /** The copies a page shows: they need no notice. */
  const viewed = createCell<ReadonlySet<string>>(new Set());
  let resultTimer: ReturnType<typeof setTimeout> | null = null;
  const say = (next: CopyNotice | null) => {
    if (resultTimer !== null) clearTimeout(resultTimer);
    resultTimer = null;
    notice.write(next);
  };
  const dismiss = (copyId: string) => {
    if (notice.read()?.copyId === copyId) say(null);
  };
  const opening = createCell<CopyOpening>({ count: 0, page: null, project: null });
  const open = (next: Partial<Omit<CopyOpening, "count">>) =>
    opening.write({ count: opening.read().count + 1, page: null, project: null, ...next });

  /* The manager reads its storage at once, so what is stored is read before it runs. */
  const stored = new Map<StoredKey, ReadonlyArray<unknown>>();
  const save = (key: StoredKey, value: ReadonlyArray<unknown>) => {
    stored.set(key, value);
    // Before the stored copies were read, writing would replace them; reading them saves these.
    if (!load.isRead()) return load.retry();
    void kv.setItem(key, JSON.stringify(value)).catch(() => {
      // It stays in memory, and the next change writes it again.
    });
  };
  /** Machines removed before the stored copies were read. */
  const forgotten = new Set<string>();
  const concernsForgotten = (entry: unknown) =>
    isRecord(entry) &&
    [entry.sourceEnvironmentId, entry.targetEnvironmentId].some(
      (id) => typeof id === "string" && forgotten.has(id),
    );
  const load = createStoredLoad({
    read: () => Promise.all(STORED_KEYS.map((key) => kv.getItem(key))),
    onRead: (raw) => {
      for (const [index, key] of STORED_KEYS.entries()) {
        const before = parseStored(raw[index] ?? null, "The project copies");
        const newer = stored.get(key) ?? [];
        const all: ReadonlyArray<unknown> = Array.isArray(before) ? before : [];
        const kept = all.filter((entry) => !concernsForgotten(entry));
        stored.set(key, [...newer, ...kept]);
        if (newer.length > 0 || kept.length < all.length) save(key, stored.get(key) ?? []);
      }
      manager.reloadStoredRecords();
    },
  });

  const rememberedDestinations = () => {
    const entries: unknown = stored.get(COPY_DESTINATIONS_STORAGE_KEY);
    return isRemembered(entries) ? entries : null;
  };
  const destinations = createCopyDestinationMemory(
    {
      read: rememberedDestinations,
      write: (entries) => save(COPY_DESTINATIONS_STORAGE_KEY, entries),
    },
    platform.now,
  );

  const loadRuntime = async (): Promise<ProjectCopyRuntime> => {
    const [coordinator, nodeIo] = await Promise.all([
      import("@ryco/client-runtime/projectCopy"),
      import("@ryco/client-runtime/projectCopy/nodeIo"),
    ]);
    const acquire = copyNodes.acquireForCopy;
    return {
      startProjectCopy: coordinator.startProjectCopy,
      projectCopyPlanWithSendFiles: coordinator.projectCopyPlanWithSendFiles,
      createIo: () => copyNodes.makeIo(nodeIo.createProjectCopyNodeIo),
      callNodeWithLease: (environmentId, call, options) =>
        nodeIo.callNodeWithLease(environmentId, call, { ...options, acquire }),
      callNodeToRead: (environmentId, call, options) =>
        nodeIo.callNodeToRead(environmentId, call, { ...options, acquire }),
      rebuildAgentControlPlan: (record, context) =>
        rebuildAgentControlCopyPlanWith(executorDeps, record, context),
    };
  };

  const manager = createProjectCopyManager({
    storage: {
      readRecords: () => stored.get(RECORDS_KEY) ?? [],
      writeRecords: (records) => save(RECORDS_KEY, records),
      readStarts: () => stored.get(STARTS_KEY) ?? [],
      writeStarts: (starts) => save(STARTS_KEY, starts),
    },
    // One app runs the copies, so nobody else can hold one.
    claims: createInMemoryProjectCopyClaims(),
    loadRuntime,
    nodes: {
      read: () => copyNodes.catalog.read().nodes,
      subscribe: copyNodes.catalog.subscribe,
    },
    readProject: (ref) => selectProjectByRef(useStore.getState(), ref) ?? null,
    notices: {
      showProgress: (copyId, view) =>
        say({
          copyId,
          view,
          kind: "progress",
          primary: { action: "show", run: () => openCopy(copyId) },
          discard: null,
        }),
      showResult: (copyId, view, { onView, onRetry }) => {
        say({
          copyId,
          view,
          kind: "result",
          primary: onView
            ? { action: "open", run: onView }
            : onRetry
              ? { action: "retry", run: onRetry }
              : null,
          discard: null,
        });
        // A failure stays until somebody saw it.
        if (view.kind !== "failed") {
          resultTimer = setTimeout(() => dismiss(copyId), RESULT_NOTICE_MS);
        }
      },
      showInterrupted: (copyId, view, { onResume, onDiscard }) =>
        say({
          copyId,
          view,
          kind: "interrupted",
          primary: { action: "resume", run: onResume },
          discard: onDiscard,
        }),
      dismiss,
    },
    openInterruptedCopy: ({ source, targetEnvironmentId, resumeCopyId }) =>
      open({ page: { project: source, targetEnvironmentId, copyId: null, resumeCopyId } }),
    uuid,
  });
  manager.registerProjectCopyViewer((project) => open({ project }));

  function openCopy(copyId: string): void {
    const entry = manager.readProjectCopyEntry(copyId);
    const project = entry && pageProjectOf(entry);
    if (project) open({ page: { project, targetEnvironmentId: null, copyId, resumeCopyId: null } });
  }

  /** Runs the copies agents ask for, once the person approved them on this phone. */
  const executorDeps: AgentControlCopyExecutorDeps = {
    readCatalog: copyNodes.catalog.read,
    subscribeCatalog: copyNodes.catalog.subscribe,
    // The native app has no frozen phone tier: it always runs copies.
    readTier: () => "native",
    subscribeTier: () => () => undefined,
    // A Hub machine is one this phone reaches through the relay.
    isHosted: (environmentId) =>
      getCachedHubNodeRoster().some((node) => node.environmentId === environmentId),
    acquireForRead: (environmentId, copyId) =>
      copyNodes.acquire(environmentId, { copyId, purpose: "follow" }),
    ...agentControlCopyNodeReads({
      readEnvironmentApi: apis.read,
      readCachedServerConfig: readEnvironmentServerConfig,
    }),
    readProjectUpdatedAt: (environmentId, projectId) =>
      selectProjectByRef(useStore.getState(), { environmentId, projectId })?.updatedAt ?? null,
    startCopy: async (options) => {
      await load.load();
      return manager.startManagedProjectCopy(options);
    },
    holdCopyStart: async (context) => {
      await load.load();
      return manager.holdAgentControlCopyStart(context);
    },
    uuid,
    executingTimeoutMs: AGENT_CONTROL_COPY_EXECUTING_TIMEOUT_MS,
    acceptRetryDelayMs: AGENT_CONTROL_COPY_ACCEPT_RETRY_DELAY_MS,
  };
  let executor: AgentControlCopyExecutorSource | null = null;
  const executorSource = () => (executor ??= startAgentControlCopyExecutor(executorDeps));

  return {
    /** The copy to tell about; none while a page shows it. */
    readNotice: (): CopyNotice | null => {
      const current = notice.read();
      return current !== null && viewed.read().has(current.copyId) ? null : current;
    },
    subscribeNotice: (listener: () => void) =>
      subscribeAll([notice.subscribe, viewed.subscribe], listener),
    /** The person's answer to the notice, unless another one took its place. */
    runNotice: (copyId: string, action: "primary" | "discard" | "dismiss"): void => {
      const current = notice.read();
      if (current?.copyId !== copyId) return;
      if (action === "primary") current.primary?.run();
      if (action === "discard") current.discard?.();
      if (action === "dismiss" || current.kind !== "progress") dismiss(copyId);
    },
    /** A page shows this copy; call the returned function when it goes. */
    view: (copyId: string): (() => void) => {
      viewed.write(new Set([...viewed.read(), copyId]));
      return () => {
        viewed.write(new Set([...viewed.read()].filter((id) => id !== copyId)));
        // The notice takes a running copy over; how one ended was seen here.
        if (manager.readProjectCopyEntry(copyId)?.running) manager.showProjectCopyProgress(copyId);
        else dismiss(copyId);
      };
    },
    opening,
    destinations,
    manager,
    /** Resolves once the stored copies are here, or could not be read. */
    whenLoaded: load.load,
    executor: {
      read: () => executorSource().getExecutor(),
      subscribe: (listener: () => void) => executorSource().subscribe(listener),
    },
    /** Goes on with the copies an earlier launch left, once a machine is known. */
    start: (): (() => void) => {
      let stopped = false;
      let stopWaiting = () => {};
      const resume = () => {
        if (stopped || copyNodes.catalog.read().nodes.length === 0) return;
        stopWaiting();
        stopWaiting = () => {};
        void manager
          .resumeProjectCopies()
          .catch((error: unknown) => console.warn("Resuming project copies failed.", error));
      };
      void load.load();
      // A later read counts too, when the first one failed.
      void load.whenRead().then(() => {
        const owed = (key: StoredKey) => (stored.get(key) ?? []).length > 0;
        if (stopped || (!owed(RECORDS_KEY) && !owed(STARTS_KEY))) return;
        stopWaiting = copyNodes.catalog.subscribe(resume);
        resume();
      });
      return () => {
        stopped = true;
        stopWaiting();
        load.stop();
      };
    },
    forgetEnvironment,
  };

  /** The machine was removed here: its copies end, and where they went is forgotten. */
  function forgetEnvironment(environmentId: EnvironmentId): void {
    if (!load.isRead()) forgotten.add(environmentId);
    const { entries, records } = manager.store.getState();
    const concerns = (record: ProjectCopyEntry["record"]) =>
      record.targetEnvironmentId === environmentId || record.sourceEnvironmentId === environmentId;
    for (const { copyId, record, running } of Object.values(entries)) {
      if (!running || !concerns(record)) continue;
      const stop = manager.store.subscribe((state) => {
        if (state.entries[copyId]?.running) return;
        stop();
        // After the copy said how it ended, which is about a machine nobody knows any more.
        queueMicrotask(() => manager.forgetProjectCopy(copyId));
      });
      manager.cancelProjectCopy(copyId);
      // Once the machine works on its own, only it can cancel, and nobody reaches it any more.
      manager.detachProjectCopy(copyId);
    }
    for (const record of records) {
      if (concerns(record)) manager.forgetProjectCopy(record.copyId);
    }
    const remembered = rememberedDestinations() ?? [];
    const kept = remembered.filter(
      (entry) =>
        entry.sourceEnvironmentId !== environmentId && entry.targetEnvironmentId !== environmentId,
    );
    if (kept.length < remembered.length) save(COPY_DESTINATIONS_STORAGE_KEY, kept);
  }
}

export type PhoneCopies = ReturnType<typeof createPhoneCopies>;
