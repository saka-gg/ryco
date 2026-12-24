import type { EnvironmentId } from "@ryco/contracts";
import {
  clearProjectIconCache,
  type createRemoteEnvironmentApi,
  type createSavedEnvironmentCatalog,
  type SavedEnvironmentRecord,
} from "@ryco/client-runtime/connection";
import { switchSavedEnvironment } from "@ryco/client-runtime/connection/savedEnvironmentSwitch";
import { forgetEnvironmentServerConfig } from "@ryco/client-runtime/rpc";

import { useStore } from "@ryco/client-runtime/state/threads";

import type { PhoneEnvironmentDriver } from "./environmentDriver.ts";

// §2.6 / §3-22..26: the saved-environment lifecycle actions, mirroring
// apps/web/src/environments/runtime/service.ts. Free functions over ONE registry
// ({catalog, remoteApi, driver}), shared by both phone apps; no forked runtime logic — every op composes the
// runtime supervisor + catalog + threads store. All desktop-SSH / relay / hosted
// arms are dropped (direct-node only). A record's bearer token NEVER enters a
// return value or view model (§3-25 secret boundary) — it lives only in SecretKV.

export interface ResolvedPairingTarget {
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly credential: string;
}

export interface AddSavedEnvironmentInput {
  readonly label: string;
  readonly pairingUrl?: string;
  readonly host?: string;
  readonly pairingCode?: string;
}

/** The machine that answered at a pairing's address, before it is given the pairing token. */
export interface FoundMachine {
  readonly environmentId: EnvironmentId;
  readonly httpBaseUrl: string;
  /** This machine as it is saved now, if it is: pairing replaces its address and credential. */
  readonly prior: SavedEnvironmentRecord | null;
}

export interface PairingGuards {
  /** Throws to stop: nothing was sent to the machine yet and nothing is saved. */
  readonly approve?: (found: FoundMachine) => void;
  /** The machine and its credential are saved. A connect that fails after this undoes nothing. */
  readonly onSaved?: (record: SavedEnvironmentRecord) => void;
}

/** One app's connection plane: its saved machines, the bearer API and the driver. */
export interface PhoneConnectionRegistry {
  readonly catalog: ReturnType<typeof createSavedEnvironmentCatalog>;
  readonly remoteApi: ReturnType<typeof createRemoteEnvironmentApi>;
  readonly driver: PhoneEnvironmentDriver;
}

export interface EnvironmentActionsDeps {
  readonly registry: PhoneConnectionRegistry;
  /** Resolve a pairing URL / host+code into a target (ryco* schemes, §Task 6). */
  readonly resolvePairingTarget: (input: {
    readonly pairingUrl?: string;
    readonly host?: string;
    readonly pairingCode?: string;
  }) => ResolvedPairingTarget;
  readonly now?: () => string;
  /** §13.1 client trust records, cleared when the owner forgets a node. */
  readonly trustStore: {
    readonly forgetEnvironment: (environmentId: EnvironmentId) => Promise<void>;
  };
  /** Review copies saved under a pairing a new one replaces. */
  readonly purgeSavedReviewCopies?: (environmentId: EnvironmentId) => void;
  /** Everything this app cached from a node it forgets: the snapshot and the query caches. */
  readonly purgeEnvironmentContent?: (environmentId: EnvironmentId) => void;
}

/** The secret store refused the new credential; nothing was paired. */
export class CredentialNotStoredError extends Error {
  constructor() {
    super("Unable to persist saved environment credentials.");
    this.name = "CredentialNotStoredError";
  }
}

export function createEnvironmentActions(deps: EnvironmentActionsDeps) {
  const { registry, trustStore } = deps;
  const isoNow = deps.now ?? (() => new Date().toISOString());

  const connect = (record: SavedEnvironmentRecord) =>
    registry.driver.supervisor.ensureSavedEnvironmentConnection(record, (isCancelled) =>
      registry.driver.connectSavedEnvironment(record, isCancelled),
    );

  async function addSavedEnvironment(
    input: AddSavedEnvironmentInput,
    guards: PairingGuards = {},
  ): Promise<SavedEnvironmentRecord> {
    const target = deps.resolvePairingTarget({
      ...(input.pairingUrl !== undefined ? { pairingUrl: input.pairingUrl } : {}),
      ...(input.host !== undefined ? { host: input.host } : {}),
      ...(input.pairingCode !== undefined ? { pairingCode: input.pairingCode } : {}),
    });

    // Pre-auth: identify the node so the token + record are keyed by EnvironmentId.
    const descriptor = await registry.remoteApi.fetchRemoteEnvironmentDescriptor({
      httpBaseUrl: target.httpBaseUrl,
    });
    const environmentId = descriptor.environmentId;

    // The record this pairing replaces, if any: its label and creation time carry over.
    const prior = registry.catalog.get(environmentId);
    guards.approve?.({ environmentId, httpBaseUrl: target.httpBaseUrl, prior });

    const bearerSession = await registry.remoteApi.bootstrapRemoteBearerSession({
      httpBaseUrl: target.httpBaseUrl,
      credential: target.credential,
    });
    // The remembered session answer (role, expiry) belongs to the credential
    // this pairing replaces; the connect below must not start from it.
    registry.driver.forgetSessionHint(environmentId);

    const record: SavedEnvironmentRecord = {
      environmentId,
      label: input.label.trim() || prior?.label || descriptor.label,
      httpBaseUrl: target.httpBaseUrl,
      wsBaseUrl: target.wsBaseUrl,
      createdAt: prior?.createdAt ?? isoNow(),
      lastConnectedAt: isoNow(),
    };

    // The bearer first (as linked direct access does): a record saved without one would
    // come back after a restart as a machine with nothing to sign in with.
    const didPersistToken = await registry.catalog.writeBearerToken(
      environmentId,
      bearerSession.sessionToken,
    );
    if (!didPersistToken) throw new CredentialNotStoredError();
    if (prior) deps.purgeSavedReviewCopies?.(environmentId);
    try {
      await registry.catalog.persistRecord(record);
    } catch (error) {
      // A first pairing leaves no credential behind; a re-pairing keeps the new one, which
      // signs in to the same machine as the record already saved.
      if (prior === null) await registry.catalog.removeBearerToken(environmentId).catch(() => {});
      throw error;
    }

    // The upsert auto-persists and fires the supervisor's registry subscription.
    registry.catalog.registryStore.getState().upsert(record);
    // A connect still running started on the credential this pairing replaced;
    // joining it would answer for the old one.
    registry.driver.supervisor.cancelPendingSavedEnvironmentConnection(environmentId);
    await registry.driver.supervisor.remove(environmentId).catch(() => false);
    // Until that cancel and removal, the old attempt or connection could still
    // record the replaced credential's answer over the forget above. Neither can
    // now, so forget once more before the connect reads the hint.
    registry.driver.forgetSessionHint(environmentId);
    guards.onSaved?.(record);
    await connect(record);
    return record;
  }

  async function reconnectSavedEnvironment(environmentId: EnvironmentId): Promise<void> {
    const record = registry.catalog.get(environmentId);
    if (!record) return;
    await registry.driver.supervisor.remove(environmentId).catch(() => false);
    await connect(record);
  }

  async function disconnectSavedEnvironment(environmentId: EnvironmentId): Promise<void> {
    await registry.driver.supervisor.remove(environmentId).catch(() => false);
  }

  /**
   * Ends what the app holds of a node while it is in use: its connection (or
   * the attempt making one), thread subscriptions, live state, threads and
   * config (so its providers and hubs leave the Limits tab and the widgets).
   * The record, credential, trust and stored snapshot are the caller's.
   */
  async function teardownSavedEnvironmentSession(environmentId: EnvironmentId): Promise<void> {
    registry.driver.supervisor.cancelPendingSavedEnvironmentConnection(environmentId);
    await registry.driver.supervisor.remove(environmentId).catch(() => false);
    registry.driver.supervisor.disposeThreadDetailSubscriptionsForEnvironment(environmentId);
    registry.catalog.runtimeStore.getState().clear(environmentId);
    forgetEnvironmentServerConfig(environmentId);
    useStore.getState().removeEnvironmentState(environmentId);
  }

  async function removeSavedEnvironment(environmentId: EnvironmentId): Promise<void> {
    registry.catalog.registryStore.getState().remove(environmentId);
    await teardownSavedEnvironmentSession(environmentId);
    // The remembered session answer (role, expiry) goes with the credential.
    registry.driver.forgetSessionHint(environmentId);
    // Cached content must not outlive the environment it belongs to.
    deps.purgeEnvironmentContent?.(environmentId);
    clearProjectIconCache(environmentId);
    await registry.catalog.removeBearerToken(environmentId);
    // The owner forgetting a node also forgets its §13 trust state — the pin, the
    // latch, the approval, and any legacy consent — and drops the
    // `anyNodeVerified` marker for that Hub origin if no verified pin under it
    // survives (docs/relay-e2ee-protocol.md §13.1, §13.3). A node is reachable on
    // both planes under one environment id, and this is the only place that acts
    // on the owner's decision to forget it; there is no generic secret-wipe path
    // to inherit, so the registration is by hand.
    await trustStore.forgetEnvironment(environmentId);
  }

  /**
   * Switches a node paired directly on or off (the shared catalog switch, as
   * on web and desktop). Off lasts across syncs, resumes and launches, and
   * ends its session; its threads leave the app until it is on again. The
   * record, credential, trust, stored snapshot and artwork stay, so switching
   * on needs no new pairing: the supervisor's next sync connects it. A direct
   * connection never carries push alerts (only Hub channels register them),
   * so there is no push registration to retire here.
   */
  async function setSavedEnvironmentEnabled(
    environmentId: EnvironmentId,
    enabled: boolean,
  ): Promise<void> {
    switchSavedEnvironment(registry.catalog.registryStore, environmentId, enabled);
    if (!enabled) await teardownSavedEnvironmentSession(environmentId);
  }

  function renameSavedEnvironment(environmentId: EnvironmentId, label: string): void {
    registry.catalog.registryStore.getState().rename(environmentId, label);
  }

  return {
    addSavedEnvironment,
    reconnectSavedEnvironment,
    disconnectSavedEnvironment,
    removeSavedEnvironment,
    renameSavedEnvironment,
    setSavedEnvironmentEnabled,
  };
}

export type EnvironmentActions = ReturnType<typeof createEnvironmentActions>;
