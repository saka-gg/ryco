import { englishConnectionText } from "../texts.ts";
import type { HostedHubNode } from "@ryco/client-runtime/authorization";
import type {
  ServerClientSessionRecord,
  ServerPairingLinkRecord,
} from "@ryco/client-runtime/connection";
import {
  clientSessionDetail,
  clientSessionIsLive,
  clientSessionPrimaryLabel,
  pairingLinkCanShare,
  pairingLinkPrimaryLabel,
} from "@ryco/client-runtime/machineAccess/authAccess";
import {
  isQrShareableEndpoint,
  isTailscaleHttpsEndpoint,
  selectPairingEndpoint,
  selectQrEndpoint,
} from "@ryco/client-runtime/machineAccess/advertisedEndpoints";
import type { AddDeviceView } from "@ryco/client-runtime/machineAccess/addDeviceCode";
import type {
  AdvertisedEndpoint,
  AuthSessionRole,
  RelayEffectiveRole,
  ServerAuthPolicy,
} from "@ryco/contracts";
import { buildDirectPairingUrl } from "@ryco/shared/pairingUrl";

/**
 * The phone's machine access screen, as data: what this client may manage on
 * one machine, and how each list row reads.
 *
 * Who may do what is the node's and the Hub's decision; this only mirrors it so
 * the screen never offers a control the node would refuse, and says why when it
 * does not. Pairing links and clients go through the node's owner-only routes
 * over a direct connection (the Hub relay never carries them), and revoking a
 * node goes to the Hub with the account's owner role.
 */

/** What the direct half of the screen can show. */
export type DirectAccessAvailability =
  | { readonly kind: "available" }
  | {
      readonly kind: "unavailable";
      readonly reason:
        | "hub-only"
        | "not-owner"
        | "switched-off"
        | "needs-pairing"
        | "not-connected";
      readonly title: string;
      readonly detail: string;
    };

export interface DirectPairingInput {
  readonly label: string;
  readonly role: AuthSessionRole | null;
  readonly connected: boolean;
  readonly switchedOff: boolean;
  readonly requiresAuth: boolean;
}

/**
 * Whether this phone can manage the machine's pairing links and clients.
 *
 * The node lists them only to an owner session connected directly
 * (`subscribeAuthAccess` is direct-owner only, and the pairing routes check the
 * owner role), so a Hub-only machine and a client pairing are explained rather
 * than offered.
 */
export function deriveDirectAccessAvailability(
  direct: DirectPairingInput | null,
  machineLabel: string,
  t = englishConnectionText,
): DirectAccessAvailability {
  if (direct === null) {
    return {
      kind: "unavailable",
      reason: "hub-only",
      title: t("access.hubOnly"),
      detail: t("access.hubOnlyHint", { machine: machineLabel }),
    };
  }
  if (direct.switchedOff) {
    return {
      kind: "unavailable",
      reason: "switched-off",
      title: t("status.switched-off"),
      detail: t("access.switch", { machine: direct.label }),
    };
  }
  if (direct.requiresAuth) {
    return {
      kind: "unavailable",
      reason: "needs-pairing",
      title: t("access.pair"),
      detail: t("access.pairHint", { machine: direct.label }),
    };
  }
  if (direct.role !== null && direct.role !== "owner") {
    return {
      kind: "unavailable",
      reason: "not-owner",
      title: t("access.client"),
      detail: t("access.clientHint"),
    };
  }
  if (!direct.connected || direct.role === null) {
    return {
      kind: "unavailable",
      reason: "not-connected",
      title: t("access.offline"),
      detail: t("access.connect", { machine: direct.label }),
    };
  }
  return { kind: "available" };
}

/** What the Hub half of the screen can show for a node in the directory. */
export type HubRevokeAvailability =
  | { readonly kind: "available" }
  | { readonly kind: "unavailable"; readonly detail: string };

export function deriveHubRevokeAvailability(
  input: {
    readonly node: Pick<HostedHubNode, "revokedAt">;
    readonly signedIn: boolean;
    /** The Hub account's role (`account.role`), which is what the Hub checks. */
    readonly accountRole: RelayEffectiveRole | null;
  },
  t = englishConnectionText,
): HubRevokeAvailability {
  if (!input.signedIn) {
    return { kind: "unavailable", detail: t("access.signIn") };
  }
  if (input.node.revokedAt !== null) {
    return {
      kind: "unavailable",
      detail: t("access.revoked"),
    };
  }
  if (input.accountRole !== "owner") {
    return { kind: "unavailable", detail: t("access.owner") };
  }
  return { kind: "available" };
}

/** The screen's heading: the machine's name and how this phone reaches it. */
export function machineAccessHeader(
  input: {
    readonly directLabel: string | null;
    readonly directRole: AuthSessionRole | null;
    readonly hubNode: Pick<HostedHubNode, "label" | "effectiveRole"> | null;
  },
  t = englishConnectionText,
): { readonly title: string; readonly subtitle: string; readonly known: boolean } {
  const parts: string[] = [];
  if (input.directLabel !== null) {
    parts.push(
      input.directRole === null
        ? t("machine.title")
        : t(input.directRole === "owner" ? "access.ownerDirect" : "access.clientDirect"),
    );
  }
  if (input.hubNode !== null) {
    parts.push(t(`access.hub.${input.hubNode.effectiveRole}`));
  }
  const known = parts.length > 0;
  return {
    title:
      input.directLabel ?? (input.hubNode === null ? t("access.machine") : input.hubNode.label),
    subtitle: known ? parts.join(" · ") : t("access.none"),
    known,
  };
}

const PLATFORM_LABELS: Record<HostedHubNode["platformOs"], string> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
  unknown: englishConnectionText("access.unknown"),
};

export function hubNodePlatformLabel(
  node: Pick<HostedHubNode, "platformOs" | "platformArch">,
  t = englishConnectionText,
) {
  return `${node.platformOs === "unknown" ? t("access.unknown") : PLATFORM_LABELS[node.platformOs]} · ${node.platformArch}`;
}

/** "Expires in 4m" — coarse, because the row is read, not timed. */
export function expiresInLabel(
  expiresAt: string,
  nowMs: number,
  t = englishConnectionText,
): string {
  const remainingMs = Date.parse(expiresAt) - nowMs;
  if (!(remainingMs > 0)) return t("access.expired");
  const minutes = Math.ceil(remainingMs / 60_000);
  if (minutes < 60) return t("access.minutes", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("access.hours", { count: hours });
  return t("access.days", { count: Math.floor(hours / 24) });
}

/** "3h ago" from an ISO instant; "just now" under a minute. */
export function agoLabel(iso: string, nowMs: number, t = englishConnectionText): string {
  const elapsedMs = nowMs - Date.parse(iso);
  if (!(elapsedMs >= 60_000)) return t("access.justNow");
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 60) return t("access.mAgo", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("access.hAgo", { count: hours });
  return t("access.dAgo", { count: Math.floor(hours / 24) });
}

export interface PairingLinkRow {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  /** The credential to share; null for an owner link, which is listed only so it can be revoked. */
  readonly credential: string | null;
  readonly note: string | null;
}

/** The links the node still accepts, newest first; expired ones drop out on their own. */
export function pairingLinkRows(
  links: ReadonlyArray<ServerPairingLinkRecord>,
  nowMs: number,
  t = englishConnectionText,
): ReadonlyArray<PairingLinkRow> {
  return links
    .filter((link) => Date.parse(link.expiresAt) > nowMs)
    .map((link) => {
      const canShare = pairingLinkCanShare(link);
      return {
        id: link.id,
        title: pairingLinkPrimaryLabel(link, t(`link.${link.role}`)),
        detail: `${t(`role.${link.role}`)} · ${expiresInLabel(link.expiresAt, nowMs, t)}`,
        credential: canShare ? link.credential : null,
        note: canShare ? null : t("access.hidden"),
      };
    });
}

export interface ClientSessionRow {
  readonly sessionId: ServerClientSessionRecord["sessionId"];
  readonly title: string;
  readonly detail: string;
  /** The current device, its last connection or a pending one. */
  readonly status: string;
  readonly live: boolean;
  readonly current: boolean;
  /** This phone's own session is never offered for removal: it would cut the screen off. */
  readonly canRevoke: boolean;
}

export function clientSessionRows(
  sessions: ReadonlyArray<ServerClientSessionRecord>,
  nowMs: number,
  t = englishConnectionText,
): ReadonlyArray<ClientSessionRow> {
  return sessions.map((session) => {
    const live = clientSessionIsLive(session);
    const status = session.current
      ? t("access.current")
      : live
        ? t("status.connected")
        : session.lastConnectedAt === null
          ? t("access.notYet")
          : t("access.last", { time: agoLabel(session.lastConnectedAt, nowMs, t) });
    return {
      sessionId: session.sessionId,
      title: clientSessionPrimaryLabel(session),
      detail: clientSessionDetail(session, {
        role: t(`role.${session.role}`),
        deviceType:
          session.client.deviceType === "unknown" ? null : t(`device.${session.client.deviceType}`),
      }),
      status,
      live,
      current: session.current,
      canRevoke: !session.current,
    };
  });
}

/** Whether "Remove all other clients" has anything to remove. */
export function hasOtherClientSessions(sessions: ReadonlyArray<ServerClientSessionRecord>) {
  return sessions.some((session) => !session.current);
}

export interface ConfirmCopy {
  readonly title: string;
  readonly message: string;
  readonly confirmText: string;
}

export function revokePairingLinkConfirm(
  row: Pick<PairingLinkRow, "title">,
  t = englishConnectionText,
): ConfirmCopy {
  return {
    title: t("access.revoke", { title: row.title }),
    message: t("access.revokeHint"),
    confirmText: t("access.revokeLink"),
  };
}

export function revokeClientSessionConfirm(
  row: Pick<ClientSessionRow, "title">,
  machineLabel: string,
  t = englishConnectionText,
): ConfirmCopy {
  return {
    title: t("access.remove", { title: row.title }),
    message: t("access.removeHint", { machine: machineLabel }),
    confirmText: t("access.removeClient"),
  };
}

export function revokeOtherClientSessionsConfirm(
  machineLabel: string,
  t = englishConnectionText,
): ConfirmCopy {
  return {
    title: t("access.others"),
    message: t("access.othersHint", { machine: machineLabel }),
    confirmText: t("ui.removeOthers"),
  };
}

export function revokedOthersNotice(count: number, t = englishConnectionText): string {
  return t("access.removed", { count });
}

export interface NetworkEndpointRow {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly hint: string;
  readonly status: "Available" | "Unavailable" | "Unknown";
  readonly isDefault: boolean;
}

export interface NetworkExposureView {
  /** One sentence on whether the node listens beyond itself, when the node said. */
  readonly summary: string | null;
  readonly endpoints: ReadonlyArray<NetworkEndpointRow>;
  readonly tailscaleHttps: "on" | "off" | null;
  readonly footnote: string;
}

const STATUS_LABELS: Record<AdvertisedEndpoint["status"], NetworkEndpointRow["status"]> = {
  available: "Available",
  unavailable: "Unavailable",
  unknown: "Unknown",
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * The machine's reach, read-only. Network access and Tailscale HTTPS are changed
 * through the desktop app's own bridge on that machine (or the flags it was
 * started with); no node route changes them, so the phone only reports them.
 */
export function deriveNetworkExposure(
  input: {
    readonly endpoints: ReadonlyArray<AdvertisedEndpoint>;
    readonly authPolicy: ServerAuthPolicy | null;
  },
  t = englishConnectionText,
): NetworkExposureView {
  const pairingDefault = selectPairingEndpoint(input.endpoints);
  const tailscale = input.endpoints.find(isTailscaleHttpsEndpoint) ?? null;
  const summary =
    input.authPolicy === "remote-reachable"
      ? t("network.on")
      : input.authPolicy === "desktop-managed-local" || input.authPolicy === "loopback-browser"
        ? t("network.off")
        : input.authPolicy === "unsafe-no-auth"
          ? t("network.unsafe")
          : null;
  return {
    summary,
    endpoints: input.endpoints.map((endpoint) => ({
      id: endpoint.id,
      label: endpoint.label,
      url: hostOf(endpoint.httpBaseUrl),
      hint: t(`network.${endpoint.reachability}`),
      status: STATUS_LABELS[endpoint.status],
      isDefault: pairingDefault?.id === endpoint.id,
    })),
    tailscaleHttps: tailscale === null ? null : tailscale.status === "available" ? "on" : "off",
    footnote: t("network.hint"),
  };
}

export interface PairingShareView {
  /** The link to share, or null while there is no endpoint another device can reach. */
  readonly url: string | null;
  /** The QR payload: never a loopback address, which would make the scanner dial itself. */
  readonly qrUrl: string | null;
  readonly selectedEndpointId: string | null;
  /** The endpoint's address, for a computer that enters the code by hand. */
  readonly address: string | null;
  readonly choices: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly hint: string;
  }>;
}

/**
 * The link a minted code travels in: `<endpoint>/pair#token=…`, the direct
 * pairing link every Ryco client and the node's own web app open. The phone
 * does not mint hosted-app links: which hosted app a recipient uses is the
 * desktop's setting, not this phone's.
 */
export function derivePairingShare(
  input: {
    readonly endpoints: ReadonlyArray<AdvertisedEndpoint>;
    readonly selectedEndpointId: string | null;
    readonly credential: string | null;
  },
  t = englishConnectionText,
): PairingShareView {
  const selection = selectQrEndpoint(input.endpoints, { selectedId: input.selectedEndpointId });
  const shareable = input.endpoints.filter(isQrShareableEndpoint);
  const url =
    selection !== null && input.credential !== null
      ? buildDirectPairingUrl(selection.endpoint.httpBaseUrl, input.credential)
      : null;
  return {
    url,
    qrUrl: selection !== null && selection.qrShareable ? url : null,
    selectedEndpointId: selection === null ? null : selection.endpoint.id,
    address: selection === null ? null : endpointAddress(selection.endpoint.httpBaseUrl),
    choices:
      shareable.length >= 2
        ? shareable.map((endpoint) => ({
            id: endpoint.id,
            label: endpoint.label,
            hint: t(`network.${endpoint.reachability}`),
          }))
        : [],
  };
}

/** The link for one listed pairing link, for its Share action. */
export function pairingLinkShareUrl(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  credential: string,
): string | null {
  return derivePairingShare({ endpoints, selectedEndpointId: null, credential }).url;
}

/** The add-a-device sheet's heading, for the code's state. */
export function addDeviceTitle(
  view: AddDeviceView,
  machineLabel: string,
  t = englishConnectionText,
): string {
  switch (view.kind) {
    case "unreachable":
      return t("device.unreachable", { machine: machineLabel });
    case "joined":
      return t("device.joined", { name: view.deviceName });
    default:
      return t("ui.addDevice");
  }
}

export function addDeviceDescription(
  view: AddDeviceView,
  machineLabel: string,
  t = englishConnectionText,
): string {
  switch (view.kind) {
    case "unreachable":
      return t("device.unreachableHint", { machine: machineLabel });
    case "joined":
      return t("device.joinedHint", { machine: machineLabel });
    default:
      return t("device.pair", { machine: machineLabel });
  }
}

/** The headline over a code that can no longer pair anything. */
export function deadCodeTitle(view: AddDeviceView, t = englishConnectionText): string {
  switch (view.kind) {
    case "used":
      return t("device.used");
    case "withdrawn":
      return t("device.withdrawn");
    default:
      return t("device.expired");
  }
}

export function deadCodeHint(view: AddDeviceView, t = englishConnectionText): string {
  switch (view.kind) {
    case "used":
      return t("device.usedHint");
    case "withdrawn":
      return t("device.withdrawnHint");
    default:
      return t("device.expiredHint");
  }
}

/** `http://host:port` without the trailing slash, as another computer types it. */
export function endpointAddress(httpBaseUrl: string): string {
  return httpBaseUrl.replace(/\/$/u, "");
}
