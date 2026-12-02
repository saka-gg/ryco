import {
  isTerminalReplayEvent,
  reconcileTerminalEvent,
  type TerminalReconciliationState,
} from "./reconciliation.ts";
/**
 * Single Zustand store for terminal UI state keyed by scoped thread identity.
 *
 * Terminal transition helpers are intentionally private to keep the public
 * API constrained to store actions/selectors.
 */

import { isAgentTerminalId } from "./agentTerminals.ts";
import { type ScopedThreadRef, type TerminalEvent } from "@ryco/contracts";
import { parseScopedThreadKey, scopedThreadKey } from "../../scoped.ts";
import { create } from "zustand";
import { createJSONStorage, persist, type PersistStorage } from "zustand/middleware";
import {
  DEFAULT_THREAD_TERMINAL_HEIGHT,
  DEFAULT_THREAD_TERMINAL_ID,
  MAX_TERMINALS_PER_GROUP,
  type ThreadTerminalGroup,
} from "../threads/types.ts";
import { terminalRunningSubprocessFromEvent } from "./activity.ts";

export interface TerminalStateStorage {
  readonly getItem: (name: string) => string | null | Promise<string | null>;
  readonly setItem: (name: string, value: string) => void | Promise<void>;
  readonly removeItem: (name: string) => void | Promise<void>;
}

export interface TerminalStoreObservability {
  readonly enabled: () => boolean;
  readonly now: () => number;
  readonly record: (label: string, event: TerminalEvent, durationMs: number) => void;
}

const NOOP_OBSERVABILITY: TerminalStoreObservability = {
  enabled: () => false,
  now: () => 0,
  record: () => undefined,
};

function createMemoryStorage(): TerminalStateStorage {
  const values = new Map<string, string>();
  return {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
}

interface ThreadTerminalState {
  terminalOpen: boolean;
  terminalHeight: number;
  terminalIds: string[];
  runningTerminalIds: string[];
  activeTerminalId: string;
  terminalGroups: ThreadTerminalGroup[];
  activeTerminalGroupId: string;
  /**
   * The shell profile (`ServerConfig.terminalShells`) each terminal was opened in, by terminal
   * id; terminals in the node's default shell are absent. Sent with every open, so a terminal
   * the node no longer runs (a restart) starts in its shell again. Absent in older saved state.
   */
  terminalShells?: Record<string, string>;
}

export interface ThreadTerminalLaunchContext {
  cwd: string;
  worktreePath: string | null;
}

export interface TerminalEventEntry {
  id: number;
  event: TerminalEvent;
}

const TERMINAL_STATE_STORAGE_KEY = "ryco:terminal-state:v1";
const EMPTY_TERMINAL_EVENT_ENTRIES: ReadonlyArray<TerminalEventEntry> = [];
const MAX_TERMINAL_EVENT_BUFFER = 200;

export interface PersistedTerminalStateStoreState {
  terminalStateByThreadKey?: Record<string, ThreadTerminalState>;
}

/**
 * Persist runs on every `set`, and most sets (output, activity, event buffers) leave the
 * persisted slice untouched. Its reference only changes when it changes, so an identical
 * reference skips the JSON serialization and the synchronous storage write.
 */
function skipUnchangedPersistedState(
  storage: PersistStorage<PersistedTerminalStateStoreState> | undefined,
): PersistStorage<PersistedTerminalStateStoreState> | undefined {
  if (!storage) return storage;
  let lastWritten: PersistedTerminalStateStoreState["terminalStateByThreadKey"] | null = null;
  return {
    getItem: (name) => storage.getItem(name),
    setItem: (name, value) => {
      const next = value.state.terminalStateByThreadKey;
      if (next !== undefined && next === lastWritten) return;
      // Recorded only once the write was accepted, so a failed write is retried.
      const written = storage.setItem(name, value);
      lastWritten = next ?? null;
      return written;
    },
    removeItem: (name) => {
      lastWritten = null;
      return storage.removeItem(name);
    },
  };
}

export function migratePersistedTerminalStateStoreState(
  persistedState: unknown,
  version: number,
): PersistedTerminalStateStoreState {
  if (version === 1 && persistedState && typeof persistedState === "object") {
    const candidate = persistedState as PersistedTerminalStateStoreState;
    const nextTerminalStateByThreadKey = Object.fromEntries(
      Object.entries(candidate.terminalStateByThreadKey ?? {}).filter(([threadKey]) =>
        parseScopedThreadKey(threadKey),
      ),
    );
    return { terminalStateByThreadKey: nextTerminalStateByThreadKey };
  }
  return { terminalStateByThreadKey: {} };
}

function normalizeTerminalIds(terminalIds: string[]): string[] {
  const ids = [...new Set(terminalIds.map((id) => id.trim()).filter((id) => id.length > 0))];
  return ids.length > 0 ? ids : [DEFAULT_THREAD_TERMINAL_ID];
}

function normalizeRunningTerminalIds(
  runningTerminalIds: string[],
  terminalIds: string[],
): string[] {
  if (runningTerminalIds.length === 0) return [];
  const validTerminalIdSet = new Set(terminalIds);
  return [...new Set(runningTerminalIds)]
    .map((id) => id.trim())
    .filter((id) => id.length > 0 && validTerminalIdSet.has(id));
}

/** The shells of the listed terminals only; undefined when none has one. */
function normalizeTerminalShells(
  terminalShells: Record<string, string> | undefined,
  terminalIds: string[],
): Record<string, string> | undefined {
  if (terminalShells === undefined) return undefined;
  const entries = terminalIds.flatMap((id) => {
    const shell = terminalShells[id];
    return typeof shell === "string" && shell.length > 0 ? [[id, shell] as const] : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function terminalShellsEqual(
  left: Record<string, string> | undefined,
  right: Record<string, string> | undefined,
): boolean {
  if (left === right) return true;
  const leftKeys = Object.keys(left ?? {});
  if (leftKeys.length !== Object.keys(right ?? {}).length) return false;
  return leftKeys.every((key) => left?.[key] === right?.[key]);
}

function fallbackGroupId(terminalId: string): string {
  return `group-${terminalId}`;
}

function assignUniqueGroupId(baseId: string, usedGroupIds: Set<string>): string {
  let candidate = baseId;
  let index = 2;
  while (usedGroupIds.has(candidate)) {
    candidate = `${baseId}-${index}`;
    index += 1;
  }
  usedGroupIds.add(candidate);
  return candidate;
}

function findGroupIndexByTerminalId(
  terminalGroups: ThreadTerminalGroup[],
  terminalId: string,
): number {
  return terminalGroups.findIndex((group) => group.terminalIds.includes(terminalId));
}

function normalizeTerminalGroupIds(terminalIds: string[]): string[] {
  return [...new Set(terminalIds.map((id) => id.trim()).filter((id) => id.length > 0))];
}

function normalizeTerminalGroups(
  terminalGroups: ThreadTerminalGroup[],
  terminalIds: string[],
): ThreadTerminalGroup[] {
  const validTerminalIdSet = new Set(terminalIds);
  const assignedTerminalIds = new Set<string>();
  const nextGroups: ThreadTerminalGroup[] = [];
  const usedGroupIds = new Set<string>();

  for (const group of terminalGroups) {
    const groupTerminalIds = normalizeTerminalGroupIds(group.terminalIds).filter((terminalId) => {
      if (!validTerminalIdSet.has(terminalId)) return false;
      if (assignedTerminalIds.has(terminalId)) return false;
      return true;
    });
    if (groupTerminalIds.length === 0) continue;
    for (const terminalId of groupTerminalIds) {
      assignedTerminalIds.add(terminalId);
    }
    const baseGroupId =
      group.id.trim().length > 0
        ? group.id.trim()
        : fallbackGroupId(groupTerminalIds[0] ?? DEFAULT_THREAD_TERMINAL_ID);
    nextGroups.push({
      id: assignUniqueGroupId(baseGroupId, usedGroupIds),
      terminalIds: groupTerminalIds,
    });
  }

  for (const terminalId of terminalIds) {
    if (assignedTerminalIds.has(terminalId)) continue;
    nextGroups.push({
      id: assignUniqueGroupId(fallbackGroupId(terminalId), usedGroupIds),
      terminalIds: [terminalId],
    });
  }

  if (nextGroups.length === 0) {
    return [
      {
        id: fallbackGroupId(DEFAULT_THREAD_TERMINAL_ID),
        terminalIds: [DEFAULT_THREAD_TERMINAL_ID],
      },
    ];
  }

  return nextGroups;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function terminalGroupsEqual(left: ThreadTerminalGroup[], right: ThreadTerminalGroup[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const leftGroup = left[index];
    const rightGroup = right[index];
    if (!leftGroup || !rightGroup) return false;
    if (leftGroup.id !== rightGroup.id) return false;
    if (!arraysEqual(leftGroup.terminalIds, rightGroup.terminalIds)) return false;
  }
  return true;
}

function threadTerminalStateEqual(left: ThreadTerminalState, right: ThreadTerminalState): boolean {
  return (
    left.terminalOpen === right.terminalOpen &&
    left.terminalHeight === right.terminalHeight &&
    left.activeTerminalId === right.activeTerminalId &&
    left.activeTerminalGroupId === right.activeTerminalGroupId &&
    arraysEqual(left.terminalIds, right.terminalIds) &&
    arraysEqual(left.runningTerminalIds, right.runningTerminalIds) &&
    terminalGroupsEqual(left.terminalGroups, right.terminalGroups) &&
    terminalShellsEqual(left.terminalShells, right.terminalShells)
  );
}

const DEFAULT_THREAD_TERMINAL_STATE: ThreadTerminalState = Object.freeze({
  terminalOpen: false,
  terminalHeight: DEFAULT_THREAD_TERMINAL_HEIGHT,
  terminalIds: [DEFAULT_THREAD_TERMINAL_ID],
  runningTerminalIds: [],
  activeTerminalId: DEFAULT_THREAD_TERMINAL_ID,
  terminalGroups: [
    {
      id: fallbackGroupId(DEFAULT_THREAD_TERMINAL_ID),
      terminalIds: [DEFAULT_THREAD_TERMINAL_ID],
    },
  ],
  activeTerminalGroupId: fallbackGroupId(DEFAULT_THREAD_TERMINAL_ID),
});

function createDefaultThreadTerminalState(): ThreadTerminalState {
  return {
    ...DEFAULT_THREAD_TERMINAL_STATE,
    terminalIds: [...DEFAULT_THREAD_TERMINAL_STATE.terminalIds],
    runningTerminalIds: [...DEFAULT_THREAD_TERMINAL_STATE.runningTerminalIds],
    terminalGroups: copyTerminalGroups(DEFAULT_THREAD_TERMINAL_STATE.terminalGroups),
  };
}

function getDefaultThreadTerminalState(): ThreadTerminalState {
  return DEFAULT_THREAD_TERMINAL_STATE;
}

function normalizeThreadTerminalState(state: ThreadTerminalState): ThreadTerminalState {
  const terminalIds = normalizeTerminalIds(state.terminalIds);
  const nextTerminalIds = terminalIds.length > 0 ? terminalIds : [DEFAULT_THREAD_TERMINAL_ID];
  const runningTerminalIds = normalizeRunningTerminalIds(state.runningTerminalIds, nextTerminalIds);
  const activeTerminalId = nextTerminalIds.includes(state.activeTerminalId)
    ? state.activeTerminalId
    : (nextTerminalIds[0] ?? DEFAULT_THREAD_TERMINAL_ID);
  const terminalGroups = normalizeTerminalGroups(state.terminalGroups, nextTerminalIds);
  const activeGroupIdFromState = terminalGroups.some(
    (group) => group.id === state.activeTerminalGroupId,
  )
    ? state.activeTerminalGroupId
    : null;
  const activeGroupIdFromTerminal =
    terminalGroups.find((group) => group.terminalIds.includes(activeTerminalId))?.id ?? null;

  const normalized: ThreadTerminalState = {
    terminalOpen: state.terminalOpen,
    terminalHeight:
      Number.isFinite(state.terminalHeight) && state.terminalHeight > 0
        ? state.terminalHeight
        : DEFAULT_THREAD_TERMINAL_HEIGHT,
    terminalIds: nextTerminalIds,
    runningTerminalIds,
    activeTerminalId,
    terminalGroups,
    activeTerminalGroupId:
      activeGroupIdFromState ??
      activeGroupIdFromTerminal ??
      terminalGroups[0]?.id ??
      fallbackGroupId(DEFAULT_THREAD_TERMINAL_ID),
  };
  const terminalShells = normalizeTerminalShells(state.terminalShells, nextTerminalIds);
  if (terminalShells !== undefined) normalized.terminalShells = terminalShells;
  return threadTerminalStateEqual(state, normalized) ? state : normalized;
}

function isDefaultThreadTerminalState(state: ThreadTerminalState): boolean {
  const normalized = normalizeThreadTerminalState(state);
  return threadTerminalStateEqual(normalized, DEFAULT_THREAD_TERMINAL_STATE);
}

function isValidTerminalId(terminalId: string): boolean {
  return terminalId.trim().length > 0;
}

function terminalThreadKey(threadRef: ScopedThreadRef): string {
  return scopedThreadKey(threadRef);
}

function terminalEventBufferKey(threadRef: ScopedThreadRef, terminalId: string): string {
  return `${terminalThreadKey(threadRef)}\u0000${terminalId}`;
}

function copyTerminalGroups(groups: ThreadTerminalGroup[]): ThreadTerminalGroup[] {
  return groups.map((group) => ({
    id: group.id,
    terminalIds: [...group.terminalIds],
  }));
}

function appendTerminalEventEntry(
  terminalEventEntriesByKey: Record<string, ReadonlyArray<TerminalEventEntry>>,
  nextTerminalEventId: number,
  threadRef: ScopedThreadRef,
  event: TerminalEvent,
) {
  const key = terminalEventBufferKey(threadRef, event.terminalId);
  const currentEntries = terminalEventEntriesByKey[key] ?? EMPTY_TERMINAL_EVENT_ENTRIES;
  const nextEntry: TerminalEventEntry = {
    id: nextTerminalEventId,
    event,
  };
  const nextEntries =
    currentEntries.length >= MAX_TERMINAL_EVENT_BUFFER
      ? [...currentEntries.slice(1), nextEntry]
      : [...currentEntries, nextEntry];

  return {
    terminalEventEntriesByKey: {
      ...terminalEventEntriesByKey,
      [key]: nextEntries,
    },
    nextTerminalEventId: nextTerminalEventId + 1,
  };
}

function launchContextFromStartEvent(
  event: Extract<TerminalEvent, { type: "started" | "restarted" }>,
): ThreadTerminalLaunchContext {
  return {
    cwd: event.snapshot.cwd,
    worktreePath: event.snapshot.worktreePath,
  };
}

function upsertTerminalIntoGroups(
  state: ThreadTerminalState,
  terminalId: string,
  mode: "split" | "new",
): ThreadTerminalState {
  const normalized = normalizeThreadTerminalState(state);
  if (!isValidTerminalId(terminalId)) {
    return normalized;
  }

  const isNewTerminal = !normalized.terminalIds.includes(terminalId);
  const terminalIds = isNewTerminal
    ? [...normalized.terminalIds, terminalId]
    : normalized.terminalIds;
  const terminalGroups = copyTerminalGroups(normalized.terminalGroups);

  const existingGroupIndex = findGroupIndexByTerminalId(terminalGroups, terminalId);
  if (existingGroupIndex >= 0) {
    terminalGroups[existingGroupIndex]!.terminalIds = terminalGroups[
      existingGroupIndex
    ]!.terminalIds.filter((id) => id !== terminalId);
    if (terminalGroups[existingGroupIndex]!.terminalIds.length === 0) {
      terminalGroups.splice(existingGroupIndex, 1);
    }
  }

  if (mode === "new") {
    const usedGroupIds = new Set(terminalGroups.map((group) => group.id));
    const nextGroupId = assignUniqueGroupId(fallbackGroupId(terminalId), usedGroupIds);
    terminalGroups.push({ id: nextGroupId, terminalIds: [terminalId] });
    return normalizeThreadTerminalState({
      ...normalized,
      terminalOpen: true,
      terminalIds,
      activeTerminalId: terminalId,
      terminalGroups,
      activeTerminalGroupId: nextGroupId,
    });
  }

  let activeGroupIndex = terminalGroups.findIndex(
    (group) => group.id === normalized.activeTerminalGroupId,
  );
  if (activeGroupIndex < 0) {
    activeGroupIndex = findGroupIndexByTerminalId(terminalGroups, normalized.activeTerminalId);
  }
  if (activeGroupIndex < 0) {
    const usedGroupIds = new Set(terminalGroups.map((group) => group.id));
    const nextGroupId = assignUniqueGroupId(
      fallbackGroupId(normalized.activeTerminalId),
      usedGroupIds,
    );
    terminalGroups.push({ id: nextGroupId, terminalIds: [normalized.activeTerminalId] });
    activeGroupIndex = terminalGroups.length - 1;
  }

  const destinationGroup = terminalGroups[activeGroupIndex];
  if (!destinationGroup) {
    return normalized;
  }

  if (
    isNewTerminal &&
    !destinationGroup.terminalIds.includes(terminalId) &&
    destinationGroup.terminalIds.length >= MAX_TERMINALS_PER_GROUP
  ) {
    return normalized;
  }

  if (!destinationGroup.terminalIds.includes(terminalId)) {
    const anchorIndex = destinationGroup.terminalIds.indexOf(normalized.activeTerminalId);
    if (anchorIndex >= 0) {
      destinationGroup.terminalIds.splice(anchorIndex + 1, 0, terminalId);
    } else {
      destinationGroup.terminalIds.push(terminalId);
    }
  }

  return normalizeThreadTerminalState({
    ...normalized,
    terminalOpen: true,
    terminalIds,
    activeTerminalId: terminalId,
    terminalGroups,
    activeTerminalGroupId: destinationGroup.id,
  });
}

function setThreadTerminalOpen(state: ThreadTerminalState, open: boolean): ThreadTerminalState {
  const normalized = normalizeThreadTerminalState(state);
  if (normalized.terminalOpen === open) return normalized;
  return { ...normalized, terminalOpen: open };
}

function setThreadTerminalHeight(state: ThreadTerminalState, height: number): ThreadTerminalState {
  const normalized = normalizeThreadTerminalState(state);
  if (!Number.isFinite(height) || height <= 0 || normalized.terminalHeight === height) {
    return normalized;
  }
  return { ...normalized, terminalHeight: height };
}

/** Records the shell a terminal runs in; null for the node's default shell. */
function setThreadTerminalShell(
  state: ThreadTerminalState,
  terminalId: string,
  shell: string | null,
): ThreadTerminalState {
  const normalized = normalizeThreadTerminalState(state);
  if (!normalized.terminalIds.includes(terminalId)) return normalized;
  if ((normalized.terminalShells?.[terminalId] ?? null) === shell) return normalized;
  const { [terminalId]: _previous, ...others } = normalized.terminalShells ?? {};
  return normalizeThreadTerminalState({
    ...normalized,
    terminalShells: shell === null ? others : { ...others, [terminalId]: shell },
  });
}

function splitThreadTerminal(
  state: ThreadTerminalState,
  terminalId: string,
  shell: string | null = null,
): ThreadTerminalState {
  return setThreadTerminalShell(
    upsertTerminalIntoGroups(state, terminalId, "split"),
    terminalId,
    shell,
  );
}

function newThreadTerminal(
  state: ThreadTerminalState,
  terminalId: string,
  shell: string | null = null,
): ThreadTerminalState {
  return setThreadTerminalShell(
    upsertTerminalIntoGroups(state, terminalId, "new"),
    terminalId,
    shell,
  );
}

/** The shell a thread's terminal runs in, from the client's record; null for the default. */
export function selectThreadTerminalShell(
  state: Pick<ThreadTerminalState, "terminalShells">,
  terminalId: string,
): string | null {
  return state.terminalShells?.[terminalId] ?? null;
}

/** Adds a terminal the server reports as running without opening or focusing it. */
function registerThreadTerminal(
  state: ThreadTerminalState,
  terminalId: string,
): ThreadTerminalState {
  const normalized = normalizeThreadTerminalState(state);
  if (normalized.terminalIds.includes(terminalId)) return normalized;
  const added = newThreadTerminal(normalized, terminalId);
  return normalizeThreadTerminalState({
    ...added,
    terminalOpen: normalized.terminalOpen,
    activeTerminalId: normalized.activeTerminalId,
    activeTerminalGroupId: normalized.activeTerminalGroupId,
  });
}

function setThreadActiveTerminal(
  state: ThreadTerminalState,
  terminalId: string,
): ThreadTerminalState {
  const normalized = normalizeThreadTerminalState(state);
  if (!normalized.terminalIds.includes(terminalId)) {
    return normalized;
  }
  const activeTerminalGroupId =
    normalized.terminalGroups.find((group) => group.terminalIds.includes(terminalId))?.id ??
    normalized.activeTerminalGroupId;
  if (
    normalized.activeTerminalId === terminalId &&
    normalized.activeTerminalGroupId === activeTerminalGroupId
  ) {
    return normalized;
  }
  return {
    ...normalized,
    activeTerminalId: terminalId,
    activeTerminalGroupId,
  };
}

function closeThreadTerminal(state: ThreadTerminalState, terminalId: string): ThreadTerminalState {
  const normalized = normalizeThreadTerminalState(state);
  if (!normalized.terminalIds.includes(terminalId)) {
    return normalized;
  }

  const remainingTerminalIds = normalized.terminalIds.filter((id) => id !== terminalId);
  if (remainingTerminalIds.length === 0) {
    return createDefaultThreadTerminalState();
  }

  const closedTerminalIndex = normalized.terminalIds.indexOf(terminalId);
  const nextActiveTerminalId =
    normalized.activeTerminalId === terminalId
      ? (remainingTerminalIds[Math.min(closedTerminalIndex, remainingTerminalIds.length - 1)] ??
        remainingTerminalIds[0] ??
        DEFAULT_THREAD_TERMINAL_ID)
      : normalized.activeTerminalId;

  const terminalGroups = normalized.terminalGroups
    .map((group) => ({
      ...group,
      terminalIds: group.terminalIds.filter((id) => id !== terminalId),
    }))
    .filter((group) => group.terminalIds.length > 0);

  const nextActiveTerminalGroupId =
    terminalGroups.find((group) => group.terminalIds.includes(nextActiveTerminalId))?.id ??
    terminalGroups[0]?.id ??
    fallbackGroupId(nextActiveTerminalId);

  return normalizeThreadTerminalState({
    ...(normalized.terminalShells !== undefined
      ? { terminalShells: normalized.terminalShells }
      : {}),
    terminalOpen: normalized.terminalOpen,
    terminalHeight: normalized.terminalHeight,
    terminalIds: remainingTerminalIds,
    runningTerminalIds: normalized.runningTerminalIds.filter((id) => id !== terminalId),
    activeTerminalId: nextActiveTerminalId,
    terminalGroups,
    activeTerminalGroupId: nextActiveTerminalGroupId,
  });
}

function setThreadTerminalActivity(
  state: ThreadTerminalState,
  terminalId: string,
  hasRunningSubprocess: boolean,
): ThreadTerminalState {
  const normalized = normalizeThreadTerminalState(state);
  if (!normalized.terminalIds.includes(terminalId)) {
    return normalized;
  }
  const alreadyRunning = normalized.runningTerminalIds.includes(terminalId);
  if (hasRunningSubprocess === alreadyRunning) {
    return normalized;
  }
  const runningTerminalIds = new Set(normalized.runningTerminalIds);
  if (hasRunningSubprocess) {
    runningTerminalIds.add(terminalId);
  } else {
    runningTerminalIds.delete(terminalId);
  }
  return { ...normalized, runningTerminalIds: [...runningTerminalIds] };
}

export function selectThreadTerminalState(
  terminalStateByThreadKey: Record<string, ThreadTerminalState>,
  threadRef: ScopedThreadRef | null | undefined,
): ThreadTerminalState {
  if (!threadRef || threadRef.threadId.length === 0) {
    return getDefaultThreadTerminalState();
  }
  return terminalStateByThreadKey[terminalThreadKey(threadRef)] ?? getDefaultThreadTerminalState();
}

function updateTerminalStateByThreadKey(
  terminalStateByThreadKey: Record<string, ThreadTerminalState>,
  threadRef: ScopedThreadRef,
  updater: (state: ThreadTerminalState) => ThreadTerminalState,
): Record<string, ThreadTerminalState> {
  if (threadRef.threadId.length === 0) {
    return terminalStateByThreadKey;
  }

  const threadKey = terminalThreadKey(threadRef);
  const current = selectThreadTerminalState(terminalStateByThreadKey, threadRef);
  const next = updater(current);
  if (next === current) {
    return terminalStateByThreadKey;
  }

  if (isDefaultThreadTerminalState(next)) {
    if (terminalStateByThreadKey[threadKey] === undefined) {
      return terminalStateByThreadKey;
    }
    const { [threadKey]: _removed, ...rest } = terminalStateByThreadKey;
    return rest;
  }

  return {
    ...terminalStateByThreadKey,
    [threadKey]: next,
  };
}

export function selectTerminalEventEntries(
  terminalEventEntriesByKey: Record<string, ReadonlyArray<TerminalEventEntry>>,
  threadRef: ScopedThreadRef | null | undefined,
  terminalId: string,
): ReadonlyArray<TerminalEventEntry> {
  if (!threadRef || threadRef.threadId.length === 0 || terminalId.trim().length === 0) {
    return EMPTY_TERMINAL_EVENT_ENTRIES;
  }
  return (
    terminalEventEntriesByKey[terminalEventBufferKey(threadRef, terminalId)] ??
    EMPTY_TERMINAL_EVENT_ENTRIES
  );
}

export interface TerminalStateStoreState {
  terminalStateByThreadKey: Record<string, ThreadTerminalState>;
  terminalLaunchContextByThreadKey: Record<string, ThreadTerminalLaunchContext>;
  terminalEventEntriesByKey: Record<string, ReadonlyArray<TerminalEventEntry>>;
  terminalEventReconciliationByKey: Record<string, TerminalReconciliationState>;
  /**
   * Terminals whose id starts with this prefix register without opening the
   * drawer when they start (a first send's setup script, which its setup row
   * reports instead). Not persisted.
   */
  quietTerminalStartPrefixByThreadKey: Record<string, string>;
  nextTerminalEventId: number;
  setTerminalOpen: (threadRef: ScopedThreadRef, open: boolean) => void;
  setQuietTerminalStart: (threadRef: ScopedThreadRef, prefix: string | null) => void;
  setTerminalHeight: (threadRef: ScopedThreadRef, height: number) => void;
  /** `shell`: a profile from the node's `terminalShells`; absent for its default shell. */
  splitTerminal: (threadRef: ScopedThreadRef, terminalId: string, shell?: string | null) => void;
  newTerminal: (threadRef: ScopedThreadRef, terminalId: string, shell?: string | null) => void;
  ensureTerminal: (
    threadRef: ScopedThreadRef,
    terminalId: string,
    options?: {
      /** Opens the drawer; otherwise it stays as it was. */
      open?: boolean;
      /** Focuses the terminal (default true). */
      active?: boolean;
    },
  ) => void;
  setActiveTerminal: (threadRef: ScopedThreadRef, terminalId: string) => void;
  closeTerminal: (threadRef: ScopedThreadRef, terminalId: string) => void;
  /** Forget one closed session's buffered events and reconciliation, leaving its siblings. */
  clearTerminalEventHistory: (threadRef: ScopedThreadRef, terminalId: string) => void;
  setTerminalLaunchContext: (
    threadRef: ScopedThreadRef,
    context: ThreadTerminalLaunchContext,
  ) => void;
  clearTerminalLaunchContext: (threadRef: ScopedThreadRef) => void;
  setTerminalActivity: (
    threadRef: ScopedThreadRef,
    terminalId: string,
    hasRunningSubprocess: boolean,
  ) => void;
  recordTerminalEvent: (threadRef: ScopedThreadRef, event: TerminalEvent) => void;
  applyTerminalEvent: (threadRef: ScopedThreadRef, event: TerminalEvent) => void;
  clearTerminalState: (threadRef: ScopedThreadRef) => void;
  removeTerminalState: (threadRef: ScopedThreadRef) => void;
  removeOrphanedTerminalStates: (activeThreadKeys: Set<string>) => void;
}

export function createTerminalStateStore(options?: {
  readonly storage?: TerminalStateStorage;
  readonly observability?: TerminalStoreObservability;
}) {
  const storage = options?.storage ?? createMemoryStorage();
  const observability = options?.observability ?? NOOP_OBSERVABILITY;
  return create<TerminalStateStoreState>()(
    persist(
      (set) => {
        const updateTerminal = (
          threadRef: ScopedThreadRef,
          updater: (state: ThreadTerminalState) => ThreadTerminalState,
        ) => {
          set((state) => {
            const nextTerminalStateByThreadKey = updateTerminalStateByThreadKey(
              state.terminalStateByThreadKey,
              threadRef,
              updater,
            );
            if (nextTerminalStateByThreadKey === state.terminalStateByThreadKey) {
              return state;
            }
            return {
              terminalStateByThreadKey: nextTerminalStateByThreadKey,
            };
          });
        };

        return {
          terminalStateByThreadKey: {},
          terminalLaunchContextByThreadKey: {},
          terminalEventEntriesByKey: {},
          nextTerminalEventId: 1,
          terminalEventReconciliationByKey: {},
          quietTerminalStartPrefixByThreadKey: {},
          setTerminalOpen: (threadRef, open) =>
            updateTerminal(threadRef, (state) => setThreadTerminalOpen(state, open)),
          setQuietTerminalStart: (threadRef, prefix) =>
            set((state) => {
              const threadKey = terminalThreadKey(threadRef);
              if ((state.quietTerminalStartPrefixByThreadKey[threadKey] ?? null) === prefix) {
                return state;
              }
              const next = { ...state.quietTerminalStartPrefixByThreadKey };
              if (prefix === null) delete next[threadKey];
              else next[threadKey] = prefix;
              return { quietTerminalStartPrefixByThreadKey: next };
            }),
          setTerminalHeight: (threadRef, height) =>
            updateTerminal(threadRef, (state) => setThreadTerminalHeight(state, height)),
          splitTerminal: (threadRef, terminalId, shell) =>
            updateTerminal(threadRef, (state) =>
              splitThreadTerminal(state, terminalId, shell ?? null),
            ),
          newTerminal: (threadRef, terminalId, shell) =>
            updateTerminal(threadRef, (state) =>
              newThreadTerminal(state, terminalId, shell ?? null),
            ),
          ensureTerminal: (threadRef, terminalId, options) =>
            updateTerminal(threadRef, (state) => {
              let nextState = state;
              if (!state.terminalIds.includes(terminalId)) {
                nextState = newThreadTerminal(nextState, terminalId);
              }
              if (options?.active === false) {
                nextState = {
                  ...nextState,
                  activeTerminalId: state.activeTerminalId,
                  activeTerminalGroupId: state.activeTerminalGroupId,
                };
              }
              if (options?.active ?? true) {
                nextState = setThreadActiveTerminal(nextState, terminalId);
              }
              if (options?.open) {
                nextState = setThreadTerminalOpen(nextState, true);
              } else if (nextState.terminalOpen !== state.terminalOpen) {
                // Adding a terminal opens the drawer; only `open: true` may do that here.
                nextState = { ...nextState, terminalOpen: state.terminalOpen };
              }
              return normalizeThreadTerminalState(nextState);
            }),
          setActiveTerminal: (threadRef, terminalId) =>
            updateTerminal(threadRef, (state) => setThreadActiveTerminal(state, terminalId)),
          closeTerminal: (threadRef, terminalId) =>
            updateTerminal(threadRef, (state) => closeThreadTerminal(state, terminalId)),
          clearTerminalEventHistory: (threadRef, terminalId) =>
            set((state) => {
              const key = terminalEventBufferKey(threadRef, terminalId);
              if (
                state.terminalEventEntriesByKey[key] === undefined &&
                state.terminalEventReconciliationByKey[key] === undefined
              ) {
                return state;
              }
              const { [key]: _entries, ...terminalEventEntriesByKey } =
                state.terminalEventEntriesByKey;
              const { [key]: _reconciliation, ...terminalEventReconciliationByKey } =
                state.terminalEventReconciliationByKey;
              return { terminalEventEntriesByKey, terminalEventReconciliationByKey };
            }),
          setTerminalLaunchContext: (threadRef, context) =>
            set((state) => ({
              terminalLaunchContextByThreadKey: {
                ...state.terminalLaunchContextByThreadKey,
                [terminalThreadKey(threadRef)]: context,
              },
            })),
          clearTerminalLaunchContext: (threadRef) =>
            set((state) => {
              const threadKey = terminalThreadKey(threadRef);
              if (!state.terminalLaunchContextByThreadKey[threadKey]) {
                return state;
              }
              const { [threadKey]: _removed, ...rest } = state.terminalLaunchContextByThreadKey;
              return { terminalLaunchContextByThreadKey: rest };
            }),
          setTerminalActivity: (threadRef, terminalId, hasRunningSubprocess) =>
            updateTerminal(threadRef, (state) =>
              setThreadTerminalActivity(state, terminalId, hasRunningSubprocess),
            ),
          recordTerminalEvent: (threadRef, event) => {
            const perfEnabled = observability.enabled();
            const startedAt = perfEnabled ? observability.now() : 0;
            set((state) =>
              appendTerminalEventEntry(
                state.terminalEventEntriesByKey,
                state.nextTerminalEventId,
                threadRef,
                event,
              ),
            );
            if (perfEnabled) {
              observability.record(
                "web.terminal.store.events.record",
                event,
                observability.now() - startedAt,
              );
            }
          },
          applyTerminalEvent: (threadRef, event) => {
            const perfEnabled = observability.enabled();
            const startedAt = perfEnabled ? observability.now() : 0;
            set((state) => {
              const threadKey = terminalThreadKey(threadRef);
              const eventKey = terminalEventBufferKey(threadRef, event.terminalId);
              const reconciliation = reconcileTerminalEvent(
                state.terminalEventReconciliationByKey[eventKey] ?? {},
                event,
              );
              if (!reconciliation) return state;
              let nextTerminalStateByThreadKey = state.terminalStateByThreadKey;
              let nextTerminalLaunchContextByThreadKey = state.terminalLaunchContextByThreadKey;

              if (event.type === "started" || event.type === "restarted") {
                const replay = isTerminalReplayEvent(event);
                const quietPrefix = state.quietTerminalStartPrefixByThreadKey[threadKey];
                // A terminal the agent opened appears as a tab; the user opens it when they want.
                const quiet =
                  (quietPrefix !== undefined && event.terminalId.startsWith(quietPrefix)) ||
                  isAgentTerminalId(event.terminalId);
                nextTerminalStateByThreadKey = updateTerminalStateByThreadKey(
                  nextTerminalStateByThreadKey,
                  threadRef,
                  (current) => {
                    // Catch-up for a session that kept running (e.g. behind a closed
                    // drawer) is not a start: it must not reopen or refocus anything.
                    // The node says which shell it started; another client may have chosen it.
                    const learnShell = (state: ThreadTerminalState) =>
                      event.snapshot.shell === undefined
                        ? state
                        : setThreadTerminalShell(state, event.terminalId, event.snapshot.shell);
                    if (replay || quiet) {
                      return learnShell(registerThreadTerminal(current, event.terminalId));
                    }
                    let nextState = current;
                    if (!current.terminalIds.includes(event.terminalId)) {
                      nextState = newThreadTerminal(nextState, event.terminalId);
                    }
                    nextState = setThreadActiveTerminal(nextState, event.terminalId);
                    nextState = setThreadTerminalOpen(nextState, true);
                    return normalizeThreadTerminalState(learnShell(nextState));
                  },
                );
                nextTerminalLaunchContextByThreadKey = {
                  ...nextTerminalLaunchContextByThreadKey,
                  [threadKey]: launchContextFromStartEvent(event),
                };
              }

              const hasRunningSubprocess = terminalRunningSubprocessFromEvent(event);
              if (hasRunningSubprocess !== null) {
                nextTerminalStateByThreadKey = updateTerminalStateByThreadKey(
                  nextTerminalStateByThreadKey,
                  threadRef,
                  (current) =>
                    setThreadTerminalActivity(current, event.terminalId, hasRunningSubprocess),
                );
              }

              const nextEventState = appendTerminalEventEntry(
                state.terminalEventEntriesByKey,
                state.nextTerminalEventId,
                threadRef,
                event,
              );

              return {
                terminalStateByThreadKey: nextTerminalStateByThreadKey,
                terminalLaunchContextByThreadKey: nextTerminalLaunchContextByThreadKey,
                ...nextEventState,
                terminalEventReconciliationByKey: {
                  ...state.terminalEventReconciliationByKey,
                  [eventKey]: reconciliation,
                },
              };
            });
            if (perfEnabled) {
              observability.record(
                "web.terminal.store.events.apply",
                event,
                observability.now() - startedAt,
              );
            }
          },
          clearTerminalState: (threadRef) =>
            set((state) => {
              const threadKey = terminalThreadKey(threadRef);
              const nextTerminalStateByThreadKey = updateTerminalStateByThreadKey(
                state.terminalStateByThreadKey,
                threadRef,
                () => createDefaultThreadTerminalState(),
              );
              const hadLaunchContext =
                state.terminalLaunchContextByThreadKey[threadKey] !== undefined;
              const { [threadKey]: _removed, ...remainingLaunchContexts } =
                state.terminalLaunchContextByThreadKey;
              const nextTerminalEventEntriesByKey = { ...state.terminalEventEntriesByKey };
              const nextReconciliation = { ...state.terminalEventReconciliationByKey };
              let removedEventEntries = false;
              for (const key of Object.keys(nextTerminalEventEntriesByKey)) {
                if (key.startsWith(`${threadKey}\u0000`)) {
                  delete nextTerminalEventEntriesByKey[key];
                  delete nextReconciliation[key];
                  removedEventEntries = true;
                }
              }
              if (
                nextTerminalStateByThreadKey === state.terminalStateByThreadKey &&
                !hadLaunchContext &&
                !removedEventEntries
              ) {
                return state;
              }
              return {
                terminalStateByThreadKey: nextTerminalStateByThreadKey,
                terminalLaunchContextByThreadKey: remainingLaunchContexts,
                terminalEventEntriesByKey: nextTerminalEventEntriesByKey,
                terminalEventReconciliationByKey: nextReconciliation,
              };
            }),
          removeTerminalState: (threadRef) =>
            set((state) => {
              const threadKey = terminalThreadKey(threadRef);
              const hadTerminalState = state.terminalStateByThreadKey[threadKey] !== undefined;
              const hadLaunchContext =
                state.terminalLaunchContextByThreadKey[threadKey] !== undefined;
              const nextTerminalEventEntriesByKey = { ...state.terminalEventEntriesByKey };
              const nextReconciliation = { ...state.terminalEventReconciliationByKey };
              let removedEventEntries = false;
              for (const key of Object.keys(nextTerminalEventEntriesByKey)) {
                if (key.startsWith(`${threadKey}\u0000`)) {
                  delete nextTerminalEventEntriesByKey[key];
                  delete nextReconciliation[key];
                  removedEventEntries = true;
                }
              }
              if (!hadTerminalState && !hadLaunchContext && !removedEventEntries) {
                return state;
              }
              const nextTerminalStateByThreadKey = { ...state.terminalStateByThreadKey };
              delete nextTerminalStateByThreadKey[threadKey];
              const nextLaunchContexts = { ...state.terminalLaunchContextByThreadKey };
              delete nextLaunchContexts[threadKey];
              return {
                terminalStateByThreadKey: nextTerminalStateByThreadKey,
                terminalLaunchContextByThreadKey: nextLaunchContexts,
                terminalEventEntriesByKey: nextTerminalEventEntriesByKey,
                terminalEventReconciliationByKey: nextReconciliation,
              };
            }),
          removeOrphanedTerminalStates: (activeThreadKeys) =>
            set((state) => {
              const orphanedIds = Object.keys(state.terminalStateByThreadKey).filter(
                (key) => !activeThreadKeys.has(key),
              );
              const orphanedLaunchContextIds = Object.keys(
                state.terminalLaunchContextByThreadKey,
              ).filter((key) => !activeThreadKeys.has(key));
              const nextTerminalEventEntriesByKey = { ...state.terminalEventEntriesByKey };
              const nextReconciliation = { ...state.terminalEventReconciliationByKey };
              let removedEventEntries = false;
              for (const key of Object.keys(nextTerminalEventEntriesByKey)) {
                const [threadKey] = key.split("\u0000");
                if (threadKey && !activeThreadKeys.has(threadKey)) {
                  delete nextTerminalEventEntriesByKey[key];
                  delete nextReconciliation[key];
                  removedEventEntries = true;
                }
              }
              if (
                orphanedIds.length === 0 &&
                orphanedLaunchContextIds.length === 0 &&
                !removedEventEntries
              ) {
                return state;
              }
              const next = { ...state.terminalStateByThreadKey };
              for (const id of orphanedIds) {
                delete next[id];
              }
              const nextLaunchContexts = { ...state.terminalLaunchContextByThreadKey };
              for (const id of orphanedLaunchContextIds) {
                delete nextLaunchContexts[id];
              }
              return {
                terminalStateByThreadKey: next,
                terminalLaunchContextByThreadKey: nextLaunchContexts,
                terminalEventEntriesByKey: nextTerminalEventEntriesByKey,
                terminalEventReconciliationByKey: nextReconciliation,
              };
            }),
        };
      },
      {
        name: TERMINAL_STATE_STORAGE_KEY,
        version: 2,
        storage: skipUnchangedPersistedState(createJSONStorage(() => storage)),
        migrate: migratePersistedTerminalStateStoreState,
        partialize: (state) => ({
          terminalStateByThreadKey: state.terminalStateByThreadKey,
        }),
      },
    ),
  );
}

export type TerminalStateStore = ReturnType<typeof createTerminalStateStore>;
