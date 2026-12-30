import { describeHostFreeze } from "@ryco/client-runtime/connection";
import { i18n } from "@ryco/client-runtime/i18n";
import { mobileMachineMessages } from "@ryco/client-runtime/i18n/messages/mobileMachine";
import {
  getEnvironmentServerConfigsSnapshot,
  patchEnvironmentServerSettings,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, EnvironmentMachineKind, ServerConfig } from "@ryco/contracts";
import { ENVIRONMENT_MACHINE_KINDS } from "@ryco/contracts/environment";

import { derived, every, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { resolveMachineKind } from "../chats/model/machineKindModel.ts";
import { connectionRowsSource } from "./connectionRowsSource.ts";
import { connectionText, failureText, type ConnectionText } from "./texts.ts";
import type { ConnectionRow } from "./model/connectionRows.ts";
import { machineSettingsSummary } from "./model/machineSettingsModel.ts";
import {
  directMachineFacts,
  forgetMachineConfirm,
  machineDetail,
  machineListRow,
  machineSettingsFooter,
  type MachineActionId,
  type MachineInfoRow,
} from "./model/machinesSheetModel.ts";

export const NOTICE_CLOCK_MS = 15_000;
/** The machine screens' texts in the language of the moment. */
export const machineTexts = {
  read: () => i18n.translator(i18n.getSnapshot(), mobileMachineMessages),
  subscribe: i18n.subscribe,
};

export const iconLabel = (kind: EnvironmentMachineKind | null) =>
  connectionText()(`icon.${kind ?? "automatic"}`);

export const iconChoices = (): ReadonlyArray<{
  readonly kind: EnvironmentMachineKind | null;
  readonly label: string;
}> => [null, ...ENVIRONMENT_MACHINE_KINDS].map((kind) => ({ kind, label: iconLabel(kind) }));

/** A connected owner of a machine that supports the setting. */
const canEditIcon = (row: ConnectionRow, config: ServerConfig | null) =>
  row.runtime.connectionState === "connected" &&
  row.runtime.role === "owner" &&
  config?.environment.capabilities.environmentIcon === true;

const kindOf = (row: ConnectionRow, config: ServerConfig | null) =>
  resolveMachineKind({
    label: row.record.label,
    config: config ?? row.runtime.serverConfig ?? null,
    descriptor: row.runtime.descriptor ?? null,
    catalogKind: null,
  });

/** Translate only at the native boundary: Expo and the connection stores keep their labels. */
export function localizeRow(row: ConnectionRow, t: ConnectionText) {
  const { runtime, statusDetail } = row;
  const kind = runtime.lastErrorKind;
  return {
    ...row,
    statusLabel:
      runtime.authState === "requires-auth" ? t("status.repair") : t(`status.${row.displayState}`),
    statusDetail:
      kind && statusDetail ? failureText({ kind, message: statusDetail }) : statusDetail,
  };
}

function nativeFacts(input: {
  row: ConnectionRow;
  selected: boolean;
  freezeNotice: string | null;
  t: ConnectionText;
}) {
  const { row, t } = input;
  const tone =
    row.runtime.authState !== "requires-auth" &&
    (row.displayState === "connected" || row.displayState === "connecting")
      ? row.displayState
      : "offline";
  return { ...directMachineFacts({ ...input, row: localizeRow(row, t) }, t), tone } as const;
}

function machineRow(input: {
  readonly row: ConnectionRow;
  readonly t: ConnectionText;
  readonly config: ServerConfig | null;
  readonly selected: boolean;
  readonly freezeNotice: string | null;
}) {
  const { row, config, selected } = input;
  const listed = machineListRow(nativeFacts(input), input.t);
  return {
    id: row.record.environmentId,
    label: row.record.label,
    kind: kindOf(row, config),
    selected,
    ...listed,
  };
}

export const factRow = (row: MachineInfoRow) => ({
  label: row.label,
  value: row.kind === "value" ? row.value : null,
  isOn: row.kind === "toggle" ? row.value : null,
  enabled: row.kind !== "toggle" || row.enabled,
  action: row.kind === "value" ? null : row.action,
});

function machinePage(input: {
  readonly row: ConnectionRow;
  readonly t: ConnectionText;
  readonly config: ServerConfig | null;
  readonly selected: boolean;
  readonly freezeNotice: string | null;
  readonly texts: ReturnType<typeof machineTexts.read>;
}) {
  const { row, config } = input;
  const facts = nativeFacts(input);
  const iconEditable = canEditIcon(row, config);
  const {
    connection,
    forget,
    security: _security,
    ...page
  } = machineDetail(
    facts,
    {
      iconEditable,
    },
    input.t,
  );
  const summary = machineSettingsSummary(config, input.texts);
  const icon = config?.settings.environmentIcon ?? null;
  const confirm = forgetMachineConfirm(row.record.label, input.t);
  const { role, connectionState } = row.runtime;
  return {
    ...page,
    label: row.record.label,
    kind: kindOf(row, config),
    connection: connection.map(factRow),
    providersSummary: summary.providers,
    agentsSummary: summary.agents,
    systemSummary: summary.system,
    settingsFooter: machineSettingsFooter(
      facts,
      role === "client"
        ? input.t("machine.owner")
        : connectionState === "connected" && role === "owner"
          ? null
          : input.t("machine.reconnect"),
      input.t,
    ),
    icon,
    iconLabel: iconLabel(icon),
    iconEditable,
    forget: forget
      ? { title: confirm.title, message: confirm.message, confirmLabel: confirm.confirmText }
      : null,
    forgetFooter: input.t("machine.forgetFooter"),
  };
}

/** The saved machines with everything their rows and pages are drawn from. */
export function machinesSource(core: PhoneCore) {
  const rows = connectionRowsSource(core);
  const inputOf = (row: ConnectionRow) => {
    const { environmentId } = row.record;
    const config = getEnvironmentServerConfigsSnapshot().get(environmentId) ?? null;
    return {
      row,
      t: connectionText(),
      config,
      selected: useStore.getState().activeEnvironmentId === environmentId,
      freezeNotice: describeHostFreeze(config?.lastEventLoopStall, { nowMs: Date.now() }),
    };
  };
  const listed = new Map<string, ReturnType<typeof derivedRow>>();
  const derivedRow = () => derived(machineRow);
  const page = derived(machinePage);
  const find = (environmentId: string) =>
    rows.read().find((row) => row.record.environmentId === environmentId) ?? null;
  return {
    find,
    rows: () =>
      rows.read().map((row) => {
        const { environmentId } = row.record;
        const build = listed.get(environmentId) ?? derivedRow();
        listed.set(environmentId, build);
        return build(inputOf(row));
      }),
    page: (environmentId: string) => {
      const row = find(environmentId);
      return row === null ? null : page({ ...inputOf(row), texts: machineTexts.read() });
    },
    subscribe: (listener: () => void) => {
      let active = useStore.getState().activeEnvironmentId;
      return subscribeAll(
        [
          rows.subscribe,
          core.registry.catalog.subscribeHydration,
          subscribeEnvironmentServerConfigs,
          machineTexts.subscribe,
          // The threads store changes with every streamed token; only this matters here.
          (changed) =>
            useStore.subscribe((state) => {
              if (state.activeEnvironmentId === active) return;
              active = state.activeEnvironmentId;
              changed();
            }),
          // A notice about a freeze goes away by itself.
          every(NOTICE_CLOCK_MS),
        ],
        listener,
      );
    },
  };
}

/**
 * Runs an action the machine's page offers now. False when it does not offer
 * it: the page the person tapped may be a moment old.
 */
export async function runMachineAction(
  core: PhoneCore,
  environmentId: EnvironmentId,
  action: MachineActionId,
): Promise<boolean> {
  const page = machinesSource(core).page(environmentId);
  const offered =
    page?.actions.some((entry) => entry.id === action && entry.enabled) === true ||
    page?.connection.some((entry) => entry.action === action && entry.enabled) === true;
  if (!offered) return false;
  const { environmentActions } = core;
  switch (action) {
    case "use":
    case "connect":
    case "retry":
      useStore.getState().setActiveEnvironmentId(environmentId);
      if (action !== "use") await environmentActions.reconnectSavedEnvironment(environmentId);
      return true;
    case "disconnect":
      await environmentActions.disconnectSavedEnvironment(environmentId);
      return true;
    case "switch-on":
    case "switch-off":
      await environmentActions.setSavedEnvironmentEnabled(environmentId, action === "switch-on");
      return true;
    default:
      // The others open a screen.
      return false;
  }
}

/** Saves the owner's choice of icon on the machine. False when this phone may not. */
export async function setMachineIcon(
  core: PhoneCore,
  environmentId: EnvironmentId,
  kind: EnvironmentMachineKind | null,
): Promise<boolean> {
  if (machinesSource(core).page(environmentId)?.iconEditable !== true) return false;
  return saveMachineIcon(core, environmentId, kind);
}

/** Without asking whether the page offers it. False while the machine has no connection. */
export async function saveMachineIcon(
  core: PhoneCore,
  environmentId: EnvironmentId,
  kind: EnvironmentMachineKind | null,
): Promise<boolean> {
  const client = core.registry.driver.supervisor.read(environmentId)?.client;
  if (client === undefined) return false;
  patchEnvironmentServerSettings(
    environmentId,
    await client.server.updateSettings({ environmentIcon: kind }),
  );
  return true;
}
