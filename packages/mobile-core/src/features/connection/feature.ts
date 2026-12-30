import { i18n } from "@ryco/client-runtime/i18n";
import {
  describeSavedEnvironmentFailure,
  type SavedEnvironmentFailure,
} from "@ryco/client-runtime/connection/connectFailure";
import {
  appAtomRegistry,
  getWsConnectionStatus,
  wsConnectionStatusAtom,
} from "@ryco/client-runtime/rpc";
import { EnvironmentId } from "@ryco/contracts/base-schemas";

import {
  failureOf,
  implementFeature,
  type CommandFailure,
  type Feature,
} from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { connectionRowsSource } from "./connectionRowsSource.ts";
import { connectionContract } from "./contract.ts";
import {
  ACCESS_CLOCK,
  CODE_CLOCK,
  machineAccessSources,
  MachineAccessError,
} from "./machineAccess.ts";
import {
  iconChoices,
  localizeRow,
  machinesSource,
  runMachineAction,
  setMachineIcon,
} from "./machines.ts";
import type { ConnectionRow } from "./model/connectionRows.ts";
import {
  directConnectionMethods,
  directRepairPrefill,
} from "./model/directConnectionMethodsModel.ts";
import { connectionText, connectionTexts, failureText } from "./texts.ts";
import { createPairingFlow, PairingError, type PairedMachine } from "./model/pairingFlow.ts";
import {
  InvalidPairingLinkError,
  readPairingAddress,
  readPairingLink,
  type PairingRequest,
} from "./model/pairingRequest.ts";

export { connectionRowsSource } from "./connectionRowsSource.ts";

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
const pairWithCodeFailure = failureOf(connectionContract.commands.pairWithCode);
const confirmFailure = failureOf(connectionContract.commands.confirmPairing);
const actionFailure = failureOf(connectionContract.commands.runMachineAction);
const renameFailure = failureOf(connectionContract.commands.rename);
const iconFailure = failureOf(connectionContract.commands.setMachineIcon);
const accessFailure = failureOf(connectionContract.commands.revokePairingLink);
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
  return failure(kind, failureText({ kind, message }), error);
}

/** A pairing's failure as the command's own, with the code its contract lists. */
async function pairing(
  failure: typeof pairFailure,
  pair: () => Promise<PairedMachine>,
): Promise<{ readonly environmentId: string; readonly label: string }> {
  try {
    return await pair();
  } catch (error) {
    if (error instanceof PairingError) throw failure(error.code, error.message, error);
    if (error instanceof InvalidPairingLinkError) {
      throw failure("invalid-link", error.message, error);
    }
    throw error;
  }
}

async function managing<Value>(run: () => Value | Promise<Value>): Promise<Value> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof MachineAccessError) throw accessFailure("failed", error.message, error);
    throw error;
  }
}

export function connectionFeature(core: PhoneCore): Feature {
  const { catalog } = core.registry;
  const startedAt = Date.now();
  let prompts = 0;
  const flow = createPairingFlow({
    savedMachines: catalog.list,
    addSavedEnvironment: async (input, guards) => {
      // Without the saved machines a known one would pass for a new one, and its address would
      // change unasked.
      await catalog.waitForHydration();
      await catalog.requireStoredRecords().catch((error: unknown) => {
        throw new PairingError("failed", connectionText()("pair.readFailed"), error);
      });
      return core.environmentActions.addSavedEnvironment(input, guards);
    },
    // Unlike any of an earlier run's: the app may still show a prompt from before a restart.
    newId: () => `${startedAt}-${(prompts += 1)}`,
  });
  const accessTo = machineAccessSources(core);

  /** Pairs with what was typed; a cancelled command lets go of it. */
  const pairTyped = (
    failure: typeof pairFailure,
    read: () => PairingRequest,
    label: string,
    signal: AbortSignal,
  ) =>
    pairing(failure, async () => {
      signal.addEventListener("abort", flow.cancelActive);
      try {
        return await flow.pairTyped(read, label);
      } finally {
        signal.removeEventListener("abort", flow.cancelActive);
      }
    });

  return implementFeature(connectionContract, {
    topics: {
      texts: () => ({
        read: () => ({ state: connectionTexts(), lists: {} }),
        subscribe: i18n.subscribe,
      }),
      status: () => {
        const rows = connectionRowsSource(core);
        const machines = derived(
          (inputs: {
            readonly rows: ReadonlyArray<ConnectionRow>;
            t: ReturnType<typeof connectionText>;
          }) => inputs.rows.map((row) => machineOf(localizeRow(row, inputs.t))),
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
              lists: { machines: machines({ rows: listed, t: connectionText() }) },
            };
          },
          subscribe: (onChange) =>
            subscribeAll(
              [
                rows.subscribe,
                i18n.subscribe,
                catalog.subscribeHydration,
                (listener) => appAtomRegistry.subscribe(wsConnectionStatusAtom, listener),
              ],
              onChange,
            ),
        };
      },
      pairing: ({ repairEnvironmentId }) => {
        // Read once: the form keeps what the person typed while the record changes.
        const saved =
          repairEnvironmentId === null
            ? null
            : catalog.get(EnvironmentId.make(repairEnvironmentId));
        const prefill = saved === null ? null : directRepairPrefill(saved.httpBaseUrl);
        return {
          read: () => {
            const t = connectionText();
            return {
              state: {
                ...flow.read(),
                intro:
                  saved === null ? t("pair.intro") : t("pair.repair", { machine: saved.label }),
                methods: directConnectionMethods(t),
                initialMethod: prefill?.mode ?? ("url" as const),
                initialHost: prefill?.host ?? "",
              },
              lists: {},
            };
          },
          subscribe: (changed) => subscribeAll([flow.subscribe, i18n.subscribe], changed),
        };
      },
      machines: () => {
        const machines = machinesSource(core);
        return {
          read: () => ({
            state: {
              loading: !catalog.hasHydrated(),
              title: connectionText()("machine.title"),
              emptyTitle: connectionText()("machine.empty"),
              emptyDetail: connectionText()("machine.emptyHint"),
              footer: connectionText()("machine.footer"),
            },
            lists: { rows: machines.rows() },
          }),
          subscribe: machines.subscribe,
        };
      },
      machine: ({ environmentId }) => {
        const machines = machinesSource(core);
        return {
          read: () => ({
            state: {
              loading: !catalog.hasHydrated(),
              page: machines.page(environmentId),
              iconChoices: iconChoices(),
            },
            lists: {},
          }),
          subscribe: machines.subscribe,
        };
      },
      access: ({ environmentId }) => {
        const access = accessTo(environmentId);
        return {
          read: access.read,
          subscribe: (onChange) =>
            subscribeAll([access.subscribe, i18n.subscribe, ACCESS_CLOCK], onChange),
        };
      },
      deviceCode: ({ environmentId, endpointId }) => {
        const access = accessTo(environmentId);
        return {
          read: () => access.readCode(endpointId),
          subscribe: (onChange) =>
            subscribeAll([access.subscribe, i18n.subscribe, CODE_CLOCK], onChange),
        };
      },
    },
    commands: {
      pair: ({ link, label }, { signal }) =>
        pairTyped(pairFailure, () => readPairingLink(link), label, signal),
      pairWithCode: ({ host, code }, { signal }) =>
        pairTyped(pairWithCodeFailure, () => readPairingAddress(host, code), "", signal),
      reviewPairing: async ({ link, source }) => {
        // Goes on without machines that could not be read; confirming asks for them again.
        await catalog.waitForHydration();
        flow.review(link, source);
        return {};
      },
      confirmPairing: ({ promptId }) => pairing(confirmFailure, () => flow.confirm(promptId)),
      cancelPairing: ({ promptId }) => {
        if (promptId === null) flow.dismiss();
        else flow.cancel(promptId);
        return {};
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
      runMachineAction: async ({ environmentId, action }) => {
        let ran: boolean;
        try {
          ran = await runMachineAction(core, EnvironmentId.make(environmentId), action);
        } catch (error) {
          throw actionFailure("failed", connectionText()("machine.updateFailed"), error);
        }
        if (!ran) throw actionFailure("not-allowed", connectionText()("machine.unavailable"));
        return {};
      },
      rename: ({ environmentId, label }) => {
        const id = EnvironmentId.make(environmentId);
        if (label.trim() === "" || catalog.get(id) === null) {
          throw renameFailure("not-allowed", connectionText()("machine.enterName"));
        }
        core.environmentActions.renameSavedEnvironment(id, label.trim());
        return {};
      },
      setMachineIcon: async ({ environmentId, kind }) => {
        let saved: boolean;
        try {
          saved = await setMachineIcon(core, EnvironmentId.make(environmentId), kind);
        } catch (error) {
          throw iconFailure("failed", connectionText()("machine.iconFailed"), error);
        }
        if (!saved) {
          throw iconFailure("not-allowed", connectionText()("machine.iconOwner"));
        }
        return {};
      },
      remove: async ({ environmentId }) => {
        await core.environmentActions.removeSavedEnvironment(EnvironmentId.make(environmentId));
        return {};
      },
      createDeviceCode: ({ environmentId, label }) =>
        managing(async () => {
          await accessTo(environmentId).createCode(label);
          return {};
        }),
      readDeviceCode: ({ environmentId, endpointId }) =>
        managing(() => accessTo(environmentId).shareCode(endpointId)),
      closeDeviceCode: ({ environmentId }) => {
        accessTo(environmentId).closeCode();
        return {};
      },
      readPairingLink: ({ environmentId, linkId }) =>
        managing(() => ({ link: accessTo(environmentId).linkOf(linkId) })),
      revokePairingLink: ({ environmentId, linkId }) =>
        managing(async () => {
          await accessTo(environmentId).revokeLink(linkId);
          return {};
        }),
      removeClient: ({ environmentId, sessionId }) =>
        managing(async () => {
          await accessTo(environmentId).removeClient(sessionId);
          return {};
        }),
      removeOtherClients: ({ environmentId }) =>
        managing(async () => ({ notice: await accessTo(environmentId).removeOthers() })),
    },
  });
}
