import { hostedHubStore, type HostedAccountStatus } from "@ryco/client-runtime/authorization";
import { clearAllProjectIconCaches } from "@ryco/client-runtime/connection";
import type { KVService } from "@ryco/client-runtime/platform";
import { forgetEnvironmentsServerState } from "@ryco/client-runtime/rpc";
import type { EnvironmentId } from "@ryco/contracts";

import type { PhoneConnectionRegistry } from "../connection/environmentActions.ts";
import { configureMobileHostedConnectionCoordinator } from "../connection/hostedConnectionCoordinator.ts";
import { mobileHostedConnectionScopes } from "../connection/hostedConnectionScopes.ts";
import { mobileAppLifecycle } from "../platform/appLifecycle.ts";
import { watchHubSessionConfirmation } from "./retainedSessionAccess.ts";

/** The account session ended; `unavailable` (the Hub could not be reached) is not an ending. */
function isHostedAccountTeardown(status: HostedAccountStatus): boolean {
  return status === "signed-out" || status === "signing-out" || status === "session-expired";
}

/**
 * Hosted sessions may still belong to the account: it is signed in, or its
 * sign-out has not reached the controller's release of every session yet.
 *
 * While the Hub answers a sign-out, the account's relay channels stay open and
 * keep admitting what their sessions admit: the account is still signed in
 * until then, and a sign-out that another sign-in replaced never ends it. The
 * controller releases every session in the same update that ends the account,
 * whether the Hub's answer succeeded or failed, so no channel outlives it.
 */
function holdsHostedSessions(status: HostedAccountStatus): boolean {
  return status === "authenticated" || status === "signing-out";
}

/**
 * What runs beside the hosted controller for as long as the app does: the
 * retained connections, the stamp of the last confirmed session, and what an
 * ended account leaves behind. Returns the teardown (used by tests).
 */
export function startHubAccountRuntime(input: {
  readonly registry: PhoneConnectionRegistry;
  readonly kv: KVService;
}): () => void {
  const { registry, kv } = input;
  // The hosted connections run on the shared session registry and demand
  // executor; the hosted controller connects and releases every environment.
  const coordinator = configureMobileHostedConnectionCoordinator({
    scopes: mobileHostedConnectionScopes,
    now: () => Date.now(),
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (timer) => globalThis.clearTimeout(timer as ReturnType<typeof setTimeout>),
    nodeForId: (nodeId) =>
      hostedHubStore.getState().nodes.find((node) => node.id === nodeId) ?? null,
    isForeground: () => mobileAppLifecycle.isForeground(),
    isDirectEnvironment: (environmentId) => registry.catalog.get(environmentId) !== null,
  });
  // Each time the Hub confirms the session is stamped, which is what lets a
  // later launch open the saved workspace before the Hub has answered.
  const stopConfirmationWatch = watchHubSessionConfirmation({
    kv,
    now: () => Date.now(),
    readAccountStatus: () => hostedHubStore.getState().accountStatus,
    subscribe: (listener) => hostedHubStore.subscribe(listener),
  });
  let previous = hostedHubStore.getState();
  let artworkAccountId = previous.account?.id ?? null;
  // Every Hub node the account listed, so what they reported (capabilities,
  // auto-settle rules) leaves memory with the account. Direct environments stay.
  const accountEnvironmentIds = new Set<EnvironmentId>(
    previous.nodes.map((node) => node.environmentId),
  );
  const stopAccountWatch = hostedHubStore.subscribe(() => {
    const current = hostedHubStore.getState();
    if (
      holdsHostedSessions(previous.accountStatus) &&
      !holdsHostedSessions(current.accountStatus)
    ) {
      // The controller's own sign-out and expiry release every session in
      // the update that ends the account, without handing one account's node
      // state to the next. Whatever outlived the account any other way is
      // released after that.
      void Promise.resolve().then(() => coordinator.releaseAll());
    }
    // Project artwork and what each Hub node reported are keyed by node and
    // outlive a connection, not an account: they are dropped when the account
    // session ends (sign-out, expiry, a Hub domain change) or another account
    // signs in, never on an access check that only could not reach the Hub.
    const accountId = current.account?.id ?? null;
    if (
      (isHostedAccountTeardown(current.accountStatus) &&
        !isHostedAccountTeardown(previous.accountStatus)) ||
      (accountId !== null && artworkAccountId !== null && accountId !== artworkAccountId)
    ) {
      clearAllProjectIconCaches();
      forgetEnvironmentsServerState(
        [...accountEnvironmentIds].filter(
          (environmentId) => registry.catalog.get(environmentId) === null,
        ),
      );
      accountEnvironmentIds.clear();
      // Direct access was linked through this account's relay: its links and
      // bearers go with it, read once the stored ones have loaded.
      void registry.catalog
        .waitForHydration()
        .then(() =>
          registry.catalog.listLinked().length === 0
            ? undefined
            : import("./linkedDirectAccessRuntime.ts").then(({ mobileLinkedDirectAccess }) =>
                mobileLinkedDirectAccess().forget(),
              ),
        )
        .catch((error: unknown) => console.warn("Linked direct access was not forgotten.", error));
    }
    for (const node of current.nodes) accountEnvironmentIds.add(node.environmentId);
    if (accountId !== null) artworkAccountId = accountId;
    previous = current;
  });
  return () => {
    stopAccountWatch();
    stopConfirmationWatch();
  };
}
