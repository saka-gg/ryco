import type {
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUpdatedPayload,
} from "@ryco/contracts";

/**
 * Whether one click may update this provider now: it is set up, behind its
 * latest release, the node can install that release itself, no update of it is
 * already queued or running, and it has no running turn (`busyInstanceIds`).
 */
export function isProviderUpdateEligible(
  provider: ServerProvider,
  busyInstanceIds: ReadonlyArray<ProviderInstanceId>,
): boolean {
  return (
    provider.enabled &&
    provider.installed &&
    provider.availability !== "unavailable" &&
    provider.status !== "disabled" &&
    provider.versionAdvisory?.status === "behind_latest" &&
    provider.versionAdvisory.canUpdate &&
    provider.updateState?.status !== "queued" &&
    provider.updateState?.status !== "running" &&
    !busyInstanceIds.includes(provider.instanceId)
  );
}

/**
 * Whether this set-up provider is behind its latest release but the node cannot
 * install it by itself, so someone at that machine has to
 * (`versionAdvisory.updateCommand` says how, when known).
 */
export function isProviderUpdateManual(provider: ServerProvider): boolean {
  return (
    provider.enabled &&
    provider.installed &&
    provider.availability !== "unavailable" &&
    provider.versionAdvisory?.status === "behind_latest" &&
    !provider.versionAdvisory.canUpdate
  );
}

/** The provider's installed and latest release as its version advisory reports them. */
export function providerUpdateVersions(provider: ServerProvider): {
  readonly fromVersion: string | null;
  readonly toVersion: string | null;
} {
  return {
    fromVersion: provider.versionAdvisory?.currentVersion ?? provider.version,
    toVersion: provider.versionAdvisory?.latestVersion ?? null,
  };
}

export type ProviderUpdateResultStatus = "succeeded" | "unchanged" | "failed" | "unknown";

/**
 * Reads one instance's result out of a `server.updateProvider` answer. Anything
 * but a terminal `updateState` is `unknown`: the install may still have run.
 */
export function readProviderUpdateResult(
  response: ServerProviderUpdatedPayload,
  target: { readonly instanceId: ProviderInstanceId; readonly driver: ProviderDriverKind },
): { readonly status: ProviderUpdateResultStatus; readonly message: string | null } {
  const updated = response.providers.find(
    (candidate) => candidate.instanceId === target.instanceId && candidate.driver === target.driver,
  );
  const status = updated?.updateState?.status;
  if (status === "succeeded" || status === "unchanged" || status === "failed") {
    return { status, message: updated?.updateState?.message ?? null };
  }
  return {
    status: "unknown",
    message: "Server did not return a terminal update result. Check provider status.",
  };
}
