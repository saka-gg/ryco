import { connectionText } from "./texts.ts";
import {
  groupPairingCode,
  observeAccess,
  replaceCode,
  resolveAddDeviceView,
  showCode,
  type AddDeviceView,
  type ShownCode,
} from "@ryco/client-runtime/machineAccess/addDeviceCode";
import {
  applyAuthAccessEvent,
  EMPTY_AUTH_ACCESS_LIST,
  type AuthAccessList,
} from "@ryco/client-runtime/machineAccess/authAccess";
import { createRemoteMachineAccessApi } from "@ryco/client-runtime/machineAccess/remoteMachineAccess";
import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import type { AuthSessionId, EnvironmentId } from "@ryco/contracts";

import { every, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { connectionRowsSource } from "./connectionRowsSource.ts";
import {
  NO_ADDRESSES,
  readAdvertisedAddresses,
  type AdvertisedAddresses,
  type Reading,
} from "./model/advertisedAddresses.ts";
import {
  addDeviceDescription,
  addDeviceTitle,
  clientSessionRows,
  deadCodeHint,
  deadCodeTitle,
  deriveDirectAccessAvailability,
  deriveNetworkExposure,
  derivePairingShare,
  hasOtherClientSessions,
  machineAccessHeader,
  pairingLinkRows,
  pairingLinkShareUrl,
  revokeClientSessionConfirm,
  revokeOtherClientSessionsConfirm,
  revokePairingLinkConfirm,
  revokedOthersNotice,
  type ConfirmCopy,
} from "./model/machineAccessModel.ts";
import {
  createDirectAccessOperations,
  directAccessErrorMessage,
} from "./model/machineAccessOperations.ts";

/** What one connection to a machine said about its access. Another connection starts over. */
interface Live {
  readonly client: WsRpcClient | null;
  readonly managed: boolean;
  list: AuthAccessList;
  listStatus: Reading;
  readonly addresses: AdvertisedAddresses;
  readonly stop: () => void;
}

const NOTHING: Live = {
  client: null,
  managed: false,
  list: EMPTY_AUTH_ACCESS_LIST,
  listStatus: "idle",
  addresses: NO_ADDRESSES,
  stop: () => undefined,
};

const confirmation = ({ title, message, confirmText }: ConfirmCopy) => ({
  title,
  message,
  confirmLabel: confirmText,
});

const ENDPOINT_TONES = {
  Available: "available",
  Unavailable: "unavailable",
  Unknown: "unknown",
} as const;

/** A machine access call that was refused or failed, in one sentence. */
export class MachineAccessError extends Error {}

/**
 * One machine's access while a screen shows it: the node streams its links and
 * clients to an owner's direct connection only, so the stream is asked for
 * only then. The node decides again on every call.
 */
function createMachineAccess(core: PhoneCore, environmentId: EnvironmentId) {
  const { supervisor } = core.registry.driver;
  const rows = connectionRowsSource(core);
  const operations = createDirectAccessOperations(environmentId, {
    api: createRemoteMachineAccessApi(core.platform.httpClient),
    readHttpBaseUrl: (id) => core.registry.catalog.get(id)?.httpBaseUrl ?? null,
    readBearerToken: (id) => core.registry.catalog.readBearerToken(id),
  });
  const listeners = new Set<() => void>();
  let live = NOTHING;
  let stopSources: (() => void) | null = null;
  let shown: ShownCode | null = null;
  let creating = false;
  let codeError: string | null = null;

  const changed = () => {
    for (const listener of listeners) listener();
  };
  const machine = () =>
    rows.read().find((row) => row.record.environmentId === environmentId) ?? null;
  const header = () => {
    const row = machine();
    return machineAccessHeader(
      {
        directLabel: row?.record.label ?? null,
        directRole: row?.runtime.role ?? null,
        hubNode: null,
      },
      connectionText(),
    );
  };
  const availability = () => {
    const row = machine();
    return deriveDirectAccessAvailability(
      row === null
        ? null
        : {
            label: row.record.label,
            role: row.runtime.role,
            connected: row.runtime.connectionState === "connected",
            switchedOff: row.switchedOff,
            requiresAuth: row.runtime.authState === "requires-auth",
          },
      header().title,
      connectionText(),
    );
  };

  function open(client: WsRpcClient, managed: boolean): Live {
    let stopped = false;
    let stopStream = () => undefined as void;
    const next: Live = {
      client,
      managed,
      list: EMPTY_AUTH_ACCESS_LIST,
      listStatus: managed ? "loading" : "idle",
      addresses: readAdvertisedAddresses(
        () => client.server.getAdvertisedEndpoints(),
        () => update(() => undefined),
      ),
      stop: () => {
        stopped = true;
        stopStream();
      },
    };
    const update = (apply: () => void) => {
      if (stopped) return;
      apply();
      changed();
    };
    if (managed) {
      stopStream = client.server.subscribeAuthAccess(
        (event) =>
          update(() => {
            next.list = applyAuthAccessEvent(next.list, event);
            next.listStatus = "ready";
          }),
        {
          onResubscribe: () => update(() => (next.listStatus = "loading")),
          onError: () => update(() => (next.listStatus = "failed")),
        },
      );
    }
    return next;
  }

  /** Follows the machine's connection: a new one is asked again, a lost one is forgotten. */
  const follow = () => {
    const client = supervisor.read(environmentId)?.client ?? null;
    const managed = client !== null && availability().kind === "available";
    if (client === live.client && managed === live.managed) return;
    live.stop();
    live = client === null ? NOTHING : open(client, managed);
  };

  const observed = (nowMs: number) => {
    // Without a listing nothing says the code is gone.
    if (shown !== null && live.listStatus === "ready") {
      shown = observeAccess(shown, { ...live.list, nowMs });
    }
    return shown;
  };

  const run = async <Value>(action: string, call: () => Promise<Value>): Promise<Value> => {
    try {
      return await call();
    } catch (error) {
      throw new MachineAccessError(
        directAccessErrorMessage(error, action, header().title, connectionText()),
        {
          cause: error,
        },
      );
    }
  };

  return {
    subscribe: (listener: () => void): (() => void) => {
      const own = () => listener();
      listeners.add(own);
      stopSources ??= subscribeAll([rows.subscribe, (moved) => supervisor.subscribe(moved)], () => {
        follow();
        changed();
      });
      follow();
      return () => {
        listeners.delete(own);
        if (listeners.size > 0) return;
        stopSources?.();
        stopSources = null;
        live.stop();
        live = NOTHING;
      };
    },
    read: () => {
      const nowMs = Date.now();
      const t = connectionText();
      const { title, subtitle, known } = header();
      const available = availability();
      const network = deriveNetworkExposure(
        {
          endpoints: live.addresses.endpoints(),
          authPolicy: machine()?.runtime.serverConfig?.auth.policy ?? null,
        },
        t,
      );
      const links = pairingLinkRows(live.list.pairingLinks, nowMs, t);
      const clients = clientSessionRows(live.list.clientSessions, nowMs, t);
      return {
        state: {
          title,
          subtitle: known ? subtitle : t("access.noDirect"),
          known,
          unavailable:
            available.kind === "available"
              ? null
              : { title: available.title, detail: available.detail },
          linksStatus:
            live.listStatus === "failed"
              ? t("access.lost")
              : live.listStatus === "loading" && links.length === 0
                ? t("access.loadingLinks")
                : null,
          clientsStatus:
            clients.length > 0
              ? null
              : live.listStatus === "loading"
                ? t("access.loadingClients")
                : t("access.empty"),
          loading: live.listStatus === "loading",
          removeOthers: hasOtherClientSessions(live.list.clientSessions)
            ? confirmation(revokeOtherClientSessionsConfirm(title, t))
            : null,
          networkSummary: network.summary,
          tailscaleHttps: network.tailscaleHttps === null ? null : network.tailscaleHttps === "on",
          endpointsStatus: {
            idle: t("network.idle", { machine: title }),
            loading: t("network.loading"),
            failed: t("network.failed"),
            ready: network.endpoints.length === 0 ? t("network.empty") : null,
          }[live.addresses.status()],
          networkFootnote: network.footnote,
        },
        lists: {
          links: links.map((link) => ({
            id: link.id,
            title: link.title,
            detail: link.detail,
            note: link.note,
            status: null,
            live: false,
            canShare:
              link.credential !== null &&
              pairingLinkShareUrl(live.addresses.endpoints(), link.credential) !== null,
            revoke: confirmation(revokePairingLinkConfirm(link, t)),
          })),
          clients: clients.map((client) => ({
            id: client.sessionId as string,
            title: client.title,
            detail: client.detail,
            note: null,
            status: client.status,
            live: client.live,
            canShare: false,
            revoke: client.canRevoke
              ? confirmation(revokeClientSessionConfirm(client, title, t))
              : null,
          })),
          endpoints: network.endpoints.map((endpoint) => ({
            id: endpoint.id,
            title: endpoint.isDefault
              ? t("network.default", { label: endpoint.label })
              : endpoint.label,
            hint: endpoint.hint,
            address: endpoint.url,
            status: t(`network.${ENDPOINT_TONES[endpoint.status]}`),
            tone: ENDPOINT_TONES[endpoint.status],
          })),
        },
      };
    },
    readCode: (selectedEndpointId: string | null) => {
      const nowMs = Date.now();
      const t = connectionText();
      const { title } = header();
      const code = observed(nowMs);
      const view: AddDeviceView = resolveAddDeviceView({
        shown: code,
        reachable: live.addresses.reachable(),
        clientSessions: live.list.clientSessions,
        nowMs,
      });
      const share = derivePairingShare(
        {
          endpoints: live.addresses.endpoints(),
          selectedEndpointId,
          credential: null,
        },
        t,
      );
      const dead = view.kind === "expired" || view.kind === "used" || view.kind === "withdrawn";
      return {
        state: {
          title: addDeviceTitle(view, title, t),
          detail: addDeviceDescription(view, title, t),
          reachable: view.kind !== "unreachable",
          step:
            view.kind === "joined"
              ? ("joined" as const)
              : code === null
                ? creating
                  ? ("creating" as const)
                  : ("none" as const)
                : dead
                  ? ("dead" as const)
                  : ("live" as const),
          codeId: code?.code.id ?? null,
          countdown:
            view.kind === "code" && view.countdown !== null
              ? t("access.countdown", { time: view.countdown })
              : null,
          deadTitle: dead ? deadCodeTitle(view, t) : null,
          deadHint: dead ? deadCodeHint(view, t) : null,
          error: codeError,
          selectedEndpointId: share.selectedEndpointId,
          choices: [...share.choices],
        },
        lists: {},
      };
    },
    /**
     * One code at a time: the one on screen is withdrawn before the next is made. None for a
     * machine no other device can reach.
     */
    createCode: async (label: string): Promise<void> => {
      if (creating) return;
      creating = true;
      codeError = null;
      changed();
      const { addresses } = live;
      try {
        await addresses.settled();
      } catch (error) {
        creating = false;
        codeError = directAccessErrorMessage(
          error,
          connectionText()("operation.read"),
          header().title,
          connectionText(),
        );
        changed();
        throw new MachineAccessError(codeError, { cause: error });
      }
      if (!addresses.reachable()) {
        // The sheet says so; a code nobody can use would only stay listed.
        creating = false;
        changed();
        return;
      }
      const result = await replaceCode({
        operations,
        shown,
        nowMs: Date.now(),
        label: label.trim() === "" ? null : label.trim(),
      });
      creating = false;
      if (result.kind === "minted") {
        shown = showCode(result.code);
      } else {
        if (result.kind === "mint-failed") shown = null;
        codeError = directAccessErrorMessage(
          result.error,
          result.kind === "mint-failed"
            ? connectionText()("operation.create")
            : connectionText()("operation.withdraw"),
          header().title,
          connectionText(),
        );
      }
      changed();
      if (codeError !== null) throw new MachineAccessError(codeError);
    },
    shareCode: (selectedEndpointId: string | null) => {
      if (shown === null) throw new MachineAccessError(connectionText()("device.noCode"));
      const { credential } = shown.code;
      const share = derivePairingShare({
        endpoints: live.addresses.endpoints(),
        selectedEndpointId,
        credential,
      });
      return {
        code: credential,
        groups: [...groupPairingCode(credential)],
        link: share.url,
        qrLink: share.qrUrl,
        address: share.address,
      };
    },
    /** The code stays valid and listed; only this screen lets go of it. */
    closeCode: () => {
      shown = null;
      codeError = null;
      changed();
    },
    linkOf: (linkId: string) => {
      const row = pairingLinkRows(live.list.pairingLinks, Date.now()).find(
        (link) => link.id === linkId,
      );
      const link =
        row === undefined || row.credential === null
          ? null
          : pairingLinkShareUrl(live.addresses.endpoints(), row.credential);
      if (link === null) throw new MachineAccessError(connectionText()("device.noLink"));
      return link;
    },
    revokeLink: (linkId: string) =>
      run(connectionText()("operation.revoke"), () => operations.revokeCode(linkId)),
    removeClient: (sessionId: string) =>
      run(connectionText()("operation.remove"), () =>
        operations.revokeClientSession(sessionId as AuthSessionId),
      ),
    removeOthers: async () =>
      revokedOthersNotice(
        await run(connectionText()("operation.others"), () =>
          operations.revokeOtherClientSessions(),
        ),
        connectionText(),
      ),
  };
}

/** Each machine's access, made when a screen first asks for it. */
export function machineAccessSources(core: PhoneCore) {
  const byId = new Map<string, ReturnType<typeof createMachineAccess>>();
  return (environmentId: string) => {
    let access = byId.get(environmentId);
    if (access === undefined) {
      access = createMachineAccess(core, environmentId as EnvironmentId);
      byId.set(environmentId, access);
    }
    return access;
  };
}

/** Link expiry and "last connected" read in minutes; a code counts down in seconds. */
export const ACCESS_CLOCK = every(15_000);
export const CODE_CLOCK = every(1_000);
