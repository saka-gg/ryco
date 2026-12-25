import type { EnvironmentId } from "@ryco/contracts";

import {
  mobileHostedConnectionScopes,
  type MobileHostedScopeLeaseStore,
} from "./hostedConnectionScopes.ts";

export interface HostedWorkspaceDiscoveryCandidate {
  readonly environmentId: EnvironmentId;
  /** Authorized, trusted, online and not owned by the direct connection plane. */
  readonly eligible: boolean;
  /** This environment accepted its own current shell snapshot. */
  readonly ready: boolean;
  /** Its last attempt failed; the connection plane starts over after a delay while it is held. */
  readonly failed: boolean;
  /** It refuses this phone: asking again changes nothing. */
  readonly refused: boolean;
}

/**
 * Home's metadata demand for every machine at once, not one machine after
 * another: up to `limit` machines are held together, so their relay attempts
 * and shell snapshots overlap instead of queueing behind each other. All
 * actual connections still go through the shared demand executor and lifecycle
 * owner, which bound and order them.
 *
 * While the account lists no more machines than `limit`, each one stays held
 * for as long as Home is in view: a held machine is demanded, so a relay drop
 * reconnects it instead of leaving its rows cached until the next visit. With
 * more machines than slots a hold is disposable: it ends once its machine
 * accepted its own shell snapshot, and completed reads are remembered for this
 * visit so eviction under the connection bound cannot cycle through them. A
 * machine that fails while others wait for a slot gives its hold to the one
 * whose own failure is longest ago, one that never failed first, and queues
 * behind them: every machine keeps getting its turn, and one failure moves one
 * hold. When each is due is the connection plane's to say. A machine that
 * refuses this phone is not asked for while its refusal stands.
 */
export function createHostedWorkspaceDiscovery(
  retain: (environmentId: EnvironmentId) => () => void,
  limit: number,
) {
  const bound = Math.max(1, Math.floor(limit));
  let authority: string | null = null;
  let active = false;
  /** Held machines and their releases, in the order they were taken. */
  const held = new Map<EnvironmentId, () => void>();
  const completed = new Set<EnvironmentId>();
  /** When each one owed a read last failed, as a count of failures. */
  const failedAt = new Map<EnvironmentId, number>();
  let failures = 0;
  /** Those last seen failed, to tell a new failure from one still standing. */
  const failing = new Set<EnvironmentId>();
  /** Held machines whose attempt failed: their turn is over once another one waits. */
  const spent = new Set<EnvironmentId>();

  const release = (environmentId: EnvironmentId) => {
    const releaseHold = held.get(environmentId);
    held.delete(environmentId);
    spent.delete(environmentId);
    releaseHold?.();
  };

  const releaseAll = () => {
    for (const environmentId of Array.from(held.keys())) release(environmentId);
  };

  const forgetFailures = () => {
    failedAt.clear();
    failing.clear();
    spent.clear();
  };

  const reset = () => {
    releaseAll();
    authority = null;
    active = false;
    completed.clear();
    forgetFailures();
  };

  return {
    update(input: {
      readonly authority: string | null;
      readonly active: boolean;
      readonly candidates: ReadonlyArray<HostedWorkspaceDiscoveryCandidate>;
    }): void {
      if (input.authority !== authority) {
        reset();
        authority = input.authority;
      }
      const nextActive = input.active && authority !== null;
      if (nextActive && !active) {
        completed.clear();
        forgetFailures();
      }
      active = nextActive;
      if (!active) {
        releaseAll();
        return;
      }
      const eligibleIds = new Set(
        input.candidates
          .filter((candidate) => candidate.eligible)
          .map((node) => node.environmentId),
      );
      // A machine returning online, regaining access or leaving the direct
      // plane needs a fresh read, even if it completed an earlier discovery.
      for (const known of [completed, failedAt, failing]) {
        for (const environmentId of known.keys()) {
          if (!eligibleIds.has(environmentId)) known.delete(environmentId);
        }
      }
      for (const { environmentId, eligible, ready, failed } of input.candidates) {
        if (!eligible) continue;
        if (ready) completed.add(environmentId);
        if (!failed) failing.delete(environmentId);
        else if (!failing.has(environmentId)) {
          failing.add(environmentId);
          failures += 1;
          failedAt.set(environmentId, failures);
          if (held.has(environmentId)) spent.add(environmentId);
        }
      }
      const connectable = input.candidates.filter(
        (candidate) => candidate.eligible && !candidate.refused,
      );
      // Every machine fits a slot: all of them stay held. Otherwise only the
      // ones still owed a read are.
      const owed = (
        connectable.length <= bound
          ? connectable
          : connectable.filter((candidate) => !completed.has(candidate.environmentId))
      ).map((candidate) => candidate.environmentId);
      for (const environmentId of Array.from(held.keys())) {
        if (!owed.includes(environmentId)) release(environmentId);
      }
      const waiting = owed
        .filter((environmentId) => !held.has(environmentId))
        .toSorted((left, right) => (failedAt.get(left) ?? 0) - (failedAt.get(right) ?? 0));
      for (const environmentId of Array.from(spent)) {
        if (waiting.length > bound - held.size) release(environmentId);
      }
      for (const environmentId of waiting) {
        if (held.size >= bound) break;
        held.set(environmentId, retain(environmentId));
      }
    },
    /** The person asks again: no earlier failure counts against a machine's turn. */
    retry: forgetFailures,
    reset,
  };
}

/** A Tasks surface's pre-emptible task reads are not thread work: discovery runs beside them. */
export function hasMountedHostedWork(scopes: Pick<MobileHostedScopeLeaseStore, "list">): boolean {
  return scopes
    .list()
    .some(({ scope }) => scope.type !== "workspace-discovery" && scope.type !== "local-tasks");
}

export const retainWorkspaceDiscovery = (environmentId: EnvironmentId) =>
  mobileHostedConnectionScopes.retain(environmentId, { type: "workspace-discovery" });
