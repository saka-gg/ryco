import {
  describeSavedEnvironmentFailure,
  type SavedEnvironmentFailure,
} from "@ryco/client-runtime/connection/connectFailure";
import {
  appAtomRegistry,
  getWsConnectionStatus,
  wsConnectionStatusAtom,
  wsConnectionStatusesForEnvironmentsAtom,
} from "@ryco/client-runtime/rpc";
import { EnvironmentId } from "@ryco/contracts/base-schemas";

import {
  failureOf,
  implementFeature,
  type CommandFailure,
  type Feature,
} from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import { CredentialNotStoredError } from "../../connection/environmentActions.ts";
import type { PhoneCore } from "../../runtime.ts";
import { connectionContract } from "./contract.ts";
import { deriveConnectionRows, type ConnectionRow } from "./model/connectionRows.ts";
import { extractPairingUrlFromQrPayload } from "./model/pairing.ts";
import { resolveAppPairingTarget } from "./model/pairingTarget.ts";

/** The saved machines as rows, and what they are derived from. */
export function connectionRowsSource({ registry: { catalog } }: Pick<PhoneCore, "registry">) {
  const statusesAtom = () =>
    wsConnectionStatusesForEnvironmentsAtom(catalog.list().map((record) => record.environmentId));
  const rows = derived(deriveConnectionRows);
  return {
    read: (): ReadonlyArray<ConnectionRow> =>
      rows({
        records: catalog.registryStore.getState().byId,
        runtimeById: catalog.runtimeStore.getState().byId,
        statuses: appAtomRegistry.get(statusesAtom()),
      }),
    subscribe: (listener: () => void): (() => void) => {
      let atom = statusesAtom();
      let stopStatuses = appAtomRegistry.subscribe(atom, listener);
      const stop = subscribeAll(
        [
          (changed) =>
            catalog.registryStore.subscribe(() => {
              // Another set of machines has other sockets to listen to.
              const next = statusesAtom();
              if (next !== atom) {
                stopStatuses();
                atom = next;
                stopStatuses = appAtomRegistry.subscribe(atom, listener);
              }
              changed();
            }),
          catalog.runtimeStore.subscribe,
        ],
        listener,
      );
      return () => {
        stop();
        stopStatuses();
      };
    },
  };
}

function machineOf({ record, runtime, ...row }: ConnectionRow) {
  return {
    id: record.environmentId,
    label: record.label,
    address: new URL(record.httpBaseUrl).host,
    status: row.displayState,
    statusLabel: row.statusLabel,
    statusDetail: row.statusDetail,
    needsPairing: runtime.authState === "requires-auth",
    switchedOff: row.switchedOff,
    role: runtime.role,
  };
}

const pairFailure = failureOf(connectionContract.commands.pair);
const reconnectFailure = failureOf(connectionContract.commands.reconnect);

function connectFailure<Code extends string>(
  failure: (
    code: SavedEnvironmentFailure["kind"],
    message: string,
    cause: unknown,
  ) => CommandFailure<Code>,
  error: unknown,
) {
  const { kind, message } = describeSavedEnvironmentFailure(error);
  return failure(kind, message, error);
}

export function connectionFeature(core: PhoneCore): Feature {
  const { catalog } = core.registry;

  return implementFeature(connectionContract, {
    topics: {
      status: () => {
        const rows = connectionRowsSource(core);
        const machines = derived((inputs: { readonly rows: ReadonlyArray<ConnectionRow> }) =>
          inputs.rows.map(machineOf),
        );
        return {
          read: () => {
            const listed = rows.read();
            return {
              state: {
                phase: !catalog.hasHydrated()
                  ? ("starting" as const)
                  : listed.length === 0
                    ? ("no-machines" as const)
                    : ("ready" as const),
                online: getWsConnectionStatus().online,
              },
              lists: { machines: machines({ rows: listed }) },
            };
          },
          subscribe: (onChange) =>
            subscribeAll(
              [
                rows.subscribe,
                catalog.subscribeHydration,
                (listener) => appAtomRegistry.subscribe(wsConnectionStatusAtom, listener),
              ],
              onChange,
            ),
        };
      },
    },
    commands: {
      pair: async ({ link, label }) => {
        let pairingUrl: string;
        try {
          pairingUrl = extractPairingUrlFromQrPayload(link);
          resolveAppPairingTarget({ pairingUrl }, "");
        } catch (error) {
          throw pairFailure("invalid-link", "This is not a pairing link.", error);
        }
        try {
          const record = await core.environmentActions.addSavedEnvironment({ pairingUrl, label });
          return { environmentId: record.environmentId, label: record.label };
        } catch (error) {
          if (error instanceof CredentialNotStoredError) {
            throw pairFailure("not-stored", "This phone could not save the machine's key.", error);
          }
          throw connectFailure(pairFailure, error);
        }
      },
      reconnect: async ({ environmentId }) => {
        try {
          await core.environmentActions.reconnectSavedEnvironment(
            EnvironmentId.make(environmentId),
          );
          return {};
        } catch (error) {
          throw connectFailure(reconnectFailure, error);
        }
      },
      remove: async ({ environmentId }) => {
        await core.environmentActions.removeSavedEnvironment(EnvironmentId.make(environmentId));
        return {};
      },
    },
  });
}
