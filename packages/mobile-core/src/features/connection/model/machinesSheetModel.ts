// The Machines sheet as the approved mockup draws it ("Machines sheet · per-machine rows",
// layout C, with the 4-button row the owner chose under the header): a calm list that only
// identifies and selects, and one page per machine with its actions, its connection, its
// settings, its access and its appearance. Pure, so every state's actions are tested here.
//
// Which action exists in which state is the code's rule, never this file's:
// `directNodeActions` for a machine paired directly, `deriveHubNodeSectionModel` for a Hub
// node. This model only places those actions.

import {
  isSavedEnvironmentOutOfReach,
  type SavedEnvironmentFailureKind,
} from "@ryco/client-runtime/connection/connectFailure";

import type { MachineTone } from "../../chats/model/machinePickerModel.ts";
import { englishConnectionText, type ConnectionText } from "../texts.ts";
import type { ConnectionRow } from "./connectionRows.ts";
import {
  directConnectActionLabel,
  directNodeActions,
  directTransportLabel,
  type DirectNodeAction,
} from "./nodesModel.ts";

export type DirectConnectionState = "connecting" | "connected" | "disconnected" | "error";

/**
 * The state the sheet works from. A machine out of reach that the backoff is trying again reads
 * as failed, so its page offers Retry, as its "Offline" status says, rather than Connect and
 * Disconnect for an attempt that will not land.
 */
export function directMachineConnectionState(
  state: DirectConnectionState,
  failureKind: SavedEnvironmentFailureKind | null | undefined,
): DirectConnectionState {
  return state === "connecting" && isSavedEnvironmentOutOfReach(failureKind) ? "error" : state;
}

/** What the sheet knows about a machine paired directly (`ConnectionRow`). */
export interface DirectMachineFacts {
  readonly plane: "direct";
  readonly label: string;
  /** The saved address, `host[:port]`. */
  readonly host: string;
  readonly transport: "LAN" | "Tailscale" | "Direct";
  readonly role: "owner" | "client" | null;
  readonly connectionState: DirectConnectionState;
  /** The status as the connection rows word it: "Connected", "Needs re-pair", "Switched off". */
  readonly statusLabel: string;
  readonly tone?: MachineTone;
  /**
   * Why it is not connected, in one plain sentence (`ConnectionRow.statusDetail`): "Can't reach
   * this machine. It may be off, asleep or on another network." Never the platform's error text.
   */
  readonly statusDetail: string | null;
  readonly needsRepair: boolean;
  readonly switchedOff: boolean;
  readonly selected: boolean;
  readonly freezeNotice: string | null;
}

function endpointLabel(httpBaseUrl: string, t: ConnectionText): string {
  try {
    return new URL(httpBaseUrl).host;
  } catch {
    return t("machine.saved");
  }
}

function transportWord(httpBaseUrl: string): DirectMachineFacts["transport"] {
  const label = directTransportLabel(httpBaseUrl);
  return label === "Direct" ? "Direct" : label === "LAN · Direct" ? "LAN" : "Tailscale";
}

/** What the Machines sheet knows about a machine paired directly. */
export function directMachineFacts(
  input: {
    readonly row: Omit<ConnectionRow, "displayState">;
    readonly selected: boolean;
    readonly freezeNotice: string | null;
  },
  t = englishConnectionText,
): DirectMachineFacts {
  const { row } = input;
  return {
    plane: "direct",
    label: row.record.label,
    host: endpointLabel(row.record.httpBaseUrl, t),
    transport: transportWord(row.record.httpBaseUrl),
    role: row.runtime.role,
    connectionState: directMachineConnectionState(
      row.runtime.connectionState,
      row.runtime.lastErrorKind,
    ),
    statusLabel: row.statusLabel,
    statusDetail: row.statusDetail,
    needsRepair: row.runtime.authState === "requires-auth",
    switchedOff: row.switchedOff,
    selected: input.selected,
    freezeNotice: input.freezeNotice,
  };
}

/** What the sheet knows about a Hub node (`deriveHubNodeSectionModel`). */
export interface HubMachineFacts {
  readonly plane: "hub";
  readonly label: string;
  /** "Owner", "Operator", "Viewer". */
  readonly role: string;
  readonly tone: MachineTone;
  /** The selected node's live status label, else its directory presence: "Online", "Legacy". */
  readonly status: string;
  readonly revoked: boolean;
  /** Offline in the directory. */
  readonly offline: boolean;
  /** "since 14:02" while offline, when the directory knows. */
  readonly offlineSince: string | null;
  readonly reach: "Hub relay" | "Direct";
  /** "Not verified", "Identity changed", "Encrypted · Account trusted". */
  readonly trustDetail: string | null;
  /** "Adding direct access…" or why the last attempt failed. */
  readonly directNotice: string | null;
  readonly routeNotice: string | null;
  readonly freezeNotice: string | null;
  readonly selected: boolean;
  /** What Use does: select the node, open its verification first, or nothing yet. */
  readonly primary: "use" | "verify" | null;
  readonly canRename: boolean;
  /** Add or remove direct access, when either applies now. */
  readonly directAccess: "add" | "remove" | null;
  readonly linked: boolean;
  readonly canOpenAccess: boolean;
  readonly canOpenSecurity: boolean;
}

export type MachineFacts = DirectMachineFacts | HubMachineFacts;

export const MACHINE_ACTION_IDS = [
  "use",
  "connect",
  "retry",
  "re-pair",
  "switch-on",
  "switch-off",
  "verify",
  "in-use",
  "disconnect",
  "add-direct",
  "remove-direct",
  "rename",
  "access",
] as const;
export type MachineActionId = (typeof MACHINE_ACTION_IDS)[number];

/** The SF Symbols of the actions' buttons. */
export type MachineActionSymbol =
  | "arrow.clockwise"
  | "bolt.horizontal.circle"
  | "bolt.slash"
  | "checkmark"
  | "checkmark.circle"
  | "checkmark.shield"
  | "key"
  | "link"
  | "pencil"
  | "power"
  | "qrcode.viewfinder"
  | "wifi.slash";

export interface MachineAction {
  readonly id: MachineActionId;
  readonly label: string;
  readonly symbol: MachineActionSymbol;
  /** Unavailable actions keep their place, dimmed, so the row never reflows. */
  readonly enabled: boolean;
  readonly accessibilityLabel: string;
}

export type MachineInfoRow =
  | { readonly kind: "value"; readonly label: string; readonly value: string }
  | {
      readonly kind: "toggle";
      readonly label: string;
      readonly value: boolean;
      readonly enabled: boolean;
      /** The action the switch runs from its current value. */
      readonly action: MachineActionId;
    }
  | { readonly kind: "action"; readonly label: string; readonly action: MachineActionId };

export interface MachineListRowModel {
  readonly tone: MachineTone;
  /** The detail line's first word, amber while connecting: "Connected", "Connecting…". */
  readonly status: string;
  readonly statusConnecting: boolean;
  /** The rest of the detail line after the status: " · LAN · 127.0.0.1:14144". */
  readonly detailRest: string;
  /** Why the machine just dropped or which part of the way fails, in the warning colour. */
  readonly notice: string | null;
  /** Why a machine is not connected, said calmly in the muted colour (out of reach, refused). */
  readonly hint: string | null;
  readonly dimmed: boolean;
  readonly accessibilityLabel: string;
}

export interface MachineDetailModel {
  readonly tone: MachineTone;
  readonly dimmed: boolean;
  /** Under the name: "Connected · LAN · Direct", "Offline since 14:02". */
  readonly statusLine: string;
  /** Under the status line, muted: why the machine is not connected. */
  readonly hint: string | null;
  readonly notices: ReadonlyArray<string>;
  /** The 4 buttons under the header, always 4, in this order. */
  readonly actions: readonly [MachineAction, MachineAction, MachineAction, MachineAction];
  readonly connection: ReadonlyArray<MachineInfoRow>;
  readonly connectionFooter: string | null;
  /** Hub nodes: their §13.1.1 security page sits in Access. */
  readonly security: boolean;
  readonly accessFooter: string;
  readonly renameEnabled: boolean;
  readonly iconFooter: string | null;
  /** Forget is direct only: a Hub node is revoked from its Access page. */
  readonly forget: boolean;
}

/** The confirmation Forget asks first, the same words the sheet always used. */
export function forgetMachineConfirm(
  label: string,
  t = englishConnectionText,
): {
  readonly title: string;
  readonly message: string;
  readonly confirmText: string;
} {
  return {
    title: t("machine.forget", { machine: label }),
    message: t("machine.forgetHint"),
    confirmText: t("machine.forgetAction"),
  };
}

export const MACHINES_SHEET_FOOTER = englishConnectionText("machine.footer");
export const FORGET_FOOTER = englishConnectionText("machine.forgetFooter");
export const ICON_FOOTER = englishConnectionText("machine.iconOwner");
export const SWITCHED_OFF_SETTINGS_FOOTER = englishConnectionText("machine.switchOn");

/** Why the machine's settings take no change now, said for the machine's own state. */
export function machineSettingsFooter(
  facts: MachineFacts,
  readOnlyReason: string | null,
  t = englishConnectionText,
): string | null {
  if (facts.plane === "direct" && facts.switchedOff) return t("machine.switchOn");
  return readOnlyReason;
}

const CONNECTING = "Connecting";

function directTone(facts: DirectMachineFacts): MachineTone {
  if (facts.tone !== undefined) return facts.tone;
  if (facts.switchedOff) return "offline";
  // The connection rows' own words (`connectionTone.ts`), so the ring never disagrees with them.
  if (facts.statusLabel === "Connected") return "connected";
  if (facts.statusLabel === CONNECTING) return "connecting";
  return "offline";
}

/** A switched-off machine is not trying to connect, so it has nothing to explain. */
function directHint(facts: DirectMachineFacts): string | null {
  return facts.switchedOff || directTone(facts) === "connected" ? null : facts.statusDetail;
}

function directReach(facts: DirectMachineFacts, t: ConnectionText): string {
  return t(
    facts.transport === "Direct"
      ? "reach.direct"
      : facts.transport === "LAN"
        ? "reach.lan"
        : "reach.tailscale",
  );
}

function statusWord(status: string, connecting: boolean, t: ConnectionText): string {
  return connecting && (status === CONNECTING || status === t("status.connecting"))
    ? t("status.busy")
    : status;
}

function joinRest(parts: ReadonlyArray<string | null>): string {
  return parts
    .filter((part): part is string => part !== null && part !== "")
    .map((part) => ` · ${part}`)
    .join("");
}

function hubStatus(facts: HubMachineFacts, t: ConnectionText): string {
  if (facts.revoked) return t("machine.revoked");
  if (facts.offline)
    return facts.offlineSince
      ? t("machine.offlineSince", { since: facts.offlineSince })
      : t("status.offline");
  return facts.status;
}

export function machineListRow(
  facts: MachineFacts,
  t = englishConnectionText,
): MachineListRowModel {
  if (facts.plane === "direct") {
    const tone = directTone(facts);
    const connecting = tone === "connecting";
    const status = statusWord(facts.statusLabel, connecting, t);
    const detailRest = joinRest([
      facts.transport === "Direct" ? t("reach.direct") : facts.transport,
      facts.host,
    ]);
    return {
      tone,
      status,
      statusConnecting: connecting,
      detailRest,
      notice: facts.freezeNotice,
      hint: directHint(facts),
      dimmed: facts.switchedOff,
      accessibilityLabel: accessibilityLabel(
        facts.label,
        [`${status}${detailRest}`, directHint(facts)].filter(Boolean).join(", "),
        facts,
        t,
      ),
    };
  }
  const connecting = facts.tone === "connecting";
  const status = statusWord(hubStatus(facts, t), connecting, t);
  const shortReach =
    facts.offline || facts.revoked ? null : facts.reach === "Direct" ? t("reach.direct") : "Hub";
  const detailRest = joinRest([shortReach, facts.role, facts.directNotice]);
  const lead = facts.trustDetail ? `${facts.trustDetail} · ` : "";
  return {
    tone: facts.tone,
    status: `${lead}${status}`,
    statusConnecting: connecting,
    detailRest,
    notice: facts.routeNotice ?? facts.freezeNotice,
    hint: null,
    dimmed: false,
    accessibilityLabel: accessibilityLabel(facts.label, `${lead}${status}${detailRest}`, facts, t),
  };
}

function accessibilityLabel(
  label: string,
  detail: string,
  facts: MachineFacts,
  t: ConnectionText,
): string {
  const notice =
    facts.plane === "direct" ? facts.freezeNotice : (facts.routeNotice ?? facts.freezeNotice);
  return [label, detail, facts.selected ? t("machine.selected") : null, notice]
    .filter((part): part is string => part !== null)
    .join(", ");
}

function action(
  t: ConnectionText,
  id: MachineActionId,
  symbol: MachineActionSymbol,
  machine: string,
  enabled = true,
): MachineAction {
  return {
    id,
    symbol,
    enabled,
    label: t(`action.${id}`),
    accessibilityLabel: t(`spoken.${id}`, { machine }),
  };
}

const IN_USE_SYMBOL: MachineActionSymbol = "checkmark";

function directActions(
  facts: DirectMachineFacts,
  allowed: ReadonlyArray<DirectNodeAction>,
  t: ConnectionText,
): MachineDetailModel["actions"] {
  const has = (id: DirectNodeAction) => allowed.includes(id);
  const name = facts.label;
  let primary: MachineAction;
  if (has("switch-on")) primary = action(t, "switch-on", "power", name);
  else if (has("re-pair")) primary = action(t, "re-pair", "qrcode.viewfinder", name);
  else if (has("connect")) {
    const label = directConnectActionLabel(facts);
    primary =
      label === "Use"
        ? action(t, "use", "checkmark.circle", name)
        : label === "Retry"
          ? action(t, "retry", "arrow.clockwise", name)
          : action(t, "connect", "link", name);
  } else primary = action(t, "in-use", IN_USE_SYMBOL, name, false);
  // A machine that refused its pairing offers Re-pair first and keeps Retry next to it.
  const second = has("disconnect")
    ? action(t, "disconnect", "wifi.slash", name)
    : has("re-pair") && has("connect")
      ? action(t, "retry", "arrow.clockwise", name)
      : action(t, "disconnect", "wifi.slash", name, false);
  return [
    primary,
    second,
    action(t, "rename", "pencil", name, has("rename")),
    action(t, "access", "key", name),
  ];
}

function hubActions(facts: HubMachineFacts, t: ConnectionText): MachineDetailModel["actions"] {
  const name = facts.label;
  const primary = facts.selected
    ? action(t, "in-use", IN_USE_SYMBOL, name, false)
    : facts.primary === "verify"
      ? action(t, "verify", "checkmark.shield", name)
      : action(t, "use", "checkmark.circle", name, facts.primary === "use");
  const direct =
    facts.directAccess === "remove"
      ? action(t, "remove-direct", "bolt.slash", name, true)
      : action(t, "add-direct", "bolt.horizontal.circle", name, facts.directAccess === "add");
  return [
    primary,
    direct,
    action(t, "rename", "pencil", name, facts.canRename),
    action(t, "access", "key", name, facts.canOpenAccess),
  ];
}

export function machineDetail(
  facts: MachineFacts,
  input: { readonly iconEditable: boolean },
  t = englishConnectionText,
): MachineDetailModel {
  const iconFooter = input.iconEditable ? null : t("machine.iconOwner");
  if (facts.plane === "direct") {
    const allowed = directNodeActions(facts);
    const tone = directTone(facts);
    const connection: MachineInfoRow[] = [
      { kind: "value", label: t("machine.status"), value: facts.statusLabel },
      { kind: "value", label: t("machine.reach"), value: directReach(facts, t) },
      { kind: "value", label: t("ui.address"), value: facts.host },
      // A switched-off machine reports no role; "Role pending" would read as a fault.
      ...(facts.switchedOff && facts.role === null
        ? []
        : [
            {
              kind: "value",
              label: t("machine.pairing"),
              value: t(`role.${facts.role ?? "pending"}`),
            } as const,
          ]),
      {
        kind: "toggle",
        label: t("machine.enabled"),
        value: !facts.switchedOff,
        enabled: true,
        action: facts.switchedOff ? "switch-on" : "switch-off",
      },
    ];
    if (allowed.includes("disconnect")) {
      connection.push({ kind: "action", label: t("action.disconnect"), action: "disconnect" });
    }
    return {
      tone,
      dimmed: facts.switchedOff,
      statusLine: `${statusWord(facts.statusLabel, tone === "connecting", t)} · ${directReach(facts, t)}`,
      hint: directHint(facts),
      notices: facts.freezeNotice ? [facts.freezeNotice] : [],
      actions: directActions(facts, allowed, t),
      connection,
      connectionFooter: null,
      security: false,
      accessFooter: facts.role === "client" ? t("machine.client") : t("machine.manage"),
      renameEnabled: allowed.includes("rename"),
      iconFooter,
      forget: allowed.includes("forget"),
    };
  }
  const status = hubStatus(facts, t);
  const reach = t(facts.reach === "Direct" ? "reach.direct" : "reach.relay");
  return {
    tone: facts.tone,
    dimmed: false,
    hint: null,
    statusLine: [
      facts.trustDetail,
      statusWord(status, facts.tone === "connecting", t),
      facts.offline || facts.revoked ? null : reach,
    ]
      .filter((part): part is string => part !== null)
      .join(" · "),
    notices: [facts.routeNotice, facts.freezeNotice, facts.directNotice].filter(
      (notice): notice is string => notice !== null,
    ),
    actions: hubActions(facts, t),
    connection: [
      { kind: "value", label: t("machine.status"), value: status },
      { kind: "value", label: t("machine.reach"), value: reach },
      { kind: "value", label: t("machine.role"), value: facts.role },
      {
        kind: "toggle",
        label: t("machine.direct"),
        value: facts.linked,
        enabled: facts.directAccess !== null,
        action: facts.linked ? "remove-direct" : "add-direct",
      },
    ],
    connectionFooter:
      !facts.linked && facts.directAccess === null
        ? t("machine.directHint", { machine: facts.label })
        : null,
    security: facts.canOpenSecurity,
    accessFooter: t("machine.hubAccess"),
    renameEnabled: facts.canRename,
    iconFooter,
    forget: false,
  };
}
