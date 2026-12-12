import type { EnvironmentId } from "@ryco/contracts";
import {
  peekProjectIconSource,
  readProjectIconSource,
  type SavedEnvironmentRecord,
} from "@ryco/client-runtime/connection";
import {
  readEnvironmentServerConfig,
  writeEnvironmentServerConfig,
} from "@ryco/client-runtime/rpc";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock("expo-network", () => ({
  addNetworkStateListener: () => ({ remove: () => {} }),
  getNetworkStateAsync: async () => ({ isConnected: true }),
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
vi.mock("expo-sqlite/kv-store", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("expo-linking", () => ({ getInitialURL: async () => null }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: {} } } }));
const purgeEnvironmentSnapshot = vi.hoisted(() => vi.fn());
const purgeSavedReviewCopies = vi.hoisted(() => vi.fn());
vi.mock("../persistence/environmentSnapshotPersistence", () => ({
  purgeEnvironmentSnapshot,
  purgeSavedReviewCopies,
  markEnvironmentSnapshotDirty: () => undefined,
}));

import { createEnvironmentActions, type EnvironmentActionsDeps } from "./environmentActions";
import { useStore } from "../state/threadsRuntime";

const ENV = "env-a" as EnvironmentId;
const TARGET = {
  httpBaseUrl: "http://node.local/",
  wsBaseUrl: "ws://node.local/",
  credential: "cred-1",
};

function fakeRegistry(
  overrides: {
    writeBearerToken?: (env: EnvironmentId, token: string) => Promise<boolean>;
    priorRecord?: SavedEnvironmentRecord | null;
  } = {},
) {
  const upsert = vi.fn();
  const removeRecord = vi.fn();
  const rename = vi.fn();
  const clearRuntime = vi.fn();
  const persistRecord = vi.fn(async () => undefined);
  const writeBearerToken = vi.fn(overrides.writeBearerToken ?? (async () => true));
  const removeBearerToken = vi.fn(async () => undefined);
  const supervisorRemove = vi.fn(async () => true);
  const cancelPendingSavedEnvironmentConnection = vi.fn();
  const ensureSavedEnvironmentConnection = vi.fn(async () => ({}));
  const disposeForEnv = vi.fn();
  const connectSavedEnvironment = vi.fn(async () => ({}));
  const forgetSessionHint = vi.fn();

  const registry = {
    catalog: {
      get: () => overrides.priorRecord ?? null,
      persistRecord,
      writeBearerToken,
      removeBearerToken,
      registryStore: {
        getState: () => ({
          byId: overrides.priorRecord ? { [ENV]: overrides.priorRecord } : {},
          upsert,
          remove: removeRecord,
          rename,
        }),
      },
      runtimeStore: { getState: () => ({ clear: clearRuntime }) },
    },
    remoteApi: {
      fetchRemoteEnvironmentDescriptor: async () => ({ environmentId: ENV, label: "Node label" }),
      bootstrapRemoteBearerSession: async () => ({ sessionToken: "bearer-xyz", role: "owner" }),
    },
    driver: {
      supervisor: {
        remove: supervisorRemove,
        cancelPendingSavedEnvironmentConnection,
        ensureSavedEnvironmentConnection,
        disposeThreadDetailSubscriptionsForEnvironment: disposeForEnv,
      },
      connectSavedEnvironment,
      forgetSessionHint,
    },
  } as unknown as EnvironmentActionsDeps["registry"];

  return {
    registry,
    spies: {
      upsert,
      removeRecord,
      rename,
      clearRuntime,
      persistRecord,
      writeBearerToken,
      removeBearerToken,
      supervisorRemove,
      cancelPendingSavedEnvironmentConnection,
      ensureSavedEnvironmentConnection,
      disposeForEnv,
      connectSavedEnvironment,
      forgetSessionHint,
    },
  };
}

const forgetEnvironment = vi.fn(async () => undefined);

function actions(reg: ReturnType<typeof fakeRegistry>) {
  return createEnvironmentActions({
    registry: reg.registry,
    resolvePairingTarget: () => TARGET,
    now: () => "2026-07-24T00:00:00.000Z",
    trustStore: { forgetEnvironment },
  });
}

describe("environmentActions", () => {
  it("persists the record + bearer token, then upserts and connects", async () => {
    const reg = fakeRegistry();
    const record = await actions(reg).addSavedEnvironment({
      label: "My node",
      pairingUrl: "ryco://pair?host=node.local#token=t",
    });

    expect(reg.spies.persistRecord).toHaveBeenCalledTimes(1);
    expect(reg.spies.writeBearerToken).toHaveBeenCalledWith(ENV, "bearer-xyz");
    // The credential first: no record is ever saved without one.
    expect(reg.spies.writeBearerToken.mock.invocationCallOrder[0]).toBeLessThan(
      reg.spies.persistRecord.mock.invocationCallOrder[0] ?? 0,
    );
    expect(reg.spies.upsert).toHaveBeenCalledTimes(1);
    expect(reg.spies.ensureSavedEnvironmentConnection).toHaveBeenCalledTimes(1);
    // A connect still running on the replaced credential is not joined.
    expect(reg.spies.cancelPendingSavedEnvironmentConnection).toHaveBeenCalledWith(ENV);
    expect(
      reg.spies.cancelPendingSavedEnvironmentConnection.mock.invocationCallOrder[0],
    ).toBeLessThan(
      reg.spies.ensureSavedEnvironmentConnection.mock.invocationCallOrder[0] ??
        Number.POSITIVE_INFINITY,
    );
    // The remembered session answer described the replaced credential, and is
    // gone before the new one is stored or connected.
    expect(reg.spies.forgetSessionHint).toHaveBeenCalledWith(ENV);
    expect(reg.spies.forgetSessionHint.mock.invocationCallOrder[0]).toBeLessThan(
      reg.spies.writeBearerToken.mock.invocationCallOrder[0] ?? 0,
    );
    // Secret boundary: the returned record carries no bearer token.
    expect(record).not.toHaveProperty("bearerToken");
    expect(record.environmentId).toBe(ENV);
    expect(record.label).toBe("My node");
  });

  it("connects without the replaced credential's session answer, even one recorded meanwhile", async () => {
    const reg = fakeRegistry();
    const hints = new Map<EnvironmentId, string>([[ENV, "replaced credential"]]);
    reg.spies.forgetSessionHint.mockImplementation((environmentId: EnvironmentId) => {
      hints.delete(environmentId);
    });
    // The old connect, not yet cancelled, answers while the new record is stored.
    reg.spies.persistRecord.mockImplementation(async () => {
      hints.set(ENV, "replaced credential");
    });
    let hintAtConnect: string | undefined = "not connected";
    reg.spies.ensureSavedEnvironmentConnection.mockImplementation(async () => {
      hintAtConnect = hints.get(ENV);
      return {};
    });

    await actions(reg).addSavedEnvironment({ label: "My node", pairingUrl: "ryco://x" });

    expect(hintAtConnect).toBeUndefined();
    expect(reg.spies.forgetSessionHint.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
      reg.spies.supervisorRemove.mock.invocationCallOrder.at(-1) ?? Number.POSITIVE_INFINITY,
    );
  });

  const PRIOR = {
    environmentId: ENV,
    label: "Old",
    httpBaseUrl: "http://old/",
    wsBaseUrl: "ws://old/",
    createdAt: "2026-07-01T00:00:00.000Z",
    lastConnectedAt: null,
  } as SavedEnvironmentRecord;

  it("saves nothing and throws the exact message when the token write fails", async () => {
    const reg = fakeRegistry({ writeBearerToken: async () => false, priorRecord: PRIOR });

    await expect(
      actions(reg).addSavedEnvironment({ label: "My node", pairingUrl: "ryco://x" }),
    ).rejects.toThrow("Unable to persist saved environment credentials.");
    expect(reg.spies.persistRecord).not.toHaveBeenCalled();
    expect(reg.spies.upsert).not.toHaveBeenCalled();
  });

  it("a first pairing whose token write fails leaves no record behind", async () => {
    const reg = fakeRegistry({ writeBearerToken: async () => false });

    await expect(
      actions(reg).addSavedEnvironment({ label: "My node", pairingUrl: "ryco://x" }),
    ).rejects.toThrow("Unable to persist saved environment credentials.");
    expect(reg.spies.persistRecord).not.toHaveBeenCalled();
    expect(reg.spies.upsert).not.toHaveBeenCalled();
    expect(reg.spies.ensureSavedEnvironmentConnection).not.toHaveBeenCalled();
  });

  it("a first pairing whose record write fails removes its token", async () => {
    const reg = fakeRegistry();
    reg.spies.persistRecord.mockRejectedValueOnce(new Error("kv down"));

    await expect(
      actions(reg).addSavedEnvironment({ label: "My node", pairingUrl: "ryco://x" }),
    ).rejects.toThrow("kv down");
    expect(reg.spies.removeBearerToken).toHaveBeenCalledWith(ENV);
    expect(reg.spies.upsert).not.toHaveBeenCalled();
  });

  it("a re-pairing whose record write fails keeps the new token", async () => {
    purgeSavedReviewCopies.mockClear();
    const reg = fakeRegistry({ priorRecord: PRIOR });
    reg.spies.persistRecord.mockRejectedValueOnce(new Error("kv down"));

    await expect(
      actions(reg).addSavedEnvironment({ label: "My node", pairingUrl: "ryco://x" }),
    ).rejects.toThrow("kv down");
    expect(reg.spies.removeBearerToken).not.toHaveBeenCalled();
    expect(purgeSavedReviewCopies).toHaveBeenCalledExactlyOnceWith(ENV);
  });

  it("removeSavedEnvironment clears the supervisor, catalog, runtime, store, and token", async () => {
    const reg = fakeRegistry();
    const removeEnvironmentState = vi
      .spyOn(useStore.getState(), "removeEnvironmentState")
      .mockImplementation(() => undefined);
    const iconProject = "icon-project" as never;
    await readProjectIconSource(
      {
        projects: { readIcon: async () => ({ mimeType: "image/png", dataBase64: "aWNvbg==" }) },
      } as never,
      ENV,
      iconProject,
      null,
    );
    expect(peekProjectIconSource(ENV, iconProject, null)).not.toBeUndefined();
    writeEnvironmentServerConfig(ENV, { providers: [] } as never);

    await actions(reg).removeSavedEnvironment(ENV);

    expect(reg.spies.supervisorRemove).toHaveBeenCalledWith(ENV);
    expect(reg.spies.disposeForEnv).toHaveBeenCalledWith(ENV);
    expect(reg.spies.removeRecord).toHaveBeenCalledWith(ENV);
    expect(reg.spies.clearRuntime).toHaveBeenCalledWith(ENV);
    expect(reg.spies.forgetSessionHint).toHaveBeenCalledWith(ENV);
    expect(removeEnvironmentState).toHaveBeenCalledWith(ENV);
    expect(reg.spies.removeBearerToken).toHaveBeenCalledWith(ENV);
    // Its providers and hubs leave the Limits tab and the widgets with its config.
    expect(readEnvironmentServerConfig(ENV)).toBeNull();
    // The node's project artwork is memory-only and keyed by node: forgotten too.
    expect(peekProjectIconSource(ENV, iconProject, null)).toBeUndefined();
    // docs/relay-e2ee-protocol.md §13.1/§13.3: forgetting a node forgets its pin,
    // latch, approval and legacy consent too. There is no generic secret-wipe
    // path this rides on, so a missed registration would show up only here.
    expect(forgetEnvironment).toHaveBeenCalledWith(ENV);
    expect(purgeEnvironmentSnapshot).toHaveBeenCalledWith(ENV);

    removeEnvironmentState.mockRestore();
  });

  const SAVED = {
    environmentId: ENV,
    label: "Studio",
    httpBaseUrl: "http://node.local/",
    wsBaseUrl: "ws://node.local/",
    createdAt: "2026-07-01T00:00:00.000Z",
    lastConnectedAt: null,
  } as SavedEnvironmentRecord;

  it("switching a node off ends its session but keeps its pairing, trust, snapshot and artwork", async () => {
    const reg = fakeRegistry({ priorRecord: SAVED });
    purgeEnvironmentSnapshot.mockClear();
    forgetEnvironment.mockClear();
    const removeEnvironmentState = vi
      .spyOn(useStore.getState(), "removeEnvironmentState")
      .mockImplementation(() => undefined);
    const iconProject = "icon-project-kept" as never;
    await readProjectIconSource(
      {
        projects: { readIcon: async () => ({ mimeType: "image/png", dataBase64: "aWNvbg==" }) },
      } as never,
      ENV,
      iconProject,
      null,
    );

    await actions(reg).setSavedEnvironmentEnabled(ENV, false);

    // The shared catalog switch is what keeps it off across syncs and launches.
    expect(reg.spies.upsert).toHaveBeenCalledWith({ ...SAVED, disabledAt: expect.any(String) });
    expect(reg.spies.upsert.mock.invocationCallOrder[0]).toBeLessThan(
      reg.spies.supervisorRemove.mock.invocationCallOrder[0] ?? 0,
    );
    expect(reg.spies.cancelPendingSavedEnvironmentConnection).toHaveBeenCalledWith(ENV);
    expect(reg.spies.supervisorRemove).toHaveBeenCalledWith(ENV);
    expect(reg.spies.disposeForEnv).toHaveBeenCalledWith(ENV);
    expect(reg.spies.clearRuntime).toHaveBeenCalledWith(ENV);
    expect(removeEnvironmentState).toHaveBeenCalledWith(ENV);
    // Nothing that pairing again would have to restore is forgotten.
    expect(reg.spies.removeRecord).not.toHaveBeenCalled();
    expect(reg.spies.removeBearerToken).not.toHaveBeenCalled();
    expect(reg.spies.forgetSessionHint).not.toHaveBeenCalled();
    expect(forgetEnvironment).not.toHaveBeenCalled();
    expect(purgeEnvironmentSnapshot).not.toHaveBeenCalled();
    expect(peekProjectIconSource(ENV, iconProject, null)).not.toBeUndefined();

    removeEnvironmentState.mockRestore();
  });

  it("switching a node on only flips the switch: the supervisor's sync connects it", async () => {
    const reg = fakeRegistry({
      priorRecord: { ...SAVED, disabledAt: "2026-10-31T09:00:00.000Z" },
    });

    await actions(reg).setSavedEnvironmentEnabled(ENV, true);

    expect(reg.spies.upsert).toHaveBeenCalledWith(SAVED);
    expect(reg.spies.supervisorRemove).not.toHaveBeenCalled();
    expect(reg.spies.clearRuntime).not.toHaveBeenCalled();
  });
});
