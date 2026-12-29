import { writeReviewCatalog } from "./reviewCachePolicy";
import { EnvironmentId } from "@ryco/contracts";
import { parseScopedThreadKey, scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  THREAD_CONTENT_CACHE_DECODE_MAX_DRAFT_ENTRIES,
  THREAD_CONTENT_CACHE_MAX_DRAFT_CHARS,
  THREAD_CONTENT_CACHE_RECORD_BUDGET_BYTES,
  THREAD_READING_POSITION_CAPACITY,
  createThreadContentCapture,
  decodeCachedEnvironmentContent,
  decodeThreadReadingAnchor,
  measureRecordBodyBytes,
  sameThreadReadingAnchors,
  selectThreadsForContentCache,
  trimContentToBudget,
  type CachedThreadContent,
  type SavedThreadReadingAnchor,
} from "@ryco/client-runtime/state/threads";
import {
  isWorkspaceMetadataSnapshot,
  withoutTemporaryThreads,
  type WorkspaceMetadataSnapshot,
} from "@ryco/client-runtime/state/workspace";
import { useSyncExternalStore } from "react";
import { Option, Schema } from "effect";
import {
  DraftId,
  PersistedDraftThreadState,
  toHydratedDraftThreadState,
  type DraftThreadState,
} from "@ryco/client-runtime/state/composer";
import { listRunningThreadKeys } from "@ryco/client-runtime/state/threads/runningThreads";
import { useStore } from "../store";
import { useComposerDraftStore } from "../composerDraftStore";
import { useUiStateStore } from "../uiStateStore";
import {
  readWorkspaceMetadataSnapshot,
  workspaceMetadataToCachedShellSnapshot,
} from "../workspaceMetadataProjection";
import { getHostedReadVault, type ReadVaultAccount } from "../persistence/hostedReadVault";
import {
  configureThreadReadingPositionPersistence,
  threadReadingPositions,
} from "../persistence/threadReadingPositions";
import { hostedHubStore } from "./state";
import { clearWebHostedAccountScopedState } from "./environment";

const PREFERENCE_KEY = "ryco:remember-hosted-browser:v1";
const ACCOUNT_KEY = "ryco:hosted-read-account:v1";
const RESET_KEY = "ryco:hosted-read-reset:v1";
interface CachedNode {
  readonly reviews?: boolean;
  readonly nodeId: string;
  readonly environmentId: EnvironmentId;
  readonly label: string;
}
interface CachedEnvironment {
  readonly metadata: WorkspaceMetadataSnapshot;
  readonly content: Record<string, CachedThreadContent>;
  readonly drafts: Record<string, string>;
  readonly draftSessions: Record<string, DraftThreadState>;
  /** Where each thread was left away from its end; a thread at its end has none. */
  readonly readingPositions: Record<string, SavedThreadReadingAnchor>;
}
interface ReadCacheState {
  readonly enabled: boolean;
  readonly accountId: string | null;
  readonly nodes: ReadonlyArray<CachedNode>;
  readonly snapshots: ReadonlyArray<WorkspaceMetadataSnapshot>;
}
const readPreference = () => {
  try {
    return window.localStorage.getItem(PREFERENCE_KEY) === "true";
  } catch {
    return false;
  }
};
let snapshot: ReadCacheState = {
  enabled: readPreference(),
  accountId: null,
  nodes: [],
  snapshots: [],
};
const listeners = new Set<() => void>();
export const readHostedReadCache = () => snapshot;
export const subscribeHostedReadCache = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const useHostedReadCache = () =>
  useSyncExternalStore(subscribeHostedReadCache, readHostedReadCache, readHostedReadCache);
function publish(patch: Partial<ReadCacheState>) {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}
let account: ReadVaultAccount | null = null;
let rememberedAccountId: string | null = null;
let revision = 0;
let bootstrapPending = true;
let started = false;
let invalidatedByAnotherTab = false;
let lastAuthenticatedSession: string | null = null;
let authorityPurge: Promise<void> | null = null;
let pending: Promise<void> = Promise.resolve();
/** The scheduled save while it waits out the throttle, or for an idle period. */
let scheduledSave: Promise<void> | null = null;
/** The scheduled save's throttle timer and when it fires, while it waits out the throttle. */
let scheduledSaveTimer: ReturnType<typeof setTimeout> | null = null;
let scheduledSaveDueAt = 0;
let fireScheduledSave: (() => void) | null = null;
interface SaveTiming {
  readonly throttleMs: number;
  readonly idleTimeoutMs: number;
  /**
   * The throttle while a turn runs anywhere. A save rebuilds, encrypts and
   * writes a whole machine record (up to the record budget); a streaming turn
   * changes it with every token, so it is saved this often instead of about
   * once a second. Its end, a hidden page and page hide still save at once.
   */
  readonly streamingThrottleMs: number;
}
const SAVE_TIMING: SaveTiming = {
  throttleMs: 750,
  idleTimeoutMs: 2_000,
  streamingThrottleMs: 8_000,
};
let saveTiming = SAVE_TIMING;
const environments = new Map<EnvironmentId, CachedEnvironment>();
/** The catalog last written for `owner`, so an unchanged catalog is not re-encrypted. */
let writtenCatalog: { readonly owner: ReadVaultAccount; readonly key: string } | null = null;
/**
 * The inputs each environment's record was last written from. A save whose
 * inputs are all unchanged has nothing new to encrypt and write; during
 * streaming that is every environment but the one receiving tokens. The
 * store-wide inputs (drafts, reading positions, visits) are compared through
 * this environment's own slice of them, so a keystroke, a scroll or a visit
 * elsewhere does not rewrite every record.
 */
interface SavedEnvironmentInputs {
  readonly owner: ReadVaultAccount;
  readonly environment: unknown;
  readonly fallbackMetadata: unknown;
  readonly draftSessions: Readonly<Record<string, DraftThreadState>>;
  readonly drafts: Readonly<Record<string, string>>;
  readonly readingPositions: Readonly<Record<string, SavedThreadReadingAnchor>>;
  readonly visits: Readonly<Record<string, string>>;
  readonly routedThreadId: string | null;
}
const savedInputs = new Map<EnvironmentId, SavedEnvironmentInputs>();

function sameRecordEntries<T>(
  left: Readonly<Record<string, T>>,
  right: Readonly<Record<string, T>>,
): boolean {
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.hasOwn(right, key) && left[key] === right[key]);
}

function sameEnvironmentInputs(left: SavedEnvironmentInputs, right: SavedEnvironmentInputs) {
  return (
    left.owner === right.owner &&
    left.environment === right.environment &&
    left.fallbackMetadata === right.fallbackMetadata &&
    left.routedThreadId === right.routedThreadId &&
    sameRecordEntries(left.draftSessions, right.draftSessions) &&
    sameRecordEntries(left.drafts, right.drafts) &&
    sameThreadReadingAnchors(left.readingPositions, right.readingPositions) &&
    sameRecordEntries(left.visits, right.visits)
  );
}
/** Captured display content per thread, re-captured only when a thread's messages change. */
const threadContentCapture = createThreadContentCapture();
const queue = (operation: () => Promise<void>) => {
  pending = pending.then(operation).catch(() => undefined);
  return pending;
};
function forgetInMemory(clearUi: boolean) {
  revision++;
  account = null;
  rememberedAccountId = null;
  configureThreadReadingPositionPersistence(null);
  environments.clear();
  savedInputs.clear();
  threadContentCapture.clear();
  writtenCatalog = null;
  publish({ accountId: null, nodes: [], snapshots: [] });
  // Reading positions are this session's in every mode, the cache only their
  // persistence: turning it off keeps them, and the account-scoped reset
  // (sign-out, expiry, another account or tab) clears them.
  if (clearUi) clearWebHostedAccountScopedState();
}

/** Whether another tab's reset clears account UI: a sign-out does, turning the cache off does not. */
function resetClearsUi(value: string): boolean {
  try {
    const signal: unknown = JSON.parse(value);
    if (
      signal !== null &&
      typeof signal === "object" &&
      typeof (signal as { clearUi?: unknown }).clearUi === "boolean"
    )
      return (signal as { clearUi: boolean }).clearUi;
  } catch {
    /* A bare id from an older tab. */
  }
  return true;
}

async function purge(clearUi: boolean) {
  let id = account?.id ?? rememberedAccountId ?? snapshot.accountId;
  if (!id) {
    try {
      const pointer = JSON.parse(window.localStorage.getItem(ACCOUNT_KEY) ?? "null");
      if (typeof pointer?.id === "string") id = pointer.id;
    } catch {
      /* Invalid pointer. */
    }
  }
  forgetInMemory(clearUi);
  try {
    window.localStorage.removeItem(ACCOUNT_KEY);
    // Other tabs forget the cache too, and clear their account UI only when this tab does.
    window.localStorage.setItem(RESET_KEY, JSON.stringify({ id: crypto.randomUUID(), clearUi }));
  } catch {
    /* Storage can be disabled independently of IndexedDB. */
  }
  if (id) await getHostedReadVault().purge(id);
}

/** An authenticated namespace change cannot retain the preceding read model. */
export function purgeHostedReadCacheAuthority(): Promise<void> {
  const previous = authorityPurge;
  const operation = Promise.allSettled([previous, purge(true)]).then(() => undefined);
  authorityPurge = operation;
  void operation
    .finally(() => {
      if (authorityPurge === operation) authorityPurge = null;
    })
    .catch(() => undefined);
  return operation;
}

function decodeEnvironment(value: unknown, environmentId: EnvironmentId): CachedEnvironment | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<CachedEnvironment>;
  if (!isWorkspaceMetadataSnapshot(record.metadata, environmentId)) return null;
  const drafts: Record<string, string> = {};
  const readingPositions: Record<string, SavedThreadReadingAnchor> = {};
  const draftSessions: Record<string, DraftThreadState> = {};
  const threadIds = new Set(record.metadata.threads.map((thread) => thread.id as string));
  for (const [key, value] of Object.entries(record.draftSessions ?? {}).slice(0, 32)) {
    const decoded = Schema.decodeUnknownOption(PersistedDraftThreadState)(value);
    if (
      Option.isSome(decoded) &&
      decoded.value.environmentId === environmentId &&
      !decoded.value.promotedTo &&
      record.metadata.projects.some((project) => project.id === decoded.value.projectId)
    )
      draftSessions[key] = toHydratedDraftThreadState(decoded.value);
  }
  const content = decodeCachedEnvironmentContent(record, threadIds);
  for (const [key, value] of Object.entries(record.drafts ?? {}).slice(
    0,
    THREAD_CONTENT_CACHE_DECODE_MAX_DRAFT_ENTRIES,
  )) {
    const ref = parseScopedThreadKey(key);
    if (
      ((ref?.environmentId === environmentId && threadIds.has(ref.threadId)) ||
        Object.hasOwn(draftSessions, key)) &&
      typeof value === "string" &&
      value.length <= THREAD_CONTENT_CACHE_MAX_DRAFT_CHARS
    )
      drafts[key] = value;
  }
  // Saved least recently left first, so the most recent are the ones kept. A
  // pixel offset under the older `scroll` key is not an anchor: those threads
  // open at their end.
  for (const [key, value] of Object.entries(record.readingPositions ?? {}).slice(
    -THREAD_READING_POSITION_CAPACITY,
  )) {
    const anchor = decodeThreadReadingAnchor(value);
    if (anchor && parseScopedThreadKey(key)?.environmentId === environmentId)
      readingPositions[key] = anchor;
  }
  return { metadata: record.metadata, content, drafts, draftSessions, readingPositions };
}

async function restore(): Promise<boolean> {
  if (!snapshot.enabled) return false;
  const generation = revision;
  let pointer: { id?: unknown; epoch?: unknown };
  try {
    pointer = JSON.parse(window.localStorage.getItem(ACCOUNT_KEY) ?? "null");
  } catch {
    return false;
  }
  if (!pointer || typeof pointer.id !== "string" || typeof pointer.epoch !== "string") return false;
  rememberedAccountId = pointer.id;
  const vault = getHostedReadVault();
  const savedAccount = await vault.account(pointer.id, false);
  if (!savedAccount || savedAccount.epoch !== pointer.epoch) return false;
  const value = await vault.read(savedAccount, "catalog");
  if (!value || typeof value !== "object" || !("nodes" in value) || !Array.isArray(value.nodes))
    return false;
  const nodes: CachedNode[] = value.nodes.slice(0, 16).flatMap((node: unknown) => {
    if (!node || typeof node !== "object") return [];
    const n = node as Record<string, unknown>;
    return typeof n.nodeId === "string" &&
      typeof n.environmentId === "string" &&
      typeof n.label === "string"
      ? [
          {
            nodeId: n.nodeId,
            environmentId: EnvironmentId.make(n.environmentId),
            label: n.label,
            reviews: n.reviews === true,
          },
        ]
      : [];
  });
  const records = await Promise.all(
    nodes.map(async (node) => ({
      node,
      record: decodeEnvironment(
        await vault.read(savedAccount, node.environmentId),
        node.environmentId,
      ),
    })),
  );
  const state = hostedHubStore.getState();
  if (
    revision !== generation ||
    !snapshot.enabled ||
    state.accountStatus === "session-expired" ||
    state.accountStatus === "signing-out" ||
    state.accountStatus === "authenticating" ||
    (state.account && state.account.id !== savedAccount.id) ||
    (!bootstrapPending &&
      state.accountStatus !== "authenticated" &&
      state.accountStatus !== "unavailable")
  )
    return false;
  account = savedAccount;
  configureThreadReadingPositionPersistence(onReadingPositionChanged);
  const eligible = nodes.filter(
    (node) =>
      state.directoryStatus !== "ready" ||
      state.nodes.some(
        (live) =>
          live.id === node.nodeId &&
          live.environmentId === node.environmentId &&
          live.revokedAt === null &&
          !live.capabilities?.nativeClientRequired,
      ),
  );
  const readingPositions: Array<readonly [string, SavedThreadReadingAnchor]> = [];
  for (const { node, record } of records) {
    if (!record || !eligible.includes(node)) continue;
    environments.set(node.environmentId, record);
    const shell = workspaceMetadataToCachedShellSnapshot(record.metadata);
    useStore.getState().hydrateEnvironmentStateFromCache(
      {
        ...shell,
        threads: shell.threads.map((thread) =>
          Object.assign(thread, { content: record.content[thread.shell.id] }),
        ),
      },
      node.environmentId,
    );
    useComposerDraftStore.setState((current) => ({
      draftThreadsByThreadKey: { ...record.draftSessions, ...current.draftThreadsByThreadKey },
      logicalProjectDraftThreadKeyByLogicalProjectKey: {
        ...Object.fromEntries(
          Object.entries(record.draftSessions).map(([key, session]) => [
            session.logicalProjectKey,
            key,
          ]),
        ),
        ...current.logicalProjectDraftThreadKeyByLogicalProjectKey,
      },
    }));
    for (const [key, prompt] of Object.entries(record.drafts)) {
      const ref = parseScopedThreadKey(key);
      const target = ref ?? (Object.hasOwn(record.draftSessions, key) ? DraftId.make(key) : null);
      if (target && !useComposerDraftStore.getState().draftsByThreadKey[key])
        useComposerDraftStore.getState().setPrompt(target, prompt);
    }
    readingPositions.push(...Object.entries(record.readingPositions));
  }
  // Read back together, so the anchors kept past the memory's capacity are
  // the most recently left of every environment's.
  threadReadingPositions.restore(readingPositions);
  publish({
    accountId: savedAccount.id,
    nodes: eligible,
    snapshots: [...environments.values()].map((record) => record.metadata),
  });
  return environments.size > 0;
}

async function reconcile() {
  if (authorityPurge) await authorityPurge;
  const state = hostedHubStore.getState();
  if (!snapshot.enabled || invalidatedByAnotherTab) return;
  const terminal =
    state.accountStatus === "signing-out" ||
    state.accountStatus === "session-expired" ||
    (!bootstrapPending && state.accountStatus === "signed-out");
  if (
    terminal ||
    (rememberedAccountId && state.account && state.account.id !== rememberedAccountId)
  )
    await purge(true);
  if (state.accountStatus !== "authenticated" || !state.account) return;
  if (!account) {
    const generation = revision;
    const opened = await getHostedReadVault().account(state.account.id, true);
    if (
      generation !== revision ||
      hostedHubStore.getState().account?.id !== state.account.id ||
      !snapshot.enabled
    )
      return;
    account = opened;
    if (!opened) return;
    rememberedAccountId = opened.id;
    configureThreadReadingPositionPersistence(onReadingPositionChanged);
    window.localStorage.setItem(
      ACCOUNT_KEY,
      JSON.stringify({ id: opened.id, epoch: opened.epoch }),
    );
    publish({ accountId: opened.id });
  }
  const owner = account;
  if (!owner) return;
  const generation = revision;
  const isCurrent = () => {
    const latest = hostedHubStore.getState();
    return (
      generation === revision &&
      owner === account &&
      latest.accountStatus === "authenticated" &&
      latest.account?.id === state.account?.id &&
      latest.session?.id === state.session?.id &&
      latest.session?.activeSpaceId === state.session?.activeSpaceId &&
      latest.nodes === state.nodes
    );
  };
  const current = hostedHubStore.getState();
  if (
    current.accountStatus !== "authenticated" ||
    current.account?.id !== owner.id ||
    current.nodes !== state.nodes
  )
    return;
  const terminalSelection =
    state.selectionStatus === "revoked" ||
    state.selectionStatus === "authorization-removed" ||
    state.selectionStatus === "incompatible";
  if (state.directoryStatus === "ready" || terminalSelection) {
    const nodes = state.nodes
      .filter(
        (node) =>
          node.revokedAt === null &&
          !node.capabilities?.nativeClientRequired &&
          !(terminalSelection && node.id === state.selectedNode?.id),
      )
      .slice(0, 16)
      .map((node) => ({
        nodeId: node.id,
        environmentId: node.environmentId,
        label: node.label,
        reviews:
          (node.effectiveRole === "owner" || node.effectiveRole === "operator") &&
          !(state.selectedNode?.id === node.id && state.effectiveRole === "viewer"),
      }));
    for (const environmentId of Array.from(environments.keys())) {
      if (!isCurrent()) return;
      if (nodes.some((node) => node.environmentId === environmentId)) continue;
      environments.delete(environmentId);
      savedInputs.delete(environmentId);
      threadContentCapture.forget(environmentId);
      useStore.getState().removeEnvironmentState(environmentId);
      const composer = useComposerDraftStore.getState();
      for (const [key, draft] of Object.entries(composer.draftThreadsByThreadKey)) {
        if (draft.environmentId === environmentId) composer.clearDraftThread(DraftId.make(key));
      }
      for (const key of Object.keys(composer.draftsByThreadKey)) {
        const ref = parseScopedThreadKey(key);
        if (ref?.environmentId === environmentId) composer.clearDraftThread(ref);
      }
      threadReadingPositions.forget(
        (key) => parseScopedThreadKey(key)?.environmentId === environmentId,
      );
      await getHostedReadVault().remove(owner, environmentId);
    }
    if (!isCurrent()) return;
    // A connect alone patches the hosted store a dozen times; only a change to
    // what this cache shows is published (and re-renders its consumers).
    const snapshots = [...environments.values()].map((record) => record.metadata);
    if (!sameCatalog(snapshot.nodes, nodes) || !sameItems(snapshot.snapshots, snapshots)) {
      publish({ nodes, snapshots });
    }
    if (!isCurrent()) return;
    const catalogKey = JSON.stringify(nodes);
    if (writtenCatalog?.owner !== owner || writtenCatalog.key !== catalogKey) {
      if (!(await writeReviewCatalog(owner, nodes, isCurrent))) return;
      if (owner === account) writtenCatalog = { owner, key: catalogKey };
    }
    scheduleSave();
  }
}

function sameCatalog(left: ReadonlyArray<CachedNode>, right: ReadonlyArray<CachedNode>): boolean {
  return (
    left.length === right.length &&
    left.every(
      (node, index) =>
        node.nodeId === right[index]?.nodeId &&
        node.reviews === right[index]?.reviews &&
        node.environmentId === right[index]?.environmentId &&
        node.label === right[index]?.label,
    )
  );
}

function sameItems<T>(left: ReadonlyArray<T>, right: ReadonlyArray<T>): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function onReadingPositionChanged(): void {
  scheduleSave();
}

async function save() {
  const owner = account;
  if (!owner || !snapshot.enabled) return;
  const vault = getHostedReadVault();
  const routedSegment = window.location.pathname.split("/").at(-1) ?? "";
  for (const node of snapshot.nodes) {
    const appState = useStore.getState();
    const state = appState.environmentStateById[node.environmentId];
    if (!state) continue;
    const composer = useComposerDraftStore.getState();
    // An input of this record only while the routed thread is one of its own
    // (it is kept last when trimming), so a navigation rewrites just the
    // records it enters or leaves.
    const routedThreadId =
      state.threadIds.find((id) => encodeURIComponent(id) === routedSegment) ?? null;
    const drafts: Record<string, string> = {};
    const readingPositions: Record<string, SavedThreadReadingAnchor> = {};
    const draftSessions: Record<string, DraftThreadState> = {};
    const visits: Record<string, string> = {};
    for (const [key, draft] of Object.entries(composer.draftThreadsByThreadKey).slice(-32)) {
      if (draft.environmentId === node.environmentId && !draft.promotedTo)
        draftSessions[key] = draft;
    }
    for (const [key, draft] of Object.entries(composer.draftsByThreadKey)) {
      if (
        (parseScopedThreadKey(key)?.environmentId === node.environmentId ||
          Object.hasOwn(draftSessions, key)) &&
        draft.prompt.length <= THREAD_CONTENT_CACHE_MAX_DRAFT_CHARS
      )
        drafts[key] = draft.prompt;
    }
    threadReadingPositions.forEach((key, anchor) => {
      if (parseScopedThreadKey(key)?.environmentId === node.environmentId)
        readingPositions[key] = {
          rowId: anchor.rowId,
          offsetWithinRow: anchor.offsetWithinRow,
          ...(anchor.turnId === undefined ? {} : { turnId: anchor.turnId }),
          leftAt: anchor.leftAt,
        };
    });
    for (const [key, visitedAt] of Object.entries(
      useUiStateStore.getState().threadLastVisitedAtById,
    ))
      if (parseScopedThreadKey(key)?.environmentId === node.environmentId) visits[key] = visitedAt;
    const inputs: SavedEnvironmentInputs = {
      owner,
      environment: state,
      fallbackMetadata: environments.get(node.environmentId)?.metadata,
      draftSessions,
      drafts,
      readingPositions,
      visits,
      routedThreadId,
    };
    const saved = savedInputs.get(node.environmentId);
    if (saved && sameEnvironmentInputs(saved, inputs)) continue;
    const current =
      readWorkspaceMetadataSnapshot(node.environmentId, Date.now(), false, appState) ??
      environments.get(node.environmentId)?.metadata;
    if (!current) continue;
    const metadata = withoutTemporaryThreads(current);
    const captured = threadContentCapture.capture(
      node.environmentId,
      state,
      selectThreadsForContentCache({
        threadIds: state.threadIds,
        hasMessages: (id) => (state.messageIdsByThreadId[id]?.length ?? 0) > 0,
        isTemporary: (id) => state.sidebarThreadSummaryById[id]?.temporary !== undefined,
        routedThreadId,
        lastVisitedAt: (id) =>
          visits[scopedThreadKey({ environmentId: node.environmentId, threadId: id })],
      }),
    );
    // Trim display history before allowing a busy workspace to exceed the
    // per-record budget.
    const content: Record<string, CachedThreadContent> = Object.fromEntries(
      trimContentToBudget({
        bodyBytes: measureRecordBodyBytes({ metadata, drafts, draftSessions, readingPositions }),
        entries: captured,
        budgetBytes: THREAD_CONTENT_CACHE_RECORD_BUDGET_BYTES,
      }).map((thread) => [thread.threadId, thread.content]),
    );
    const record: CachedEnvironment = {
      metadata,
      content,
      drafts,
      draftSessions,
      readingPositions,
    };
    if (owner !== account) return;
    environments.set(node.environmentId, record);
    await vault.write(owner, node.environmentId, record);
    if (owner !== account) return;
    // Recorded after the write: a failed write is retried by the next save.
    savedInputs.set(node.environmentId, { ...inputs, fallbackMetadata: record.metadata });
  }
}

/** Run `callback` in an idle period where the browser offers one, bounded by `timeoutMs`. */
function whenIdle(callback: () => void, timeoutMs: number): void {
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(callback, { timeout: timeoutMs });
  } else {
    callback();
  }
}

function saveThrottleMs(): number {
  return listRunningThreadKeys(useStore.getState(), 1).length > 0
    ? saveTiming.streamingThrottleMs
    : saveTiming.throttleMs;
}

function scheduleSave() {
  if (!account || !snapshot.enabled) return;
  const throttleMs = saveThrottleMs();
  if (scheduledSave) {
    // A turn ended while its save waits out the streaming throttle: the
    // finished conversation is saved after the short one instead.
    if (scheduledSaveTimer !== null && Date.now() + throttleMs < scheduledSaveDueAt) {
      clearTimeout(scheduledSaveTimer);
      armScheduledSave(throttleMs);
    }
    return;
  }
  // Throttle, rather than debounce: continuous token output must still reach
  // disk. The encryption and write then wait for an idle period, so a busy
  // stream is not interrupted for them; page hide still flushes at once.
  scheduledSave = new Promise<void>((resolve) => {
    fireScheduledSave = () => {
      fireScheduledSave = null;
      whenIdle(() => {
        scheduledSave = null;
        resolve(queue(save));
      }, saveTiming.idleTimeoutMs);
    };
  });
  armScheduledSave(throttleMs);
}

function armScheduledSave(delayMs: number): void {
  scheduledSaveDueAt = Date.now() + delayMs;
  scheduledSaveTimer = setTimeout(() => {
    scheduledSaveTimer = null;
    fireScheduledSave?.();
  }, delayMs);
}

/** Shortens the save throttle and idle wait (`null` restores them), so tests need not wait them out. */
export function setHostedReadCacheSaveTimingForTests(
  timing: (Omit<SaveTiming, "streamingThrottleMs"> & Partial<SaveTiming>) | null,
): void {
  saveTiming =
    timing === null
      ? SAVE_TIMING
      : { ...timing, streamingThrottleMs: timing.streamingThrottleMs ?? timing.throttleMs };
}

/**
 * Resolves once no save is scheduled, queued or running, including any save the
 * finishing work schedules. A test asserting that a change wrote nothing waits
 * on this rather than on a sleep longer than the throttle.
 */
export async function settleHostedReadCacheSavesForTests(): Promise<void> {
  for (;;) {
    const tail = pending;
    await (scheduledSave ?? tail);
    if (scheduledSave === null && pending === tail) return;
  }
}

export async function setHostedReadCacheEnabled(enabled: boolean): Promise<void> {
  window.localStorage.setItem(PREFERENCE_KEY, String(enabled));
  publish({ enabled });
  if (!enabled) await purge(false);
  else {
    invalidatedByAnotherTab = false;
    await queue(reconcile);
  }
}

/** Use the exact same account and epoch as the remembered conversation cache.
 * Offline viewing confers no live RPC capability. */
export function hostedReviewAccount(id: EnvironmentId): ReadVaultAccount | null {
  if (!account || !snapshot.enabled || !canShowHostedReadPreview()) return null;
  const node = snapshot.nodes.find((entry) => entry.environmentId === id && entry.reviews);
  if (!node) return null;
  const current = hostedHubStore.getState();
  if (
    current.selectedNode?.id === node.nodeId &&
    (current.effectiveRole === "viewer" ||
      current.selectionStatus === "revoked" ||
      current.selectionStatus === "authorization-removed" ||
      current.selectionStatus === "incompatible")
  )
    return null;
  if (
    current.directoryStatus === "ready" &&
    !current.nodes.some(
      (entry) =>
        entry.environmentId === id &&
        entry.id === node.nodeId &&
        entry.revokedAt === null &&
        !entry.capabilities?.nativeClientRequired &&
        (entry.effectiveRole === "owner" || entry.effectiveRole === "operator"),
    )
  )
    return null;
  return account;
}

export function canShowHostedReadPreview(): boolean {
  const state = hostedHubStore.getState();
  return (
    snapshot.accountId !== null &&
    ((state.accountStatus === "authenticated" && state.account?.id === snapshot.accountId) ||
      state.accountStatus === "unavailable" ||
      (bootstrapPending && state.accountStatus === "signed-out"))
  );
}

/** Race local restore against auth; the local result can only paint a read-only view. */
export async function bootstrapWithHostedReadCache(bootstrap: () => Promise<void>): Promise<void> {
  bootstrapPending = true;
  const local = restore().catch(() => false);
  if (!started) {
    started = true;
    hostedHubStore.subscribe(() => {
      const state = hostedHubStore.getState();
      if (state.accountStatus === "authenticated" && state.account) {
        const session = JSON.stringify([
          state.account.id,
          state.session?.id ?? null,
          state.session?.activeSpaceId ?? null,
        ]);
        if (session !== lastAuthenticatedSession) invalidatedByAnotherTab = false;
        lastAuthenticatedSession = session;
      }
      if (
        state.accountStatus === "signing-out" ||
        state.accountStatus === "session-expired" ||
        (rememberedAccountId && state.account && state.account.id !== rememberedAccountId)
      ) {
        void purge(true).catch(() => undefined);
      }
      void queue(async () => {
        await local;
        await reconcile();
      });
    });
    useStore.subscribe(scheduleSave);
    useComposerDraftStore.subscribe(scheduleSave);
    window.addEventListener("pagehide", () => {
      void queue(save);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void queue(save);
    });
    window.addEventListener("storage", (event) => {
      if (event.key === PREFERENCE_KEY) {
        // A plain preference change keeps this tab's live state. Turning it off
        // purges, and that purge's reset reaches this tab on its own.
        const enabled = readPreference();
        publish({ enabled });
        if (enabled) void queue(reconcile);
        return;
      }
      if (event.key !== RESET_KEY || event.newValue === null) return;
      const clearUi = resetClearsUi(event.newValue);
      if (clearUi) invalidatedByAnotherTab = true;
      forgetInMemory(clearUi);
    });
  }
  const network = bootstrap().finally(() => {
    bootstrapPending = false;
    if (hostedHubStore.getState().accountStatus === "signed-out")
      void purge(true).catch(() => undefined);
    void queue(reconcile);
  });
  await Promise.race([network, local.then((restored) => (restored ? undefined : network))]);
}
