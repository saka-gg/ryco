import type { SnapshotDb } from "../persistence/snapshotDb.ts";
import {
  decodeStoredHubNodeRoster,
  encodeStoredHubNodeRoster,
  HUB_NODE_ROSTER_SCHEMA_VERSION,
  type CachedHubNodeRecord,
} from "./nodeRoster.ts";

const WRITE_DELAY_MS = 1_000;

/**
 * The roster as it outlives the app, in the row both phone apps read. It names
 * the machines whose content this phone holds, so it is what a later run goes
 * by to remove the content of one that is gone.
 */
export function createHubRosterStorage(input: {
  readonly db: Pick<SnapshotDb, "loadHubNodeRoster" | "saveHubNodeRoster">;
  readonly now: () => number;
  readonly writeDelayMs?: number | undefined;
}) {
  const { db, now, writeDelayMs = WRITE_DELAY_MS } = input;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let waiting: ReadonlyArray<CachedHubNodeRecord> | null = null;
  let storedMachines = new Set<string>();

  const flush = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (waiting === null) return;
    const nodes = waiting;
    waiting = null;
    storedMachines = new Set(nodes.map((node) => node.environmentId));
    void db
      .saveHubNodeRoster({
        schemaVersion: HUB_NODE_ROSTER_SCHEMA_VERSION,
        payload: encodeStoredHubNodeRoster(nodes),
        updatedAt: now(),
      })
      .catch((error: unknown) => console.warn("The Hub machines could not be saved.", error));
  };

  return {
    /** What an earlier run stored; empty when nothing readable is. Rejects when storage fails. */
    load: async (): Promise<ReadonlyArray<CachedHubNodeRecord>> => {
      const stored = await db.loadHubNodeRoster();
      const nodes = (stored && decodeStoredHubNodeRoster(stored.payload)) ?? [];
      storedMachines = new Set(nodes.map((node) => node.environmentId));
      return nodes;
    },
    /**
     * Presence changes with every poll and is written with a delay. A machine
     * that is new, or a cleared roster, is written at once: nothing may be kept
     * of a machine the stored roster does not name, and an ended account's
     * machines are not to be found again.
     */
    save: (nodes: ReadonlyArray<CachedHubNodeRecord>): void => {
      waiting = nodes;
      if (nodes.length === 0 || nodes.some((node) => !storedMachines.has(node.environmentId))) {
        flush();
      } else {
        timer ??= setTimeout(flush, writeDelayMs);
      }
    },
    /** Drops a write that waits, as the app stops. */
    dispose: (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      waiting = null;
    },
  };
}

export type HubRosterStorage = ReturnType<typeof createHubRosterStorage>;
