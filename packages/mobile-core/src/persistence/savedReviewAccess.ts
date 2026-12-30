import { hostedHubStore } from "@ryco/client-runtime/authorization";
import type { createSavedEnvironmentCatalog } from "@ryco/client-runtime/connection";
import type { EnvironmentId, NodeSessionRole } from "@ryco/contracts";

import type { SavedSessionHints } from "../connection/savedSessionHints.ts";
import { getCachedHubNodeRoster, subscribeCachedHubNodeRoster } from "../hostedHub/nodeRoster.ts";
import { getMobileHostedConfig } from "../hostedHub/runtimeConfig.ts";
import { savedReviewAuthority } from "./offlineReviews.ts";

/** What this phone knows of the machines it is paired with, for `savedReviewAuthority`. */
export interface ReviewAccess {
  readonly hubOrigin: () => string | null;
  readonly paired: (
    environmentId: EnvironmentId,
  ) => Parameters<typeof savedReviewAuthority>[0]["paired"];
  readonly subscribe: (onChange: () => void) => () => void;
}

type Catalog = ReturnType<typeof createSavedEnvironmentCatalog>;

/**
 * `hints` say which role a machine last answered with. Without them a phone that starts without a
 * connection does not know it, and shows nothing of what it kept.
 */
export function catalogReviewAccess(
  catalog: Pick<Catalog, "get" | "registryStore" | "runtimeStore">,
  hints?: Pick<SavedSessionHints, "read">,
): ReviewAccess {
  const listeners = new Set<() => void>();
  const remembered = new Map<EnvironmentId, NodeSessionRole | null>();
  const rememberedRole = (id: EnvironmentId) => {
    const known = remembered.get(id);
    if (known !== undefined || hints === undefined) return known ?? null;
    remembered.set(id, null);
    void hints.read(id).then(
      (session) => {
        if (!session?.role) return;
        remembered.set(id, session.role);
        for (const listener of listeners) listener();
      },
      () => undefined,
    );
    return null;
  };
  return {
    hubOrigin: () => getMobileHostedConfig()?.hubOrigin ?? null,
    paired: (id) => {
      const record = catalog.get(id);
      if (!record) return null;
      const runtime = catalog.runtimeStore.getState().byId[id];
      // A machine that rejected this phone's pairing has taken the role back.
      if (runtime?.role) remembered.set(id, runtime.role);
      const role =
        runtime?.role ?? (runtime?.authState === "requires-auth" ? null : rememberedRole(id));
      return { createdAt: record.createdAt, role };
    },
    subscribe: (onChange) => {
      listeners.add(onChange);
      const stopRecords = catalog.registryStore.subscribe(onChange);
      const stopRuntime = catalog.runtimeStore.subscribe(onChange);
      return () => {
        listeners.delete(onChange);
        stopRecords();
        stopRuntime();
      };
    },
  };
}

/** Who may read the patches kept from a machine, for `createOfflineReviewStore`. */
export const createReviewAuthority = (access: ReviewAccess | undefined) => ({
  readAuthority: (environmentId: string): string | false | null => {
    if (!access) return null;
    const state = hostedHubStore.getState();
    const node = state.nodes.find((row) => row.environmentId === environmentId);
    const cached = getCachedHubNodeRoster().find((row) => row.environmentId === environmentId);
    const accountId =
      state.accountStatus === "authenticated" || state.accountStatus === "unavailable"
        ? (state.account?.id ?? null)
        : null;
    return savedReviewAuthority({
      paired: access.paired(environmentId as EnvironmentId),
      accountId,
      hubOrigin: accountId ? access.hubOrigin() : null,
      node:
        node ??
        (cached && state.directoryStatus !== "ready" ? { ...cached, id: cached.nodeId } : null),
    });
  },
  subscribeAuthority: (onChange: () => void) => {
    const stopHosted = hostedHubStore.subscribe(onChange);
    const stopRoster = subscribeCachedHubNodeRoster(onChange);
    const stopPairing = access?.subscribe(onChange);
    return () => {
      stopHosted();
      stopRoster();
      stopPairing?.();
    };
  },
});
