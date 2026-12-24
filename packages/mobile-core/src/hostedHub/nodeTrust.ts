import { hostedHubStore } from "@ryco/client-runtime/authorization";
import type { WorkspaceNativeTrustState } from "@ryco/client-runtime/state/workspace";

import { subscribeAll } from "../bridge/source.ts";
import {
  resolveAuthoritativeNativeNodeTrust,
  type NativeNodeTrustTarget,
} from "../features/chats/model/nativeNodeEligibilityModel.ts";
import {
  authoritativeNodeTrustSourceRevision,
  readAuthoritativeNodeTrustSource,
  subscribeAuthoritativeNodeTrustSource,
} from "./authoritativeNodeTrustSource.ts";
import {
  getMobileNativeE2eeEnrollmentState,
  subscribeMobileNativeE2eeEnrollment,
} from "./e2eeEnrollment.ts";

export type NodeTrustByEnvironment = ReadonlyMap<string, WorkspaceNativeTrustState>;

/** How far each node is trusted right now, for the account that is signed in. */
export async function resolveCurrentNodeTrust(
  targets: ReadonlyArray<NativeNodeTrustTarget>,
): Promise<NodeTrustByEnvironment> {
  const source = readAuthoritativeNodeTrustSource();
  const enrollment = getMobileNativeE2eeEnrollmentState();
  const accountId = hostedHubStore.getState().account?.id ?? null;
  const hubOrigin = source?.hubOrigin() ?? null;
  return await resolveAuthoritativeNativeNodeTrust({
    scope:
      source === null || hubOrigin === null || accountId === null ? null : { hubOrigin, accountId },
    targets,
    classify: (selection) =>
      source === null
        ? Promise.reject(new Error("Trust source unavailable"))
        : source.classify(selection),
    pairing: (selection) => source?.pairing(selection) ?? false,
    // Before the hosted runtime loads there is no channel, so no identity change.
    identityConflictEnvironmentIds: new Set(
      targets
        .filter((target) => source?.identityChanged(target.environmentId) === true)
        .map((target) => target.environmentId),
    ),
    accountEnrollmentReady:
      enrollment.status === "ready" && enrollment.ready?.namespace.accountId === accountId,
  });
}

/**
 * The same answer kept current for a changing set of nodes, without React. A node is absent until
 * its first answer, an answer overtaken by a change is dropped, and none outlives its account.
 */
export function createNodeTrustStore(input: {
  readonly targets: () => ReadonlyArray<NativeNodeTrustTarget>;
  readonly subscribeTargets: (listener: () => void) => () => void;
}) {
  const listeners = new Set<() => void>();
  let trust: NodeTrustByEnvironment = new Map();
  let trustedFor: string | null = null;
  let evaluatedFor: string | null = null;
  let issued = 0;
  let stop: (() => void) | null = null;

  const evaluate = () => {
    const targets = input.targets();
    const enrollment = getMobileNativeE2eeEnrollmentState();
    const key = JSON.stringify([
      targets.map((target) => [target.environmentId, target.nodeId]),
      hostedHubStore.getState().account?.id ?? null,
      authoritativeNodeTrustSourceRevision(),
      enrollment.status,
      enrollment.generation,
    ]);
    if (key === evaluatedFor) return;
    evaluatedFor = key;
    const accountId = hostedHubStore.getState().account?.id ?? null;
    if (accountId !== trustedFor) {
      trustedFor = accountId;
      if (trust.size > 0) {
        trust = new Map();
        for (const listener of [...listeners]) listener();
      }
    }
    const attempt = ++issued;
    void resolveCurrentNodeTrust(targets).then((next) => {
      if (attempt !== issued) return;
      if (
        next.size === trust.size &&
        [...next].every(([environmentId, state]) => trust.get(environmentId) === state)
      ) {
        return;
      }
      trust = next;
      for (const listener of [...listeners]) listener();
    });
  };

  return {
    read: (): NodeTrustByEnvironment => trust,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      stop ??= subscribeAll(
        [
          input.subscribeTargets,
          (changed) => hostedHubStore.subscribe(changed),
          subscribeAuthoritativeNodeTrustSource,
          subscribeMobileNativeE2eeEnrollment,
        ],
        evaluate,
      );
      evaluate();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = null;
        // The next subscriber asks again: nothing was heard in between.
        evaluatedFor = null;
        issued += 1;
        trust = new Map();
      };
    },
  };
}
