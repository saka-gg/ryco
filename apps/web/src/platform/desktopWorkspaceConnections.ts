import type {
  DesktopWorkspaceConnectionCommand,
  DesktopWorkspaceStateProjection,
  DesktopWorkspaceStatePush,
  EnvironmentId,
} from "@ryco/contracts";
import {
  connectPrimaryEnvironment,
  connectDesktopWorkspaceEnvironment,
  disconnectPrimaryEnvironment,
  disconnectSavedEnvironment,
  readEnvironmentConnection,
} from "../environments/runtime";
import { readPrimaryEnvironmentDescriptor } from "../environments/primary";
import { useStore } from "../store";
import { renewDesktopMachineDirectAccess } from "./desktopHubLinkedDirectAccess";

export async function applyConnectionCommand(
  command: DesktopWorkspaceConnectionCommand,
  isCurrent: () => boolean,
  read: () => DesktopWorkspaceStateProjection,
): Promise<void> {
  const primaryEnvironmentId = readPrimaryEnvironmentDescriptor()?.environmentId ?? null;
  const usesDirectLocalConnection =
    primaryEnvironmentId !== null &&
    read().localEnvironmentId === command.environmentId &&
    primaryEnvironmentId !== command.environmentId;
  if (usesDirectLocalConnection) {
    if (command.action === "connect") {
      if (command.delayMs > 0) {
        await new Promise<void>((resolve) => globalThis.setTimeout(resolve, command.delayMs));
      }
      if (!isCurrent()) return;
      try {
        const connection = connectPrimaryEnvironment();
        if (!connection) throw new Error("Primary environment is unavailable.");
        await connection.ensureBootstrapped();
        if (!isCurrent()) return;
        await globalThis.window?.desktopBridge
          ?.reportDesktopWorkspaceConnection?.({
            environmentId: command.environmentId,
            connected: true,
          })
          .catch(() => undefined);
      } catch (error) {
        if (!isCurrent()) return;
        await globalThis.window?.desktopBridge
          ?.reportDesktopWorkspaceConnection?.({
            environmentId: command.environmentId,
            connected: false,
          })
          .catch(() => undefined);
        throw error;
      }
      return;
    }
    await globalThis.window?.desktopBridge
      ?.reportDesktopWorkspaceConnection?.({
        environmentId: command.environmentId,
        connected: false,
      })
      .catch(() => undefined);
    return;
  }

  if (command.action === "connect") {
    if (command.delayMs > 0) {
      await new Promise<void>((resolve) => globalThis.setTimeout(resolve, command.delayMs));
    }
    if (!isCurrent()) return;
    let connection = readEnvironmentConnection(command.environmentId);
    try {
      if (!connection) {
        const machine = read().machines.find(
          (candidate) => candidate.environmentId === command.environmentId,
        );
        if (!machine?.canConnect) throw new Error("Desktop workspace machine is unavailable.");
        connection = await connectDesktopWorkspaceEnvironment(
          {
            environmentId: machine.environmentId,
            label: machine.label,
          },
          isCurrent,
        );
      } else {
        await connection.ensureBootstrapped();
      }
      if (!isCurrent()) return;
      await globalThis.window?.desktopBridge
        ?.reportDesktopWorkspaceConnection?.({
          environmentId: command.environmentId,
          connected: connection.shellSnapshotReadiness.read() !== null,
        })
        .catch(() => undefined);
      const machine = read().machines.find(
        (candidate) => candidate.environmentId === command.environmentId,
      );
      if (machine) renewDesktopMachineDirectAccess(machine);
    } catch (error) {
      if (!isCurrent()) return;
      await globalThis.window?.desktopBridge
        ?.reportDesktopWorkspaceConnection?.({
          environmentId: command.environmentId,
          connected: false,
        })
        .catch(() => undefined);
      throw error;
    }
    return;
  }
  const connection = readEnvironmentConnection(command.environmentId);
  if (!connection) return;
  if (connection.kind === "primary") {
    await disconnectPrimaryEnvironment();
  } else {
    await disconnectSavedEnvironment(command.environmentId);
  }
  if (!isCurrent()) return;
  await globalThis.window?.desktopBridge
    ?.reportDesktopWorkspaceConnection?.({
      environmentId: command.environmentId,
      connected: false,
    })
    .catch(() => undefined);
}

export function startThreadWindowWorkspace(
  environmentId: EnvironmentId,
  adopt: (state: DesktopWorkspaceStatePush) => void,
  read: () => Promise<DesktopWorkspaceStateProjection>,
  subscribe: ((listener: (state: DesktopWorkspaceStatePush) => void) => () => void) | undefined,
): () => void {
  let disposed = false;
  let pushed = false;
  let active: { accountId: string; nodeId: string } | null = null;
  let disconnecting = Promise.resolve();
  const release = () => {
    if (!active) return;
    active = null;
    // Drop authority immediately, including while a previous connect awaits
    // bootstrap. A replacement waits for the old connection to be removed.
    disconnecting = disconnectSavedEnvironment(environmentId).catch(() => undefined);
    useStore.getState().removeEnvironmentState(environmentId);
  };
  const reconcile = (state: DesktopWorkspaceStatePush) => {
    if (disposed) return;
    const machine = state.machines.find((candidate) => candidate.environmentId === environmentId);
    const accountId = state.accountId;
    if (
      state.status !== "ready" ||
      !accountId ||
      !machine?.nodeId ||
      !machine.canConnect ||
      environmentId === state.localEnvironmentId ||
      environmentId === readPrimaryEnvironmentDescriptor()?.environmentId
    ) {
      release();
      adopt(state);
      return;
    }
    if (active && (active.accountId !== accountId || active.nodeId !== machine.nodeId)) release();
    adopt(state);
    if (active) return;
    const attempt = { accountId, nodeId: machine.nodeId };
    active = attempt;
    void disconnecting.then(async () => {
      if (active !== attempt || disposed) return;
      try {
        await connectDesktopWorkspaceEnvironment(
          { environmentId, label: machine.label },
          () => active === attempt && !disposed,
        );
      } catch {
        // The socket owns transient recovery. The next availability update
        // can retry a refused bootstrap without starting a second retry loop.
        if (active === attempt) active = null;
      }
    });
  };
  const stop = subscribe?.((state) => {
    pushed = true;
    reconcile(state);
  });
  void read()
    .then((state) => {
      if (!pushed) reconcile(state);
    })
    .catch(() => undefined);
  return () => {
    disposed = true;
    stop?.();
    release();
  };
}
