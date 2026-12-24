import type { WorkspaceNativeTrustState } from "@ryco/client-runtime/state/workspace";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { useHostedHubStore } from "../../hostedHub/state";
import {
  authoritativeNodeTrustSourceRevision,
  subscribeAuthoritativeNodeTrustSource,
} from "@ryco/mobile-core/hostedHub/authoritativeNodeTrustSource";
import { resolveCurrentNodeTrust } from "@ryco/mobile-core/hostedHub/nodeTrust";
import {
  getMobileNativeE2eeEnrollmentState,
  subscribeMobileNativeE2eeEnrollment,
} from "@ryco/mobile-core/hostedHub/e2eeEnrollment";

export interface AuthoritativeNodeTrustTarget {
  readonly environmentId: string;
  readonly nodeId: string;
}

export function useAuthoritativeNodeTrust(
  targets: ReadonlyArray<AuthoritativeNodeTrustTarget>,
): ReadonlyMap<string, WorkspaceNativeTrustState> {
  const trustRevision = useSyncExternalStore(
    subscribeAuthoritativeNodeTrustSource,
    authoritativeNodeTrustSourceRevision,
    authoritativeNodeTrustSourceRevision,
  );
  const enrollment = useSyncExternalStore(
    subscribeMobileNativeE2eeEnrollment,
    getMobileNativeE2eeEnrollmentState,
    getMobileNativeE2eeEnrollmentState,
  );
  const accountId = useHostedHubStore((state) => state.account?.id ?? null);
  const targetKey = targets
    .map((target) => `${target.environmentId}\u0000${target.nodeId}`)
    .join("\u0001");
  const stableTargets = useMemo(
    () =>
      targetKey
        ? targetKey.split("\u0001").map((entry) => {
            const [environmentId = "", nodeId = ""] = entry.split("\u0000");
            return { environmentId, nodeId };
          })
        : [],
    [targetKey],
  );
  const [trust, setTrust] = useState<ReadonlyMap<string, WorkspaceNativeTrustState>>(
    () => new Map(targets.map((target) => [target.environmentId, "unknown"])),
  );

  useEffect(() => {
    let cancelled = false;
    void resolveCurrentNodeTrust(stableTargets).then((next) => {
      if (!cancelled) setTrust(next);
    });
    return () => {
      cancelled = true;
    };
  }, [accountId, enrollment, stableTargets, trustRevision]);

  return trust;
}
