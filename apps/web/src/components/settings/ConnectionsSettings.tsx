import {
  ChevronDownIcon,
  ChevronsLeftRightEllipsisIcon,
  PlusIcon,
  QrCodeIcon,
  RefreshCwIcon,
  TerminalIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  type AdvertisedEndpoint,
  type DesktopDiscoveredSshHost,
  type DesktopSshEnvironmentTarget,
  type DesktopServerExposureState,
  type EnvironmentId,
} from "@ryco/contracts";
import {
  describeHostFreeze,
  isSavedEnvironmentSwitchedOff,
  SavedEnvironmentSwitchedOffError,
} from "@ryco/client-runtime/connection";
import { settingsDevicesMessages } from "@ryco/client-runtime/i18n/messages/settingsDevices";
import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { type Translator, useTranslation } from "../../i18n";
import { type LocaleFormatters, useLocaleFormatters } from "../../i18n/formatters";
import { resolveDesktopPairingUrl, resolveHostedPairingUrl } from "./pairingUrls";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";
import { Input } from "../ui/input";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { ScrollArea } from "../ui/scroll-area";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Group, GroupSeparator } from "../ui/group";
import { AnimatedHeight } from "../AnimatedHeight";
import { HubSection } from "./HubSection";
import { DesktopConversationCacheRow } from "./DesktopConversationCacheRow";
import { DesktopKeepAwakeRow } from "./DesktopKeepAwakeRow";
import { DesktopLaunchAtLoginRow } from "./DesktopLaunchAtLoginRow";
import { PAIRING_LINK_TARGET_ID } from "./settingsSearchReveal";
import { savedChangeRelaunch, useDesktopRelaunchGuard } from "./useDesktopRelaunchGuard";
import {
  isHostedAppPairingUrl,
  resolveAdvertisedEndpointPairingUrl,
  savedBackendConnectionAction,
  savedBackendNeedsRepair,
  savedBackendRepairHost,
  savedPairingLifetimeNote,
} from "./ConnectionsSettings.logic";
import {
  endpointDefaultPreferenceKey,
  isQrShareableBaseUrl,
  isTailscaleHttpsEndpoint,
  selectPairingEndpoint,
  selectQrEndpoint,
} from "@ryco/client-runtime/machineAccess/advertisedEndpoints";
import {
  addDeviceCodeFromCredential,
  type AddDeviceOperations,
} from "@ryco/client-runtime/machineAccess/addDeviceCode";
import {
  clientSessionIsLive,
  clientSessionPrimaryLabel,
  pairingLinkCanShare,
  removeClientSession,
  removePairingLink,
  sortClientSessions,
  sortPairingLinks,
  toServerClientSessionRecord,
  toServerPairingLinkRecord,
  upsertClientSession,
  upsertPairingLink,
} from "@ryco/client-runtime/machineAccess/authAccess";
import { AddDeviceButton, AddDeviceDialogHost } from "./AddDeviceEntry";
import { useLocalSessionAccess } from "./localSessionAccess";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { getPairingTokenFromUrl, setPairingTokenOnUrl } from "../../pairingUrl";
import { readHostedPairingRequest } from "../../hostedPairing";
import {
  createServerPairingCredential,
  revokeOtherServerClientSessions,
  revokeServerClientSession,
  revokeServerPairingLink,
  isPrimaryLoopbackHostname,
  type ServerClientSessionRecord,
  type ServerPairingLinkRecord,
} from "~/environments/primary";
import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import {
  type SavedEnvironmentRecord,
  type SavedEnvironmentRuntimeState,
  useSavedEnvironmentRegistryStore,
  useSavedEnvironmentRuntimeStore,
  addSavedEnvironment,
  connectDesktopSshEnvironment,
  disconnectSavedEnvironment,
  getPrimaryEnvironmentConnection,
  reconnectSavedEnvironment,
  removeSavedEnvironment,
} from "~/environments/runtime";
import { setSavedEnvironmentEnabled } from "~/environments/runtime/savedEnvironmentSwitch";
import { useUiStateStore } from "~/uiStateStore";
import { resolveServerConfigVersionMismatch } from "~/versionSkew";
import { useServerConfig } from "~/rpc/serverState";
import { errorMessage } from "~/lib/errorMessage";

const DEFAULT_TAILSCALE_SERVE_PORT = 443;

type DevicesTranslator = Translator<typeof settingsDevicesMessages.source>;

function formatAccessTimestamp(value: string, formatters: LocaleFormatters): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return formatters.date(parsed, "dateTime");
}

/** "Role · Device type · OS · Browser · IP", leaving out what the node does not know. */
function clientSessionDetail(t: DevicesTranslator, clientSession: ServerClientSessionRecord) {
  const deviceType = clientSession.client.deviceType;
  return [
    t(`role.${clientSession.role}`),
    deviceType !== "unknown" ? t(`deviceType.${deviceType}`) : null,
    clientSession.client.os ?? null,
    clientSession.client.browser ?? null,
    clientSession.client.ipAddress ?? null,
  ]
    .filter((value): value is string => value !== null)
    .join(" · ");
}

type ConnectionStatusDotProps = {
  tooltipText?: string | null;
  dotClassName: string;
  pingClassName?: string | null;
};

function ConnectionStatusDot({
  tooltipText,
  dotClassName,
  pingClassName,
}: ConnectionStatusDotProps) {
  const dotContent = (
    <>
      {pingClassName ? (
        <span
          className={cn(
            "absolute inline-flex h-full w-full animate-status-ping rounded-full",
            pingClassName,
          )}
        />
      ) : null}
      <span className={cn("relative inline-flex size-2 rounded-full", dotClassName)} />
    </>
  );

  if (!tooltipText) {
    return (
      <span className="relative flex size-3 shrink-0 items-center justify-center">
        {dotContent}
      </span>
    );
  }

  const dot = (
    <button
      type="button"
      title={tooltipText}
      aria-label={tooltipText}
      className="relative flex size-3 shrink-0 cursor-help items-center justify-center rounded-full outline-hidden"
    >
      {dotContent}
    </button>
  );

  return (
    <Tooltip>
      <TooltipTrigger render={dot} />
      <TooltipPopup side="top" className="max-w-80 whitespace-pre-wrap leading-tight">
        {tooltipText}
      </TooltipPopup>
    </Tooltip>
  );
}

function getSavedBackendStatusTooltip(
  runtime: SavedEnvironmentRuntimeState | null,
  record: SavedEnvironmentRecord,
  nowMs: number,
  t: DevicesTranslator,
  formatters: LocaleFormatters,
) {
  const connectionState = runtime?.connectionState ?? "disconnected";

  if (isSavedEnvironmentSwitchedOff(record)) {
    return t("status.switchedOffTooltip");
  }

  if (savedBackendNeedsRepair(runtime, record)) {
    return runtime?.lastError ?? t("status.pairingRejected");
  }

  if (connectionState === "connected") {
    const connectedAt = runtime?.connectedAt ?? record.lastConnectedAt;
    return connectedAt
      ? t("status.connectedSince", { time: formatters.relativeTime(connectedAt, nowMs) })
      : null;
  }

  if (connectionState === "connecting") {
    return null;
  }

  if (connectionState === "error") {
    return runtime?.lastError ?? t("status.unknownError");
  }

  return record.lastConnectedAt
    ? t("status.lastConnectedAt", {
        time: formatAccessTimestamp(record.lastConnectedAt, formatters),
      })
    : t("status.notConnectedYet");
}

function formatDesktopSshTarget(target: NonNullable<SavedEnvironmentRecord["desktopSsh"]>): string {
  const authority = target.username ? `${target.username}@${target.hostname}` : target.hostname;
  return target.port ? `${authority}:${target.port}` : authority;
}

function parseManualDesktopSshTarget(
  input: {
    readonly host: string;
    readonly username: string;
    readonly port: string;
  },
  t: DevicesTranslator,
): DesktopSshEnvironmentTarget {
  const rawHost = input.host.trim();
  if (rawHost.length === 0) {
    throw new Error(t("ssh.hostRequired"));
  }

  let hostname = rawHost;
  let username = input.username.trim() || null;
  let port: number | null = null;

  const atIndex = hostname.lastIndexOf("@");
  if (atIndex > 0) {
    const inlineUsername = hostname.slice(0, atIndex).trim();
    hostname = hostname.slice(atIndex + 1).trim();
    if (!username && inlineUsername.length > 0) {
      username = inlineUsername;
    }
  }

  const bracketedHostMatch = /^\[([^\]]+)\](?::(\d+))?$/u.exec(hostname);
  if (bracketedHostMatch) {
    hostname = bracketedHostMatch[1]!.trim();
    if (bracketedHostMatch[2]) {
      port = Number.parseInt(bracketedHostMatch[2], 10);
    }
  } else {
    const colonSegments = hostname.split(":");
    if (colonSegments.length === 2 && /^\d+$/u.test(colonSegments[1] ?? "")) {
      hostname = colonSegments[0]!.trim();
      port = Number.parseInt(colonSegments[1]!, 10);
    }
  }

  const rawPort = input.port.trim();
  if (rawPort.length > 0) {
    port = Number.parseInt(rawPort, 10);
  }

  if (hostname.length === 0) {
    throw new Error(t("ssh.hostRequired"));
  }

  if (port !== null && (!Number.isInteger(port) || port <= 0 || port > 65_535)) {
    throw new Error(t("ssh.portRange"));
  }

  return {
    alias: hostname,
    hostname,
    username,
    port,
  };
}

function parsePairingUrlFields(
  input: string,
): { readonly host: string; readonly pairingCode: string } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  try {
    const urlLikeInput =
      /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//u.test(trimmed) || trimmed.startsWith("//")
        ? trimmed
        : `https://${trimmed}`;
    const url = new URL(urlLikeInput, window.location.origin);
    const hostedPairingRequest = readHostedPairingRequest(url);
    if (hostedPairingRequest) {
      return {
        host: hostedPairingRequest.host,
        pairingCode: hostedPairingRequest.token,
      };
    }

    const pairingCode = getPairingTokenFromUrl(url);
    if (!pairingCode) return null;
    return {
      host: url.origin,
      pairingCode,
    };
  } catch {
    return null;
  }
}

function parseRemotePairingFields(
  input: { readonly host: string; readonly pairingCode: string },
  t: DevicesTranslator,
): {
  readonly host: string;
  readonly pairingCode: string;
} {
  const parsedPairingUrl = parsePairingUrlFields(input.host);
  if (parsedPairingUrl) return parsedPairingUrl;

  const host = input.host.trim();
  const pairingCode = input.pairingCode.trim();
  if (!host) {
    throw new Error(t("remote.hostRequired"));
  }
  if (!pairingCode) {
    throw new Error(t("remote.codeRequired"));
  }
  return { host, pairingCode };
}

function formatDesktopSshConnectionError(error: unknown, t: DevicesTranslator): string {
  const fallback = t("ssh.connectFailed");
  const rawMessage = errorMessage(error, fallback);
  const withoutIpcPrefix = rawMessage.replace(
    /^Error invoking remote method 'desktop:ensure-ssh-environment':\s*/u,
    "",
  );
  const withoutTaggedErrorPrefix = withoutIpcPrefix.replace(/^Ssh[A-Za-z]+Error:\s*/u, "");
  return withoutTaggedErrorPrefix.trim() || fallback;
}

/** Example values the add-environment form shows: hosts, codes and user names, not prose. */
const REMOTE_HOST_SAMPLE = "backend.example.com";
const PAIRING_CODE_SAMPLE = "PAIRCODE";
const SSH_USER_SAMPLE = "root";
const SSH_MODE_TITLE = "SSH";

/** Direct row in the card – same pattern as the Provider / ACP-agent list rows. */
const ITEM_ROW_CLASSNAME = "border-t border-border/60 px-4 py-3.5 first:border-t-0 sm:px-5";
const ENDPOINT_ROW_CLASSNAME = "border-t border-border/60 px-4 py-2.5 first:border-t-0 sm:px-5";

const ITEM_ROW_INNER_CLASSNAME =
  "flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between";

type AccessSectionPresentation = "current" | "endpoint-rail";

function accessRowClassName(_presentation: AccessSectionPresentation) {
  return ITEM_ROW_CLASSNAME;
}

function endpointRowClassName(presentation: AccessSectionPresentation, isAvailable: boolean) {
  if (presentation === "endpoint-rail") {
    return cn(
      "relative border-t border-border/60 px-4 py-3.5 first:border-t-0 sm:px-5",
      !isAvailable && "bg-muted/20",
    );
  }

  return cn(ENDPOINT_ROW_CLASSNAME, !isAvailable && "bg-muted/24");
}

function hostedHttpsCompatibilityLabel(
  compatibility: AdvertisedEndpoint["compatibility"]["hostedHttpsApp"],
  t: DevicesTranslator,
): string | null {
  switch (compatibility) {
    case "mixed-content-blocked":
      return t("hosted.blocked");
    case "requires-configuration":
      return t("hosted.setupRequired");
    default:
      return null;
  }
}

function hostedHttpsCompatibilityDescription(
  compatibility: AdvertisedEndpoint["compatibility"]["hostedHttpsApp"],
  t: DevicesTranslator,
): string | null {
  switch (compatibility) {
    case "mixed-content-blocked":
      return t("hosted.blockedDescription");
    case "requires-configuration":
      return t("hosted.setupRequiredDescription");
    default:
      return null;
  }
}

/** The dialog's only reach into the node: mint a client code, revoke one code. */
const ADD_DEVICE_OPERATIONS: AddDeviceOperations = {
  createCode: async (label) =>
    addDeviceCodeFromCredential(await createServerPairingCredential(label ?? undefined)),
  revokeCode: (id) => revokeServerPairingLink(id),
};

function resolveCurrentOriginPairingUrl(credential: string): string {
  const url = new URL("/pair", window.location.href);
  return setPairingTokenOnUrl(url, credential).toString();
}

type PairingLinkListRowProps = {
  pairingLink: ServerPairingLinkRecord;
  endpointUrl: string | null | undefined;
  endpoints: ReadonlyArray<AdvertisedEndpoint>;
  defaultEndpointKey: string | null;
  presentation?: AccessSectionPresentation;
  revokingPairingLinkId: string | null;
  onRevoke: (id: string) => void;
};

const PairingLinkListRow = memo(function PairingLinkListRow({
  pairingLink,
  endpointUrl,
  endpoints,
  defaultEndpointKey,
  presentation = "current",
  revokingPairingLinkId,
  onRevoke,
}: PairingLinkListRowProps) {
  const t = useTranslation(settingsDevicesMessages);
  const formatters = useLocaleFormatters();
  const nowMs = useRelativeTimeTick(1_000);
  const expiresAtMs = useMemo(
    () => new Date(pairingLink.expiresAt).getTime(),
    [pairingLink.expiresAt],
  );
  const [isRevealDialogOpen, setIsRevealDialogOpen] = useState(false);

  const currentOriginPairingUrl = useMemo(
    () => resolveCurrentOriginPairingUrl(pairingLink.credential),
    [pairingLink.credential],
  );
  const hostedPairingUrl = useMemo(
    () =>
      endpointUrl != null && endpointUrl !== ""
        ? resolveHostedPairingUrl(endpointUrl, pairingLink.credential)
        : null,
    [endpointUrl, pairingLink.credential],
  );
  const endpointPairingUrl = useMemo(() => {
    const endpoint = selectPairingEndpoint(endpoints, defaultEndpointKey);
    return endpoint ? resolveAdvertisedEndpointPairingUrl(endpoint, pairingLink.credential) : null;
  }, [defaultEndpointKey, endpoints, pairingLink.credential]);
  const endpointCopyOptions = useMemo(
    () =>
      endpoints
        .filter((endpoint) => endpoint.status !== "unavailable")
        .map((endpoint) => {
          const url = resolveAdvertisedEndpointPairingUrl(endpoint, pairingLink.credential);
          return {
            key: endpointDefaultPreferenceKey(endpoint),
            label: endpoint.label,
            url,
            detail: isHostedAppPairingUrl(url)
              ? t("link.hostedAppLink")
              : t("link.backendPairingUrl"),
          };
        }),
    [endpoints, pairingLink.credential, t],
  );
  const shareablePairingUrl =
    endpointPairingUrl ??
    (endpointUrl != null && endpointUrl !== ""
      ? (hostedPairingUrl ?? resolveDesktopPairingUrl(endpointUrl, pairingLink.credential))
      : isPrimaryLoopbackHostname(window.location.hostname)
        ? null
        : currentOriginPairingUrl);
  // A QR code never encodes loopback. A saved loopback default still copies as
  // the row's link, but the code shows the endpoint another device can reach
  // (`selectQrEndpoint`); with no endpoint list, the fallback address must pass
  // the same rule.
  const qrPairingUrl = useMemo(() => {
    const selection = selectQrEndpoint(endpoints, { defaultEndpointKey });
    if (selection !== null) {
      return selection.qrShareable
        ? resolveAdvertisedEndpointPairingUrl(selection.endpoint, pairingLink.credential)
        : null;
    }
    if (endpointPairingUrl !== null || shareablePairingUrl === null) return null;
    const fallbackBaseUrl =
      endpointUrl != null && endpointUrl !== "" ? endpointUrl : window.location.origin;
    return isQrShareableBaseUrl(fallbackBaseUrl) ? shareablePairingUrl : null;
  }, [
    defaultEndpointKey,
    endpointPairingUrl,
    endpointUrl,
    endpoints,
    pairingLink.credential,
    shareablePairingUrl,
  ]);
  const revealValue = shareablePairingUrl ?? pairingLink.credential;
  const isShareableHostedAppPairingUrl =
    shareablePairingUrl !== null && isHostedAppPairingUrl(shareablePairingUrl);
  const canCopyToClipboard =
    typeof window !== "undefined" &&
    window.isSecureContext &&
    navigator.clipboard?.writeText != null;

  const { copyToClipboard } = useCopyToClipboard<"code" | "hosted-link" | "link">({
    onCopy: (kind) => {
      toastManager.add({
        type: "success",
        title: t(`link.copied.${kind}`),
        description: t(`link.copiedDescription.${kind}`),
      });
    },
    onError: (error, kind) => {
      setIsRevealDialogOpen(true);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: canCopyToClipboard ? t(`link.copyFailed.${kind}`) : t("link.clipboardUnavailable"),
          description: canCopyToClipboard ? error.message : t("link.showingFullValue"),
        }),
      );
    },
  });

  const copyPairingValue = useCallback(
    (value: string, kind: "code" | "hosted-link" | "link") => {
      copyToClipboard(value, kind);
    },
    [copyToClipboard],
  );

  const copyKindForUrl = useCallback(
    (url: string): "hosted-link" | "link" => (isHostedAppPairingUrl(url) ? "hosted-link" : "link"),
    [],
  );

  const handleCopyCode = useCallback(() => {
    copyPairingValue(pairingLink.credential, "code");
  }, [copyPairingValue, pairingLink.credential]);

  const handleCopyDefaultLink = useCallback(() => {
    if (!shareablePairingUrl) return;
    copyPairingValue(shareablePairingUrl, copyKindForUrl(shareablePairingUrl));
  }, [copyKindForUrl, copyPairingValue, shareablePairingUrl]);

  const expiresAbsolute = formatAccessTimestamp(pairingLink.expiresAt, formatters);

  const roleLabel = t(`role.${pairingLink.role}`);
  const primaryLabel = pairingLink.label ?? t(`link.roleLink.${pairingLink.role}`);
  const expiresLabel =
    expiresAtMs <= nowMs
      ? t("link.expired")
      : t("link.expires", { time: formatters.relativeTime(pairingLink.expiresAt, nowMs) });
  const canShare = pairingLinkCanShare(pairingLink);
  const defaultEndpointCopyOption =
    endpointCopyOptions.find((option) => option.key === defaultEndpointKey) ??
    endpointCopyOptions[0] ??
    null;
  const defaultEndpointCopyLabel = defaultEndpointCopyOption?.label ?? "URL";
  const backendEndpointCopyOptions = endpointCopyOptions.filter(
    (option) => !isHostedAppPairingUrl(option.url),
  );
  const hostedEndpointCopyOptions = endpointCopyOptions.filter((option) =>
    isHostedAppPairingUrl(option.url),
  );
  const renderEndpointMenuItems = (
    options: typeof endpointCopyOptions = endpointCopyOptions,
    renderDetail = true,
  ) =>
    options.map((option) => (
      <MenuItem
        key={option.key}
        onClick={() => copyPairingValue(option.url, copyKindForUrl(option.url))}
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate">{option.label}</span>
          {renderDetail ? (
            <span className="block truncate text-[11px] text-muted-foreground">
              {option.detail}
            </span>
          ) : null}
        </span>
      </MenuItem>
    ));
  const renderPairingCodeMenuItem = (renderDetail = true) => (
    <MenuItem onClick={handleCopyCode}>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{t("link.copyCode")}</span>
        {renderDetail ? (
          <span className="block truncate text-[11px] text-muted-foreground">
            {t("link.tokenOnly")}
          </span>
        ) : null}
      </span>
    </MenuItem>
  );
  const renderCompactEndpointGroup = (
    label: string,
    options: typeof endpointCopyOptions,
    includeSeparator: boolean,
  ) =>
    options.length > 0 ? (
      <>
        {includeSeparator ? <MenuSeparator /> : null}
        <MenuGroup>
          <MenuGroupLabel>{label}</MenuGroupLabel>
          {renderEndpointMenuItems(options, false)}
        </MenuGroup>
      </>
    ) : null;
  const renderGroupedCopyMenuItems = (options?: { codeFirst?: boolean }) => (
    <>
      {options?.codeFirst ? (
        <>
          <MenuGroup>
            <MenuGroupLabel>{t("link.pairingCode")}</MenuGroupLabel>
            {renderPairingCodeMenuItem(false)}
          </MenuGroup>
          {endpointCopyOptions.length > 0 ? <MenuSeparator /> : null}
        </>
      ) : null}
      {renderCompactEndpointGroup(t("link.pairingUrls"), backendEndpointCopyOptions, false)}
      {renderCompactEndpointGroup(
        t("link.hostedAppLink"),
        hostedEndpointCopyOptions,
        backendEndpointCopyOptions.length > 0,
      )}
      {!options?.codeFirst ? (
        <>
          {endpointCopyOptions.length > 0 ? <MenuSeparator /> : null}
          <MenuGroup>
            <MenuGroupLabel>{t("link.pairingCode")}</MenuGroupLabel>
            {renderPairingCodeMenuItem(false)}
          </MenuGroup>
        </>
      ) : null}
    </>
  );

  if (expiresAtMs <= nowMs) {
    return null;
  }

  return (
    <div className={accessRowClassName(presentation)}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 items-center gap-1.5">
            <ConnectionStatusDot
              tooltipText={t("link.createdAt", {
                time: formatAccessTimestamp(pairingLink.createdAt, formatters),
              })}
              dotClassName="bg-warning"
            />
            <h3 className="min-w-0 truncate text-[13px] font-medium text-foreground">
              {primaryLabel}
            </h3>
            <Popover>
              {canShare && qrPairingUrl ? (
                <>
                  <PopoverTrigger
                    openOnHover
                    delay={250}
                    closeDelay={100}
                    render={
                      <button
                        type="button"
                        className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground/50 outline-none hover:text-foreground"
                        aria-label={t("link.showQr")}
                      />
                    }
                  >
                    <QrCodeIcon aria-hidden className="size-3" />
                  </PopoverTrigger>
                  <PopoverPopup side="top" align="start" tooltipStyle className="w-max">
                    <QRCodeSvg
                      value={qrPairingUrl}
                      size={88}
                      level="M"
                      marginSize={2}
                      title={t("link.qrTitle")}
                    />
                  </PopoverPopup>
                </>
              ) : null}
            </Popover>
          </div>
          <p className="text-xs text-muted-foreground" title={expiresAbsolute}>
            {[roleLabel, expiresLabel].join(" · ")}
          </p>
          {!canShare ? (
            <p className="text-[11px] text-muted-foreground/70">{t("link.ownerNotShown")}</p>
          ) : shareablePairingUrl === null ? (
            <p className="text-[11px] text-muted-foreground/70">{t("link.copyTokenHint")}</p>
          ) : null}
        </div>
        <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
          {canShare ? (
            <Dialog open={isRevealDialogOpen} onOpenChange={setIsRevealDialogOpen}>
              {canCopyToClipboard ? (
                <>
                  {shareablePairingUrl ? (
                    <Group aria-label={t("link.copySelectedEndpoint")}>
                      <Button
                        size="xs"
                        variant="outline"
                        className="max-w-56"
                        title={t("link.copyUrlFor", { endpoint: defaultEndpointCopyLabel })}
                        onClick={handleCopyDefaultLink}
                      >
                        <span className="truncate">
                          {t("link.copyUrlFor", { endpoint: defaultEndpointCopyLabel })}
                        </span>
                      </Button>
                      <GroupSeparator />
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="outline"
                              aria-label={t("link.chooseEndpoint")}
                            />
                          }
                        >
                          <ChevronDownIcon className="size-3.5" />
                        </MenuTrigger>
                        <MenuPopup align="end" className="min-w-60">
                          {renderGroupedCopyMenuItems()}
                        </MenuPopup>
                      </Menu>
                    </Group>
                  ) : (
                    <Button size="xs" variant="outline" onClick={handleCopyCode}>
                      {t("link.copyCode")}
                    </Button>
                  )}
                </>
              ) : (
                <DialogTrigger render={<Button size="xs" variant="outline" />}>
                  {shareablePairingUrl ? t("link.showLink") : t("link.showCode")}
                </DialogTrigger>
              )}
              <DialogPopup className="max-w-md">
                <DialogHeader>
                  <DialogTitle>
                    {shareablePairingUrl
                      ? isShareableHostedAppPairingUrl
                        ? t("link.hostedDialogTitle")
                        : t("link.linkDialogTitle")
                      : t("link.pairingCode")}
                  </DialogTitle>
                  <DialogDescription>
                    {shareablePairingUrl
                      ? isShareableHostedAppPairingUrl
                        ? t("link.hostedDialogDescription")
                        : t("link.linkDialogDescription")
                      : t("link.codeDialogDescription")}
                  </DialogDescription>
                </DialogHeader>
                <DialogPanel className="space-y-4">
                  <Textarea
                    readOnly
                    value={revealValue}
                    rows={shareablePairingUrl ? 4 : 3}
                    className="text-xs leading-relaxed"
                    onFocus={(event) => event.currentTarget.select()}
                    onClick={(event) => event.currentTarget.select()}
                  />
                  {qrPairingUrl ? (
                    <div className="flex justify-center rounded-xl border border-border/60 bg-muted/30 p-4">
                      <QRCodeSvg
                        value={qrPairingUrl}
                        size={132}
                        level="M"
                        marginSize={2}
                        title={t("link.qrTitle")}
                      />
                    </div>
                  ) : shareablePairingUrl ? (
                    <p className="text-center text-[11px] text-muted-foreground/70">
                      {t("link.noQr")}
                    </p>
                  ) : null}
                </DialogPanel>
                <DialogFooter variant="bare">
                  <Button variant="outline" onClick={() => setIsRevealDialogOpen(false)}>
                    {t("common.done")}
                  </Button>
                  {canCopyToClipboard ? (
                    <Button variant="outline" size="xs" onClick={handleCopyCode}>
                      {t("link.copyCode")}
                    </Button>
                  ) : null}
                </DialogFooter>
              </DialogPopup>
            </Dialog>
          ) : null}
          <Button
            size="xs"
            variant="destructive-outline"
            disabled={revokingPairingLinkId === pairingLink.id}
            onClick={() => void onRevoke(pairingLink.id)}
          >
            {revokingPairingLinkId === pairingLink.id ? t("common.revoking") : t("common.revoke")}
          </Button>
        </div>
      </div>
    </div>
  );
});

type ConnectedClientListRowProps = {
  clientSession: ServerClientSessionRecord;
  presentation?: AccessSectionPresentation;
  revokingClientSessionId: string | null;
  onRevokeSession: (sessionId: ServerClientSessionRecord["sessionId"]) => void;
};

const ConnectedClientListRow = memo(function ConnectedClientListRow({
  clientSession,
  presentation = "current",
  revokingClientSessionId,
  onRevokeSession,
}: ConnectedClientListRowProps) {
  const t = useTranslation(settingsDevicesMessages);
  const formatters = useLocaleFormatters();
  const nowMs = useRelativeTimeTick(1_000);
  const isLive = clientSessionIsLive(clientSession);
  const lastConnectedAt = clientSession.lastConnectedAt;
  const statusTooltip = isLive
    ? lastConnectedAt
      ? t("status.connectedSince", { time: formatters.relativeTime(lastConnectedAt, nowMs) })
      : t("status.connected")
    : lastConnectedAt
      ? t("status.lastConnectedAt", { time: formatAccessTimestamp(lastConnectedAt, formatters) })
      : t("status.notConnectedYet");
  const primaryLabel = clientSessionPrimaryLabel(clientSession);

  return (
    <div className={accessRowClassName(presentation)}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 items-center gap-1.5">
            <ConnectionStatusDot
              tooltipText={statusTooltip}
              dotClassName={isLive ? "bg-success" : "bg-muted-foreground/30"}
              pingClassName={null}
            />
            <h3 className="min-w-0 truncate text-[13px] font-medium text-foreground">
              {primaryLabel}
            </h3>
            {clientSession.current ? (
              <Badge size="sm" variant="outline" className="shrink-0">
                {t("client.currentSession")}
              </Badge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">{clientSessionDetail(t, clientSession)}</p>
        </div>
        <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
          {!clientSession.current ? (
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={revokingClientSessionId === clientSession.sessionId}
              onClick={() => void onRevokeSession(clientSession.sessionId)}
            >
              {revokingClientSessionId === clientSession.sessionId
                ? t("common.revoking")
                : t("common.revoke")}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
});

type AuthorizedClientsHeaderActionProps = {
  clientSessions: ReadonlyArray<ServerClientSessionRecord>;
  isRevokingOtherClients: boolean;
  onRevokeOtherClients: () => void;
  onAddDevice: () => void;
};

const AuthorizedClientsHeaderAction = memo(function AuthorizedClientsHeaderAction({
  clientSessions,
  isRevokingOtherClients,
  onRevokeOtherClients,
  onAddDevice,
}: AuthorizedClientsHeaderActionProps) {
  const t = useTranslation(settingsDevicesMessages);
  return (
    <div className="flex items-center gap-2">
      <Button
        size="xs"
        variant="destructive-outline"
        disabled={
          isRevokingOtherClients || clientSessions.every((clientSession) => clientSession.current)
        }
        onClick={() => void onRevokeOtherClients()}
      >
        {isRevokingOtherClients ? t("common.revoking") : t("client.revokeOthers")}
      </Button>
      {/* The frozen phone tier keeps the link it had (AGENTS.md); others get the dialog. */}
      <PhonePairingLinkAction />
      <AddDeviceButton onClick={onAddDevice} />
    </div>
  );
});

/**
 * The phone tier's one-time pairing link, as it was before the "Add a device" dialog. The web
 * phone tier is frozen: it keeps this and gets nothing new.
 */
function PhonePairingLinkAction() {
  const t = useTranslation(settingsDevicesMessages);
  const isPhoneTier = usePresentationTier() === "phone";
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pairingLabel, setPairingLabel] = useState("");
  const [isCreatingPairingLink, setIsCreatingPairingLink] = useState(false);

  const handleCreatePairingLink = useCallback(() => {
    setIsCreatingPairingLink(true);
    void createServerPairingCredential(pairingLabel)
      .then(() => {
        setPairingLabel("");
        setDialogOpen(false);
      })
      .catch((error: unknown) => {
        const message = errorMessage(error, t("phoneLink.createFailed"));
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("phoneLink.createFailedTitle"),
            description: message,
          }),
        );
      })
      .finally(() => setIsCreatingPairingLink(false));
  }, [pairingLabel, t]);

  if (!isPhoneTier) return null;
  return (
    <Dialog
      open={dialogOpen}
      onOpenChange={(open) => {
        setDialogOpen(open);
        if (!open) {
          setPairingLabel("");
        }
      }}
    >
      <DialogTrigger
        render={
          <Button size="xs" variant="default">
            <PlusIcon className="size-3" />
            {t("phoneLink.create")}
          </Button>
        }
      />
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("phoneLink.title")}</DialogTitle>
          <DialogDescription>{t("phoneLink.description")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-foreground">
              {t("phoneLink.label")}
            </span>
            <Input
              value={pairingLabel}
              onChange={(event) => setPairingLabel(event.target.value)}
              placeholder={t("phoneLink.placeholder")}
              disabled={isCreatingPairingLink}
              autoFocus
            />
          </label>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            variant="outline"
            disabled={isCreatingPairingLink}
            onClick={() => setDialogOpen(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button disabled={isCreatingPairingLink} onClick={handleCreatePairingLink}>
            {isCreatingPairingLink ? t("phoneLink.creating") : t("phoneLink.create")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

type PairingClientsListProps = {
  endpointUrl: string | null | undefined;
  endpoints: ReadonlyArray<AdvertisedEndpoint>;
  defaultEndpointKey: string | null;
  presentation?: AccessSectionPresentation;
  isLoading: boolean;
  pairingLinks: ReadonlyArray<ServerPairingLinkRecord>;
  clientSessions: ReadonlyArray<ServerClientSessionRecord>;
  revokingPairingLinkId: string | null;
  revokingClientSessionId: string | null;
  onRevokePairingLink: (id: string) => void;
  onRevokeClientSession: (sessionId: ServerClientSessionRecord["sessionId"]) => void;
};

const PairingClientsList = memo(function PairingClientsList({
  endpointUrl,
  endpoints,
  defaultEndpointKey,
  presentation = "current",
  isLoading,
  pairingLinks,
  clientSessions,
  revokingPairingLinkId,
  revokingClientSessionId,
  onRevokePairingLink,
  onRevokeClientSession,
}: PairingClientsListProps) {
  const t = useTranslation(settingsDevicesMessages);
  return (
    <>
      {pairingLinks.map((pairingLink) => (
        <PairingLinkListRow
          key={pairingLink.id}
          pairingLink={pairingLink}
          endpointUrl={endpointUrl}
          endpoints={endpoints}
          defaultEndpointKey={defaultEndpointKey}
          presentation={presentation}
          revokingPairingLinkId={revokingPairingLinkId}
          onRevoke={onRevokePairingLink}
        />
      ))}

      {clientSessions.map((clientSession) => (
        <ConnectedClientListRow
          key={clientSession.sessionId}
          clientSession={clientSession}
          presentation={presentation}
          revokingClientSessionId={revokingClientSessionId}
          onRevokeSession={onRevokeClientSession}
        />
      ))}

      {pairingLinks.length === 0 && clientSessions.length === 0 && !isLoading ? (
        <div className={accessRowClassName(presentation)}>
          <p className="text-xs text-muted-foreground/60">{t("access.empty")}</p>
        </div>
      ) : null}
    </>
  );
});

type AdvertisedEndpointListRowProps = {
  endpoint: AdvertisedEndpoint;
  isDefault: boolean;
  presentation?: AccessSectionPresentation;
  onSetDefault: (endpoint: AdvertisedEndpoint) => void;
  onSetupTailscaleServe: (endpoint: AdvertisedEndpoint) => void;
  onDisableTailscaleServe: (endpoint: AdvertisedEndpoint) => void;
  isUpdatingTailscaleServe: boolean;
};

const AdvertisedEndpointListRow = memo(function AdvertisedEndpointListRow({
  endpoint,
  isDefault,
  presentation = "current",
  onSetDefault,
  onSetupTailscaleServe,
  onDisableTailscaleServe,
  isUpdatingTailscaleServe,
}: AdvertisedEndpointListRowProps) {
  const t = useTranslation(settingsDevicesMessages);
  const isAvailable = endpoint.status === "available";
  const needsTailscaleSetup = isTailscaleHttpsEndpoint(endpoint) && endpoint.status !== "available";
  const hostedCompatibilityLabel = hostedHttpsCompatibilityLabel(
    endpoint.compatibility.hostedHttpsApp,
    t,
  );
  const hostedCompatibilityDescription = hostedHttpsCompatibilityDescription(
    endpoint.compatibility.hostedHttpsApp,
    t,
  );
  const canDisableTailscaleServe =
    isTailscaleHttpsEndpoint(endpoint) && endpoint.status === "available";
  const shouldShowEndpointUrl = !needsTailscaleSetup;
  const isEndpointRail = presentation === "endpoint-rail";
  return (
    <div className={endpointRowClassName(presentation, isAvailable)}>
      {isEndpointRail && isDefault ? (
        <span className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-primary" aria-hidden />
      ) : null}
      <div className="flex min-h-6 min-w-0 flex-col gap-2 sm:-my-0.5 sm:flex-row sm:items-center">
        <div className="flex min-w-0 items-baseline gap-3">
          <h3 className="shrink-0 text-[13px] leading-5 font-medium text-foreground">
            {endpoint.label}
          </h3>
          {shouldShowEndpointUrl ? (
            <p
              className="min-w-0 truncate text-xs leading-5 text-muted-foreground"
              title={endpoint.httpBaseUrl}
            >
              {endpoint.httpBaseUrl}
            </p>
          ) : null}
          {!isAvailable ? (
            <Badge size="sm" variant="outline" className="shrink-0">
              {t("endpoint.setupRequired")}
            </Badge>
          ) : null}
          {hostedCompatibilityLabel ? (
            <span
              className="inline-flex shrink-0"
              title={hostedCompatibilityDescription ?? undefined}
            >
              <Badge size="sm" variant="warning">
                <TriangleAlertIcon aria-hidden />
                {hostedCompatibilityLabel}
              </Badge>
            </span>
          ) : null}
        </div>
        <div className="ml-auto flex min-h-6 shrink-0 items-center justify-end gap-2">
          {isDefault ? (
            <Badge size="sm" variant="info">
              {t("common.default")}
            </Badge>
          ) : null}
          {needsTailscaleSetup ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => onSetupTailscaleServe(endpoint)}
              disabled={isUpdatingTailscaleServe}
            >
              {isUpdatingTailscaleServe ? t("common.restarting") : t("common.setup")}
            </Button>
          ) : null}
          {canDisableTailscaleServe ? (
            <Button
              size="xs"
              variant="destructive-outline"
              onClick={() => onDisableTailscaleServe(endpoint)}
              disabled={isUpdatingTailscaleServe}
            >
              {isUpdatingTailscaleServe ? t("common.restarting") : t("common.disable")}
            </Button>
          ) : null}
          {!needsTailscaleSetup && !isDefault ? (
            <Button size="xs" variant="outline" onClick={() => onSetDefault(endpoint)}>
              {t("endpoint.setDefault")}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
});

/**
 * A network or Tailscale change saved for the next launch.
 *
 * The row's switch shows what the running backend serves, so without this a
 * deferred change would be invisible once its waiting notice was dismissed,
 * and could not be withdrawn before some later restart applied it.
 */
function SavedForRelaunchNotice({
  message,
  busy,
  onRestart,
  onUndo,
}: {
  message: string;
  busy: boolean;
  onRestart: (() => void) | null;
  onUndo: () => void;
}) {
  const t = useTranslation(settingsDevicesMessages);
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-warning">{message}</span>
      {onRestart ? (
        <Button size="xs" variant="outline" disabled={busy} onClick={onRestart}>
          {t("common.restart")}
        </Button>
      ) : null}
      <Button size="xs" variant="ghost" disabled={busy} onClick={onUndo}>
        {t("common.undo")}
      </Button>
    </span>
  );
}

function NetworkAccessDescription({
  endpoint,
  hiddenEndpointCount,
  expanded,
  onToggleExpanded,
  fallback,
}: {
  endpoint: AdvertisedEndpoint | null;
  hiddenEndpointCount: number;
  expanded: boolean;
  onToggleExpanded: () => void;
  fallback: ReactNode;
}) {
  const t = useTranslation(settingsDevicesMessages);
  if (!endpoint) {
    return fallback;
  }

  const compatibilityLabel = hostedHttpsCompatibilityLabel(
    endpoint.compatibility.hostedHttpsApp,
    t,
  );
  const summary = (
    <>
      <span className="min-w-0 truncate">{endpoint.httpBaseUrl}</span>
      {compatibilityLabel ? (
        <span
          className="inline-flex shrink-0 items-center gap-1 text-[11px] text-warning-foreground"
          title={
            hostedHttpsCompatibilityDescription(endpoint.compatibility.hostedHttpsApp, t) ??
            undefined
          }
        >
          <TriangleAlertIcon aria-hidden className="size-3" />
          {compatibilityLabel}
        </span>
      ) : null}
      {hiddenEndpointCount > 0 ? (
        <span className="shrink-0 text-xs font-medium">
          {expanded ? t("common.hide") : `+${hiddenEndpointCount}`}
        </span>
      ) : null}
    </>
  );

  return (
    <span className="inline-flex min-w-0 max-w-full items-baseline gap-1">
      <span className="shrink-0">{t("endpoint.reachableAt")}</span>
      {hiddenEndpointCount > 0 ? (
        <button
          type="button"
          className="inline-flex min-w-0 max-w-full items-baseline gap-2 border-b border-dotted border-muted-foreground/60 text-left text-muted-foreground underline-offset-4 hover:border-foreground hover:text-foreground"
          onClick={onToggleExpanded}
          aria-expanded={expanded}
        >
          {summary}
        </button>
      ) : (
        <span className="inline-flex min-w-0 max-w-full items-baseline gap-2">{summary}</span>
      )}
    </span>
  );
}

type SavedBackendListRowProps = {
  environmentId: EnvironmentId;
  reconnectingEnvironmentId: EnvironmentId | null;
  disconnectingEnvironmentId: EnvironmentId | null;
  removingEnvironmentId: EnvironmentId | null;
  switchingEnvironmentId: EnvironmentId | null;
  onConnect: (environmentId: EnvironmentId) => void;
  onDisconnect: (environmentId: EnvironmentId) => void;
  onRepair: (environmentId: EnvironmentId) => void;
  onRemove: (environmentId: EnvironmentId) => void;
  onSetEnabled: (environmentId: EnvironmentId, enabled: boolean) => void;
};

function SavedBackendListRow({
  environmentId,
  reconnectingEnvironmentId,
  disconnectingEnvironmentId,
  removingEnvironmentId,
  switchingEnvironmentId,
  onConnect,
  onDisconnect,
  onRepair,
  onRemove,
  onSetEnabled,
}: SavedBackendListRowProps) {
  const t = useTranslation(settingsDevicesMessages);
  const formatters = useLocaleFormatters();
  const nowMs = useRelativeTimeTick(1_000);
  const record = useSavedEnvironmentRegistryStore((state) => state.byId[environmentId] ?? null);
  const runtime = useSavedEnvironmentRuntimeStore((state) => state.byId[environmentId] ?? null);

  if (!record) {
    return null;
  }

  // Switched off: listed, dimmed, and never connected until switched on.
  const switchedOff = isSavedEnvironmentSwitchedOff(record);
  const connectionState = switchedOff
    ? "disconnected"
    : (runtime?.connectionState ?? "disconnected");
  const isConnected = connectionState === "connected";
  const isConnecting =
    connectionState === "connecting" || reconnectingEnvironmentId === environmentId;
  const isDisconnecting = disconnectingEnvironmentId === environmentId;
  const needsRepair = !switchedOff && !isConnecting && savedBackendNeedsRepair(runtime, record);
  const stateDotClassName =
    connectionState === "connected"
      ? "bg-success"
      : connectionState === "connecting"
        ? "bg-warning"
        : connectionState === "error" || needsRepair
          ? "bg-destructive"
          : "bg-muted-foreground/40";
  const roleLabel = runtime?.role ? t(`role.${runtime.role}`) : null;
  const descriptorLabel = runtime?.descriptor?.label ?? null;
  const displayLabel = descriptorLabel ?? record.label;
  const statusTooltip = getSavedBackendStatusTooltip(runtime, record, nowMs, t, formatters);
  const versionMismatch = switchedOff
    ? null
    : resolveServerConfigVersionMismatch(runtime?.serverConfig);
  // Why it just dropped, when it froze: shown for five minutes after the stall.
  const freezeNotice = switchedOff
    ? null
    : describeHostFreeze(runtime?.serverConfig?.lastEventLoopStall, { nowMs });
  const metadataBits = [
    switchedOff ? t("status.switchedOff") : null,
    record.desktopSsh
      ? t("status.ssh", { target: formatDesktopSshTarget(record.desktopSsh) })
      : null,
    roleLabel,
    record.lastConnectedAt
      ? t("status.lastConnected", {
          time: formatAccessTimestamp(record.lastConnectedAt, formatters),
        })
      : null,
  ].filter((value): value is string => value !== null);

  return (
    <div className={ITEM_ROW_CLASSNAME} data-switched-off={switchedOff ? "" : undefined}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className={cn("min-w-0 flex-1 space-y-1", switchedOff && "opacity-60")}>
          <div className="flex min-h-5 items-center gap-1.5">
            <ConnectionStatusDot
              tooltipText={statusTooltip}
              dotClassName={stateDotClassName}
              pingClassName={
                connectionState === "connecting" ? "bg-warning/60 duration-2000" : null
              }
            />
            <h3 className="min-w-0 truncate text-[13px] font-medium text-foreground">
              {displayLabel}
            </h3>
          </div>
          {metadataBits.length > 0 ? (
            <p className="text-xs text-muted-foreground">{metadataBits.join(" · ")}</p>
          ) : null}
          {versionMismatch ? (
            <p className="flex items-center gap-1 text-warning text-xs">
              <TriangleAlertIcon className="size-3.5 shrink-0" />
              {t("status.versionDrift", {
                client: versionMismatch.clientVersion,
                server: versionMismatch.serverVersion,
              })}
            </p>
          ) : null}
          {freezeNotice ? (
            <p className="flex items-center gap-1 text-warning text-xs">
              <TriangleAlertIcon className="size-3.5 shrink-0" />
              {freezeNotice}.
            </p>
          ) : null}
        </div>
        <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
          <Switch
            checked={!switchedOff}
            disabled={switchingEnvironmentId === environmentId}
            onCheckedChange={(checked) => onSetEnabled(environmentId, checked)}
            aria-label={t("saved.useLabel", { name: displayLabel })}
          />
          {needsRepair ? (
            <Button size="xs" variant="outline" onClick={() => onRepair(environmentId)}>
              {t("saved.repair")}
            </Button>
          ) : null}
          {switchedOff ? null : (
            <Button
              size="xs"
              variant="outline"
              disabled={isConnected ? isDisconnecting : isConnecting}
              onClick={() =>
                void (isConnected ? onDisconnect(environmentId) : onConnect(environmentId))
              }
            >
              {t(
                `saved.action.${savedBackendConnectionAction({
                  isConnected,
                  isConnecting,
                  isDisconnecting,
                  needsRepair,
                })}`,
              )}
            </Button>
          )}
          <Button
            size="xs"
            variant="destructive-outline"
            disabled={removingEnvironmentId === environmentId}
            onClick={() => void onRemove(environmentId)}
          >
            {removingEnvironmentId === environmentId ? t("common.removing") : t("common.remove")}
          </Button>
        </div>
      </div>
    </div>
  );
}

interface DesktopSshHostRowProps {
  target: DesktopDiscoveredSshHost;
  connectingHostAlias: string | null;
  onConnect: (target: DesktopDiscoveredSshHost) => void;
}

const DesktopSshHostRow = memo(function DesktopSshHostRow({
  target,
  connectingHostAlias,
  onConnect,
}: DesktopSshHostRowProps) {
  const t = useTranslation(settingsDevicesMessages);
  const address = formatDesktopSshTarget(target);
  const showAddress = address !== target.alias;
  const buttonLabel =
    connectingHostAlias === target.alias ? t("common.adding") : t("common.addEnvironment");

  return (
    <div className="border-t border-border/60 px-4 py-3.5 first:border-t-0 sm:px-5">
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[13px] font-medium text-foreground">{target.alias}</h3>
          {showAddress ? <p className="truncate text-xs text-muted-foreground">{address}</p> : null}
        </div>
        <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
          <Button
            size="xs"
            variant="outline"
            disabled={connectingHostAlias === target.alias}
            onClick={() => onConnect(target)}
          >
            {connectingHostAlias === target.alias ? (
              <RefreshCwIcon className="size-3 animate-spin" />
            ) : null}
            {buttonLabel}
          </Button>
        </div>
      </div>
    </div>
  );
});

/**
 * This computer's own reach: who may manage it, whether the network can reach it,
 * its pairing links and client sessions (one access subscription while mounted),
 * and the network-access and Tailscale changes. Access and the "Add a device"
 * flow on Add a device each mount it only while they show.
 */
function useLocalBackendAccess() {
  const t = useTranslation(settingsDevicesMessages);
  const desktopBridge = window.desktopBridge;
  const { role: currentSessionRole, authPolicy: currentAuthPolicy } = useLocalSessionAccess();
  const [desktopServerExposureState, setDesktopServerExposureState] =
    useState<DesktopServerExposureState | null>(null);
  const [desktopAdvertisedEndpoints, setDesktopAdvertisedEndpoints] = useState<
    ReadonlyArray<AdvertisedEndpoint>
  >([]);
  const [desktopServerExposureError, setDesktopServerExposureError] = useState<string | null>(null);
  const [desktopPairingLinks, setDesktopPairingLinks] = useState<
    ReadonlyArray<ServerPairingLinkRecord>
  >([]);
  const [desktopClientSessions, setDesktopClientSessions] = useState<
    ReadonlyArray<ServerClientSessionRecord>
  >([]);
  const [desktopAccessManagementError, setDesktopAccessManagementError] = useState<string | null>(
    null,
  );
  const [isLoadingDesktopAccessManagement, setIsLoadingDesktopAccessManagement] = useState(false);
  const [revokingDesktopPairingLinkId, setRevokingDesktopPairingLinkId] = useState<string | null>(
    null,
  );
  const [revokingDesktopClientSessionId, setRevokingDesktopClientSessionId] = useState<
    string | null
  >(null);
  const [isRevokingOtherDesktopClients, setIsRevokingOtherDesktopClients] = useState(false);
  const [addDeviceOpening, setAddDeviceOpening] = useState(0);
  const [isAddDeviceOpen, setIsAddDeviceOpen] = useState(false);
  const [isUpdatingDesktopServerExposure, setIsUpdatingDesktopServerExposure] = useState(false);
  const [isDesktopServerExposureDialogOpen, setIsDesktopServerExposureDialogOpen] = useState(false);
  const [isUpdatingTailscaleServe, setIsUpdatingTailscaleServe] = useState(false);
  const [pendingTailscaleServeEndpoint, setPendingTailscaleServeEndpoint] =
    useState<AdvertisedEndpoint | null>(null);
  const [disableTailscaleServeDialogOpen, setDisableTailscaleServeDialogOpen] = useState(false);
  const [tailscaleServePortInput, setTailscaleServePortInput] = useState(
    String(DEFAULT_TAILSCALE_SERVE_PORT),
  );
  const [pendingDesktopServerExposureMode, setPendingDesktopServerExposureMode] = useState<
    DesktopServerExposureState["mode"] | null
  >(null);
  const primaryServerConfig = useServerConfig();
  const primaryVersionMismatch = resolveServerConfigVersionMismatch(primaryServerConfig);
  const { guardRelaunch, dialog: relaunchGuardDialog } = useDesktopRelaunchGuard();
  const [isAdvertisedEndpointListExpanded, setIsAdvertisedEndpointListExpanded] = useState(false);
  const defaultAdvertisedEndpointKey = useUiStateStore(
    (state) => state.defaultAdvertisedEndpointKey,
  );
  const setDefaultAdvertisedEndpointKey = useUiStateStore(
    (state) => state.setDefaultAdvertisedEndpointKey,
  );
  const canManageLocalBackend = currentSessionRole === "owner";
  const isLocalBackendNetworkAccessible = desktopBridge
    ? desktopServerExposureState?.mode === "network-accessible"
    : currentAuthPolicy === "remote-reachable";
  const trimmedTailscaleServePortInput = tailscaleServePortInput.trim();
  const parsedTailscaleServePort = Number(trimmedTailscaleServePortInput);
  const isTailscaleServePortValid =
    /^\d+$/u.test(trimmedTailscaleServePortInput) &&
    Number.isInteger(parsedTailscaleServePort) &&
    parsedTailscaleServePort >= 1 &&
    parsedTailscaleServePort <= 65_535;

  const pendingTailscaleServeBaseUrl = useMemo(() => {
    if (!pendingTailscaleServeEndpoint) return null;
    if (!isTailscaleServePortValid) return pendingTailscaleServeEndpoint.httpBaseUrl;
    if (parsedTailscaleServePort === DEFAULT_TAILSCALE_SERVE_PORT) {
      return pendingTailscaleServeEndpoint.httpBaseUrl;
    }
    try {
      const url = new URL(pendingTailscaleServeEndpoint.httpBaseUrl);
      url.port = String(parsedTailscaleServePort);
      return url.toString().replace(/\/$/u, "");
    } catch {
      return pendingTailscaleServeEndpoint.httpBaseUrl;
    }
  }, [isTailscaleServePortValid, parsedTailscaleServePort, pendingTailscaleServeEndpoint]);

  const handleDesktopServerExposureChange = useCallback(
    async (checked: boolean) => {
      if (!desktopBridge) return;
      setIsUpdatingDesktopServerExposure(true);
      setDesktopServerExposureError(null);
      try {
        const mode = checked ? "network-accessible" : "local-only";
        await guardRelaunch(
          async (timing) => {
            const nextState = await (timing === "deferred"
              ? desktopBridge.setServerExposureMode(mode, { deferRelaunch: true })
              : desktopBridge.setServerExposureMode(mode));
            setDesktopServerExposureState(nextState);
          },
          { beforePrompt: () => setIsDesktopServerExposureDialogOpen(false) },
        );
        setIsDesktopServerExposureDialogOpen(false);
        setIsUpdatingDesktopServerExposure(false);
      } catch (error) {
        const message = errorMessage(error, t("network.updateFailed"));
        setIsDesktopServerExposureDialogOpen(false);
        setDesktopServerExposureError(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("network.updateFailedTitle"),
            description: message,
          }),
        );
        setIsUpdatingDesktopServerExposure(false);
      }
    },
    [desktopBridge, guardRelaunch, t],
  );

  const handleConfirmDesktopServerExposureChange = useCallback(() => {
    if (pendingDesktopServerExposureMode === null) return;
    const checked = pendingDesktopServerExposureMode === "network-accessible";
    void handleDesktopServerExposureChange(checked);
  }, [handleDesktopServerExposureChange, pendingDesktopServerExposureMode]);

  const handleConfirmTailscaleServeSetup = useCallback(async () => {
    if (!desktopBridge) return;
    if (!isTailscaleServePortValid) return;
    setIsUpdatingTailscaleServe(true);
    setDesktopServerExposureError(null);
    try {
      await guardRelaunch(
        async (timing) => {
          const nextState = await desktopBridge.setTailscaleServeEnabled({
            enabled: true,
            port: parsedTailscaleServePort,
            ...(timing === "deferred" ? { deferRelaunch: true } : {}),
          });
          setDesktopServerExposureState(nextState);
        },
        { beforePrompt: () => setPendingTailscaleServeEndpoint(null) },
      );
      setPendingTailscaleServeEndpoint(null);
    } catch (error) {
      const message = errorMessage(error, t("tailscale.setupFailed"));
      setDesktopServerExposureError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("tailscale.setupFailedTitle"),
          description: message,
        }),
      );
    } finally {
      setIsUpdatingTailscaleServe(false);
    }
  }, [desktopBridge, guardRelaunch, isTailscaleServePortValid, parsedTailscaleServePort, t]);

  const handleStartTailscaleServeSetup = useCallback(
    (endpoint: AdvertisedEndpoint) => {
      setTailscaleServePortInput(
        String(desktopServerExposureState?.tailscaleServePort ?? DEFAULT_TAILSCALE_SERVE_PORT),
      );
      setPendingTailscaleServeEndpoint(endpoint);
    },
    [desktopServerExposureState?.tailscaleServePort],
  );

  const handleConfirmTailscaleServeDisable = useCallback(async () => {
    if (!desktopBridge) return;
    setIsUpdatingTailscaleServe(true);
    setDesktopServerExposureError(null);
    try {
      await guardRelaunch(
        async (timing) => {
          const nextState = await desktopBridge.setTailscaleServeEnabled({
            enabled: false,
            port: desktopServerExposureState?.tailscaleServePort ?? DEFAULT_TAILSCALE_SERVE_PORT,
            ...(timing === "deferred" ? { deferRelaunch: true } : {}),
          });
          setDesktopServerExposureState(nextState);
        },
        { beforePrompt: () => setDisableTailscaleServeDialogOpen(false) },
      );
      setDisableTailscaleServeDialogOpen(false);
    } catch (error) {
      const message = errorMessage(error, t("tailscale.disableFailed"));
      setDesktopServerExposureError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("tailscale.disableFailedTitle"),
          description: message,
        }),
      );
    } finally {
      setIsUpdatingTailscaleServe(false);
    }
  }, [desktopBridge, desktopServerExposureState?.tailscaleServePort, guardRelaunch, t]);

  const handleStartTailscaleServeDisable = useCallback((_endpoint: AdvertisedEndpoint) => {
    setDisableTailscaleServeDialogOpen(true);
  }, []);

  // Applies every change saved for the next launch, Hub settings included.
  const restartForSavedChanges = useMemo(() => {
    const restartApp = desktopBridge?.restartApp;
    if (!restartApp) return null;
    return () => {
      void guardRelaunch(savedChangeRelaunch(restartApp)).catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("restart.failedTitle"),
            description: errorMessage(error, t("restart.failedDescription")),
          }),
        );
      });
    };
  }, [desktopBridge, guardRelaunch, t]);

  // Asking for what the backend already serves withdraws the saved change;
  // Desktop never relaunches for it.
  const handleWithdrawSavedNetworkAccess = useCallback(async () => {
    if (!desktopBridge || !desktopServerExposureState) return;
    setIsUpdatingDesktopServerExposure(true);
    setDesktopServerExposureError(null);
    try {
      setDesktopServerExposureState(
        await desktopBridge.setServerExposureMode(desktopServerExposureState.mode),
      );
    } catch (error) {
      setDesktopServerExposureError(errorMessage(error, t("network.updateFailed")));
    } finally {
      setIsUpdatingDesktopServerExposure(false);
    }
  }, [desktopBridge, desktopServerExposureState, t]);

  const handleWithdrawSavedTailscaleServe = useCallback(async () => {
    if (!desktopBridge || !desktopServerExposureState) return;
    setIsUpdatingTailscaleServe(true);
    setDesktopServerExposureError(null);
    try {
      setDesktopServerExposureState(
        await desktopBridge.setTailscaleServeEnabled({
          enabled: desktopServerExposureState.tailscaleServeEnabled,
          port: desktopServerExposureState.tailscaleServePort,
        }),
      );
    } catch (error) {
      setDesktopServerExposureError(errorMessage(error, t("tailscale.updateFailed")));
    } finally {
      setIsUpdatingTailscaleServe(false);
    }
  }, [desktopBridge, desktopServerExposureState, t]);

  const handleOpenAddDevice = useCallback(() => {
    setAddDeviceOpening((opening) => opening + 1);
    setIsAddDeviceOpen(true);
  }, []);

  // The dialog's "Turn on network access" opens the same confirmation as the
  // switch; it never changes exposure by itself.
  const canTurnOnNetworkAccess =
    desktopBridge !== undefined &&
    desktopServerExposureState !== null &&
    desktopServerExposureState.mode !== "network-accessible" &&
    !isUpdatingDesktopServerExposure;
  const handleTurnOnNetworkAccess = useMemo(
    () =>
      canTurnOnNetworkAccess
        ? () => {
            setPendingDesktopServerExposureMode("network-accessible");
            setIsDesktopServerExposureDialogOpen(true);
          }
        : null,
    [canTurnOnNetworkAccess],
  );

  const handleRevokeDesktopPairingLink = useCallback(
    async (id: string) => {
      setRevokingDesktopPairingLinkId(id);
      setDesktopAccessManagementError(null);
      try {
        await revokeServerPairingLink(id);
      } catch (error) {
        const message = errorMessage(error, t("access.revokeLinkFailed"));
        setDesktopAccessManagementError(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("access.revokeLinkFailedTitle"),
            description: message,
          }),
        );
      } finally {
        setRevokingDesktopPairingLinkId(null);
      }
    },
    [t],
  );

  const handleRevokeDesktopClientSession = useCallback(
    async (sessionId: ServerClientSessionRecord["sessionId"]) => {
      setRevokingDesktopClientSessionId(sessionId);
      setDesktopAccessManagementError(null);
      try {
        await revokeServerClientSession(sessionId);
      } catch (error) {
        const message = errorMessage(error, t("access.revokeClientFailed"));
        setDesktopAccessManagementError(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("access.revokeClientFailedTitle"),
            description: message,
          }),
        );
      } finally {
        setRevokingDesktopClientSessionId(null);
      }
    },
    [t],
  );

  const handleRevokeOtherDesktopClients = useCallback(async () => {
    setIsRevokingOtherDesktopClients(true);
    setDesktopAccessManagementError(null);
    try {
      const revokedCount = await revokeOtherServerClientSessions();
      toastManager.add({
        type: "success",
        title: t("access.revokedOthers", { count: revokedCount }),
        description: t("access.revokedOthersDescription"),
      });
    } catch (error) {
      const message = errorMessage(error, t("access.revokeOthersFailed"));
      setDesktopAccessManagementError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("access.revokeOthersFailedTitle"),
          description: message,
        }),
      );
    } finally {
      setIsRevokingOtherDesktopClients(false);
    }
  }, [t]);
  useEffect(() => {
    if (!canManageLocalBackend) return;

    let cancelled = false;
    setIsLoadingDesktopAccessManagement(true);
    type AuthAccessEvent = Parameters<
      Parameters<WsRpcClient["server"]["subscribeAuthAccess"]>[0]
    >[0];
    const unsubscribeAuthAccess =
      getPrimaryEnvironmentConnection().client.server.subscribeAuthAccess(
        (event: AuthAccessEvent) => {
          if (cancelled) {
            return;
          }

          switch (event.type) {
            case "snapshot":
              setDesktopPairingLinks(
                sortPairingLinks(event.payload.pairingLinks.map(toServerPairingLinkRecord)),
              );
              setDesktopClientSessions(
                sortClientSessions(event.payload.clientSessions.map(toServerClientSessionRecord)),
              );
              break;
            case "pairingLinkUpserted":
              setDesktopPairingLinks((current) =>
                upsertPairingLink(current, toServerPairingLinkRecord(event.payload)),
              );
              break;
            case "pairingLinkRemoved":
              setDesktopPairingLinks((current) => removePairingLink(current, event.payload.id));
              break;
            case "clientUpserted":
              setDesktopClientSessions((current) =>
                upsertClientSession(current, toServerClientSessionRecord(event.payload)),
              );
              break;
            case "clientRemoved":
              setDesktopClientSessions((current) =>
                removeClientSession(current, event.payload.sessionId),
              );
              break;
          }

          setDesktopAccessManagementError(null);
          setIsLoadingDesktopAccessManagement(false);
        },
        {
          onResubscribe: () => {
            if (!cancelled) {
              setIsLoadingDesktopAccessManagement(true);
            }
          },
        },
      );
    if (desktopBridge) {
      void desktopBridge
        .getServerExposureState()
        .then((state) => {
          if (cancelled) return;
          setDesktopServerExposureState(state);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          const message = errorMessage(error, t("network.loadStateFailed"));
          setDesktopServerExposureError(message);
        });
      void desktopBridge
        .getAdvertisedEndpoints()
        .then((endpoints) => {
          if (cancelled) return;
          setDesktopAdvertisedEndpoints(endpoints);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          const message = errorMessage(error, t("network.loadEndpointsFailed"));
          setDesktopServerExposureError(message);
        });
    } else {
      setDesktopServerExposureState(null);
      void getPrimaryEnvironmentConnection()
        .client.server.getAdvertisedEndpoints()
        .then((endpoints) => {
          if (cancelled) return;
          setDesktopAdvertisedEndpoints(endpoints);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          const message = errorMessage(error, t("network.loadEndpointsFailed"));
          setDesktopServerExposureError(message);
        });
    }

    return () => {
      cancelled = true;
      unsubscribeAuthAccess();
    };
  }, [canManageLocalBackend, desktopBridge, t]);

  useEffect(() => {
    if (canManageLocalBackend) return;
    setIsLoadingDesktopAccessManagement(false);
    setDesktopPairingLinks([]);
    setDesktopClientSessions([]);
    setDesktopAccessManagementError(null);
    setDesktopServerExposureState(null);
    setDesktopAdvertisedEndpoints([]);
    setDesktopServerExposureError(null);
  }, [canManageLocalBackend]);
  // Owner links are listed too, so they can be revoked; their rows never show or
  // share the link (`canShare`). The node leaves out its startup owner link itself.
  const visibleDesktopPairingLinks = desktopPairingLinks;
  const tailscaleHttpsEndpoint = useMemo(
    () => desktopAdvertisedEndpoints.find(isTailscaleHttpsEndpoint) ?? null,
    [desktopAdvertisedEndpoints],
  );
  const visibleDesktopNetworkAdvertisedEndpoints = useMemo(
    () =>
      isLocalBackendNetworkAccessible
        ? desktopAdvertisedEndpoints.filter((endpoint) => !isTailscaleHttpsEndpoint(endpoint))
        : [],
    [desktopAdvertisedEndpoints, isLocalBackendNetworkAccessible],
  );
  const visibleDesktopAdvertisedEndpoints = useMemo(
    () =>
      tailscaleHttpsEndpoint
        ? [...visibleDesktopNetworkAdvertisedEndpoints, tailscaleHttpsEndpoint]
        : visibleDesktopNetworkAdvertisedEndpoints,
    [tailscaleHttpsEndpoint, visibleDesktopNetworkAdvertisedEndpoints],
  );
  const isLocalBackendRemotelyReachable =
    isLocalBackendNetworkAccessible || tailscaleHttpsEndpoint?.status === "available";
  const defaultDesktopNetworkAdvertisedEndpoint = useMemo(
    () =>
      selectPairingEndpoint(visibleDesktopNetworkAdvertisedEndpoints, defaultAdvertisedEndpointKey),
    [defaultAdvertisedEndpointKey, visibleDesktopNetworkAdvertisedEndpoints],
  );
  const defaultDesktopAdvertisedEndpoint = useMemo(
    () =>
      defaultDesktopNetworkAdvertisedEndpoint ??
      selectPairingEndpoint(
        tailscaleHttpsEndpoint ? [tailscaleHttpsEndpoint] : [],
        defaultAdvertisedEndpointKey,
      ),
    [defaultAdvertisedEndpointKey, defaultDesktopNetworkAdvertisedEndpoint, tailscaleHttpsEndpoint],
  );
  const defaultDesktopAdvertisedEndpointKey = defaultDesktopAdvertisedEndpoint
    ? endpointDefaultPreferenceKey(defaultDesktopAdvertisedEndpoint)
    : null;
  const handleSetDefaultAdvertisedEndpoint = useCallback(
    (endpoint: AdvertisedEndpoint) => {
      setDefaultAdvertisedEndpointKey(endpointDefaultPreferenceKey(endpoint));
    },
    [setDefaultAdvertisedEndpointKey],
  );
  return {
    desktopBridge,
    currentAuthPolicy,
    desktopServerExposureState,
    desktopServerExposureError,
    desktopPairingLinks,
    desktopClientSessions,
    desktopAccessManagementError,
    isLoadingDesktopAccessManagement,
    revokingDesktopPairingLinkId,
    revokingDesktopClientSessionId,
    isRevokingOtherDesktopClients,
    addDeviceOpening,
    isAddDeviceOpen,
    setIsAddDeviceOpen,
    isUpdatingDesktopServerExposure,
    isDesktopServerExposureDialogOpen,
    setIsDesktopServerExposureDialogOpen,
    isUpdatingTailscaleServe,
    pendingTailscaleServeEndpoint,
    setPendingTailscaleServeEndpoint,
    disableTailscaleServeDialogOpen,
    setDisableTailscaleServeDialogOpen,
    tailscaleServePortInput,
    setTailscaleServePortInput,
    pendingDesktopServerExposureMode,
    setPendingDesktopServerExposureMode,
    primaryVersionMismatch,
    relaunchGuardDialog,
    isAdvertisedEndpointListExpanded,
    setIsAdvertisedEndpointListExpanded,
    canManageLocalBackend,
    isLocalBackendNetworkAccessible,
    isTailscaleServePortValid,
    pendingTailscaleServeBaseUrl,
    handleConfirmDesktopServerExposureChange,
    handleConfirmTailscaleServeSetup,
    handleStartTailscaleServeSetup,
    handleConfirmTailscaleServeDisable,
    handleStartTailscaleServeDisable,
    restartForSavedChanges,
    handleWithdrawSavedNetworkAccess,
    handleWithdrawSavedTailscaleServe,
    handleOpenAddDevice,
    handleTurnOnNetworkAccess,
    handleRevokeDesktopPairingLink,
    handleRevokeDesktopClientSession,
    handleRevokeOtherDesktopClients,
    visibleDesktopPairingLinks,
    tailscaleHttpsEndpoint,
    visibleDesktopNetworkAdvertisedEndpoints,
    visibleDesktopAdvertisedEndpoints,
    isLocalBackendRemotelyReachable,
    defaultDesktopNetworkAdvertisedEndpoint,
    defaultDesktopAdvertisedEndpointKey,
    handleSetDefaultAdvertisedEndpoint,
  };
}

type LocalBackendAccess = ReturnType<typeof useLocalBackendAccess>;

/**
 * This computer's reach, pairing and clients: a device page's Access, and the
 * frozen phone tier's Connections (`includeDesktopRows`, which also keeps the
 * "Add a device" row the settings page shows on Add a device).
 */
function LocalBackendAccessSettings({
  includeDesktopRows,
}: {
  readonly includeDesktopRows: boolean;
}) {
  const t = useTranslation(settingsDevicesMessages);
  const access = useLocalBackendAccess();
  const {
    desktopBridge,
    currentAuthPolicy,
    desktopServerExposureState,
    desktopServerExposureError,
    desktopClientSessions,
    desktopAccessManagementError,
    isLoadingDesktopAccessManagement,
    revokingDesktopPairingLinkId,
    revokingDesktopClientSessionId,
    isRevokingOtherDesktopClients,
    isUpdatingDesktopServerExposure,
    setIsDesktopServerExposureDialogOpen,
    isUpdatingTailscaleServe,
    pendingTailscaleServeEndpoint,
    setPendingTailscaleServeEndpoint,
    disableTailscaleServeDialogOpen,
    setDisableTailscaleServeDialogOpen,
    tailscaleServePortInput,
    setTailscaleServePortInput,
    setPendingDesktopServerExposureMode,
    primaryVersionMismatch,
    relaunchGuardDialog,
    isAdvertisedEndpointListExpanded,
    setIsAdvertisedEndpointListExpanded,
    canManageLocalBackend,
    isLocalBackendNetworkAccessible,
    isTailscaleServePortValid,
    pendingTailscaleServeBaseUrl,
    handleConfirmTailscaleServeSetup,
    handleStartTailscaleServeSetup,
    handleConfirmTailscaleServeDisable,
    handleStartTailscaleServeDisable,
    restartForSavedChanges,
    handleWithdrawSavedNetworkAccess,
    handleWithdrawSavedTailscaleServe,
    handleOpenAddDevice,
    handleRevokeDesktopPairingLink,
    handleRevokeDesktopClientSession,
    handleRevokeOtherDesktopClients,
    visibleDesktopPairingLinks,
    tailscaleHttpsEndpoint,
    visibleDesktopNetworkAdvertisedEndpoints,
    visibleDesktopAdvertisedEndpoints,
    isLocalBackendRemotelyReachable,
    defaultDesktopNetworkAdvertisedEndpoint,
    defaultDesktopAdvertisedEndpointKey,
    handleSetDefaultAdvertisedEndpoint,
  } = access;
  const renderNetworkAccessToggle = () => (
    <Switch
      checked={desktopServerExposureState?.mode === "network-accessible"}
      disabled={!desktopServerExposureState || isUpdatingDesktopServerExposure}
      onCheckedChange={(checked) => {
        setPendingDesktopServerExposureMode(checked ? "network-accessible" : "local-only");
        setIsDesktopServerExposureDialogOpen(true);
      }}
      aria-label={t("network.enableLabel")}
    />
  );
  const renderEndpointRows = (presentation: AccessSectionPresentation) =>
    isAdvertisedEndpointListExpanded
      ? visibleDesktopNetworkAdvertisedEndpoints.map((endpoint) => {
          const endpointKey = endpointDefaultPreferenceKey(endpoint);
          return (
            <AdvertisedEndpointListRow
              key={endpoint.id}
              endpoint={endpoint}
              isDefault={endpointKey === defaultDesktopAdvertisedEndpointKey}
              presentation={presentation}
              onSetDefault={handleSetDefaultAdvertisedEndpoint}
              onSetupTailscaleServe={handleStartTailscaleServeSetup}
              onDisableTailscaleServe={handleStartTailscaleServeDisable}
              isUpdatingTailscaleServe={isUpdatingTailscaleServe}
            />
          );
        })
      : null;
  const pendingTailscaleServe = desktopServerExposureState?.pendingTailscaleServe;
  const renderTailscaleRow = () => (
    <SettingsRow
      title={t("tailscale.title")}
      description={
        tailscaleHttpsEndpoint
          ? tailscaleHttpsEndpoint.status === "available"
            ? tailscaleHttpsEndpoint.httpBaseUrl
            : t("tailscale.serveDescription")
          : t("tailscale.startDescription")
      }
      status={
        pendingTailscaleServe ? (
          <SavedForRelaunchNotice
            message={
              !pendingTailscaleServe.enabled
                ? t("relaunch.savedOff")
                : desktopServerExposureState?.tailscaleServeEnabled
                  ? t("relaunch.savedPort", { port: String(pendingTailscaleServe.port) })
                  : t("relaunch.savedOn")
            }
            busy={isUpdatingTailscaleServe}
            onRestart={restartForSavedChanges}
            onUndo={() => void handleWithdrawSavedTailscaleServe()}
          />
        ) : null
      }
      control={
        tailscaleHttpsEndpoint ? (
          <Switch
            checked={tailscaleHttpsEndpoint.status === "available"}
            disabled={isUpdatingTailscaleServe}
            onCheckedChange={(checked) => {
              if (checked) {
                handleStartTailscaleServeSetup(tailscaleHttpsEndpoint);
                return;
              }
              handleStartTailscaleServeDisable(tailscaleHttpsEndpoint);
            }}
            aria-label={t("tailscale.enableLabel")}
          />
        ) : null
      }
    />
  );
  const renderAuthorizedClients = (presentation: AccessSectionPresentation) => (
    <>
      {desktopAccessManagementError ? (
        <div className={accessRowClassName(presentation)}>
          <p className="text-xs text-destructive">{desktopAccessManagementError}</p>
        </div>
      ) : null}
      <PairingClientsList
        endpointUrl={desktopServerExposureState?.endpointUrl}
        endpoints={visibleDesktopAdvertisedEndpoints}
        defaultEndpointKey={defaultDesktopAdvertisedEndpointKey}
        presentation={presentation}
        isLoading={isLoadingDesktopAccessManagement}
        pairingLinks={visibleDesktopPairingLinks}
        clientSessions={desktopClientSessions}
        revokingPairingLinkId={revokingDesktopPairingLinkId}
        revokingClientSessionId={revokingDesktopClientSessionId}
        onRevokePairingLink={handleRevokeDesktopPairingLink}
        onRevokeClientSession={handleRevokeDesktopClientSession}
      />
    </>
  );
  const renderNetworkAccessRow = () => (
    <SettingsRow
      id={PAIRING_LINK_TARGET_ID}
      title={t("network.title")}
      description={
        isLocalBackendNetworkAccessible ? (
          <NetworkAccessDescription
            endpoint={defaultDesktopNetworkAdvertisedEndpoint}
            hiddenEndpointCount={Math.max(visibleDesktopNetworkAdvertisedEndpoints.length - 1, 0)}
            expanded={isAdvertisedEndpointListExpanded}
            onToggleExpanded={() => setIsAdvertisedEndpointListExpanded((expanded) => !expanded)}
            fallback={
              desktopServerExposureState?.endpointUrl
                ? t("network.reachableAt", { url: desktopServerExposureState.endpointUrl })
                : desktopServerExposureState?.advertisedHost
                  ? t("network.exposedUsing", { host: desktopServerExposureState.advertisedHost })
                  : t("network.exposed")
            }
          />
        ) : desktopServerExposureState ? (
          t("network.localOnly")
        ) : (
          t("common.loading")
        )
      }
      status={
        desktopServerExposureState?.pendingMode || desktopServerExposureError ? (
          <>
            {desktopServerExposureState?.pendingMode ? (
              <SavedForRelaunchNotice
                message={
                  desktopServerExposureState.pendingMode === "network-accessible"
                    ? t("relaunch.savedOn")
                    : t("relaunch.savedOff")
                }
                busy={isUpdatingDesktopServerExposure}
                onRestart={restartForSavedChanges}
                onUndo={() => void handleWithdrawSavedNetworkAccess()}
              />
            ) : null}
            {desktopServerExposureError ? (
              <span className="block text-destructive">{desktopServerExposureError}</span>
            ) : null}
          </>
        ) : null
      }
      control={renderNetworkAccessToggle()}
    />
  );
  const renderDisabledNetworkAccessRow = () => (
    <SettingsRow
      id={PAIRING_LINK_TARGET_ID}
      title={t("network.title")}
      description={
        currentAuthPolicy === "remote-reachable"
          ? t("network.remoteConfigured")
          : t("network.loopbackOnly")
      }
      control={
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex">
                <Switch
                  checked={isLocalBackendNetworkAccessible}
                  disabled
                  aria-label={t("network.enableLabel")}
                />
              </span>
            }
          />
          <TooltipPopup side="top">{t("network.controlledElsewhere")}</TooltipPopup>
        </Tooltip>
      }
    />
  );

  return (
    <>
      {canManageLocalBackend ? (
        <>
          <SettingsSection
            title={t("local.title")}
            headerAction={
              includeDesktopRows ? <AddDeviceButton onClick={handleOpenAddDevice} /> : undefined
            }
          >
            {primaryVersionMismatch ? (
              <SettingsRow
                title={t("local.versionDrift")}
                description={
                  <span className="flex items-center gap-1 text-warning">
                    <TriangleAlertIcon className="size-3.5 shrink-0" />
                    {t("local.versionDriftDescription", {
                      client: primaryVersionMismatch.clientVersion,
                      server: primaryVersionMismatch.serverVersion,
                    })}
                  </span>
                }
              />
            ) : null}
            {desktopBridge ? (
              <>
                {renderNetworkAccessRow()}
                {renderEndpointRows("endpoint-rail")}
                {renderTailscaleRow()}
                {/* The settings page shows these under Power and Data & backup. */}
                {includeDesktopRows ? (
                  <>
                    <DesktopLaunchAtLoginRow desktopBridge={desktopBridge} />
                    <DesktopKeepAwakeRow desktopBridge={desktopBridge} />
                    <DesktopConversationCacheRow desktopBridge={desktopBridge} />
                  </>
                ) : null}
              </>
            ) : (
              renderDisabledNetworkAccessRow()
            )}
          </SettingsSection>

          {isLocalBackendRemotelyReachable ? (
            <SettingsSection
              title={t("clients.title")}
              headerAction={
                <AuthorizedClientsHeaderAction
                  clientSessions={desktopClientSessions}
                  isRevokingOtherClients={isRevokingOtherDesktopClients}
                  onRevokeOtherClients={handleRevokeOtherDesktopClients}
                  onAddDevice={handleOpenAddDevice}
                />
              }
            >
              {renderAuthorizedClients("current")}
            </SettingsSection>
          ) : null}
          <LocalBackendAddDeviceDialogs access={access} />
          <AlertDialog
            open={disableTailscaleServeDialogOpen}
            onOpenChange={(open) => {
              if (isUpdatingTailscaleServe) return;
              setDisableTailscaleServeDialogOpen(open);
            }}
          >
            <AlertDialogPopup>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("tailscale.disableTitle")}</AlertDialogTitle>
                <AlertDialogDescription>{t("tailscale.disableDescription")}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose
                  disabled={isUpdatingTailscaleServe}
                  render={<Button variant="outline" disabled={isUpdatingTailscaleServe} />}
                >
                  {t("common.cancel")}
                </AlertDialogClose>
                <Button
                  variant="destructive"
                  onClick={() => void handleConfirmTailscaleServeDisable()}
                  disabled={isUpdatingTailscaleServe}
                >
                  {isUpdatingTailscaleServe ? (
                    <>
                      <Spinner className="size-3.5" />
                      {t("common.restarting")}
                    </>
                  ) : (
                    t("tailscale.restartAndDisable")
                  )}
                </Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
          <Dialog
            open={pendingTailscaleServeEndpoint !== null}
            onOpenChange={(open) => {
              if (isUpdatingTailscaleServe) return;
              if (!open) setPendingTailscaleServeEndpoint(null);
            }}
          >
            <DialogPopup className="max-w-md">
              <DialogHeader>
                <DialogTitle>{t("tailscale.setupTitle")}</DialogTitle>
                <DialogDescription>{t("tailscale.setupDescription")}</DialogDescription>
              </DialogHeader>
              <DialogPanel className="space-y-4">
                <label className="block">
                  <span className="text-sm font-medium text-foreground">{t("tailscale.port")}</span>
                  <Input
                    className="mt-2"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={65_535}
                    step={1}
                    value={tailscaleServePortInput}
                    onChange={(event) => setTailscaleServePortInput(event.target.value)}
                    disabled={isUpdatingTailscaleServe}
                  />
                </label>
                {!isTailscaleServePortValid ? (
                  <p className="mt-2 text-xs text-destructive">{t("tailscale.portInvalid")}</p>
                ) : null}
                <div className="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
                  <p className="text-xs font-medium text-muted-foreground">
                    {t("tailscale.endpoint")}
                  </p>
                  <p
                    className="mt-1 truncate text-sm text-foreground"
                    title={pendingTailscaleServeBaseUrl ?? undefined}
                  >
                    {pendingTailscaleServeBaseUrl ?? t("tailscale.pendingEndpoint")}
                  </p>
                </div>
              </DialogPanel>
              <DialogFooter>
                <DialogClose
                  disabled={isUpdatingTailscaleServe}
                  render={<Button variant="outline" disabled={isUpdatingTailscaleServe} />}
                >
                  {t("common.cancel")}
                </DialogClose>
                <Button
                  onClick={() => void handleConfirmTailscaleServeSetup()}
                  disabled={isUpdatingTailscaleServe || !isTailscaleServePortValid}
                >
                  {isUpdatingTailscaleServe ? (
                    <>
                      <Spinner className="size-3.5" />
                      {t("common.restarting")}
                    </>
                  ) : (
                    t("common.enable")
                  )}
                </Button>
              </DialogFooter>
            </DialogPopup>
          </Dialog>
        </>
      ) : (
        <SettingsSection title={t("local.accessTitle")}>
          <SettingsRow
            title={t("local.ownerTools")}
            description={t("local.ownerToolsDescription")}
          />
        </SettingsSection>
      )}

      {relaunchGuardDialog}
    </>
  );
}

/**
 * "Add a device" and the network-access confirmation its "Turn on network
 * access" opens, over one {@link useLocalBackendAccess}: Access renders them
 * with its rows, Add a device on their own ({@link AddDeviceFlow}).
 */
function LocalBackendAddDeviceDialogs({ access }: { readonly access: LocalBackendAccess }) {
  const t = useTranslation(settingsDevicesMessages);
  const {
    isAddDeviceOpen,
    setIsAddDeviceOpen,
    addDeviceOpening,
    desktopPairingLinks,
    desktopClientSessions,
    visibleDesktopAdvertisedEndpoints,
    defaultDesktopAdvertisedEndpointKey,
    handleTurnOnNetworkAccess,
    isDesktopServerExposureDialogOpen,
    isUpdatingDesktopServerExposure,
    setIsDesktopServerExposureDialogOpen,
    setPendingDesktopServerExposureMode,
    pendingDesktopServerExposureMode,
    handleConfirmDesktopServerExposureChange,
  } = access;
  return (
    <>
      <AddDeviceDialogHost
        open={isAddDeviceOpen}
        onOpenChange={setIsAddDeviceOpen}
        opening={addDeviceOpening}
        operations={ADD_DEVICE_OPERATIONS}
        pairingLinks={desktopPairingLinks}
        clientSessions={desktopClientSessions}
        endpoints={visibleDesktopAdvertisedEndpoints}
        defaultEndpointKey={defaultDesktopAdvertisedEndpointKey}
        onTurnOnNetworkAccess={handleTurnOnNetworkAccess}
      />
      <AlertDialog
        open={isDesktopServerExposureDialogOpen}
        onOpenChange={(open) => {
          if (isUpdatingDesktopServerExposure) return;
          setIsDesktopServerExposureDialogOpen(open);
        }}
        onOpenChangeComplete={(open) => {
          if (!open) setPendingDesktopServerExposureMode(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDesktopServerExposureMode === "network-accessible"
                ? t("network.enableTitle")
                : t("network.disableTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDesktopServerExposureMode === "network-accessible"
                ? t("network.enableDescription")
                : t("network.disableDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={isUpdatingDesktopServerExposure}
              render={<Button variant="outline" disabled={isUpdatingDesktopServerExposure} />}
            >
              {t("common.cancel")}
            </AlertDialogClose>
            <Button
              variant={
                pendingDesktopServerExposureMode === "local-only" ? "destructive" : "default"
              }
              onClick={handleConfirmDesktopServerExposureChange}
              disabled={
                pendingDesktopServerExposureMode === null || isUpdatingDesktopServerExposure
              }
            >
              {isUpdatingDesktopServerExposure ? (
                <>
                  <Spinner className="size-3.5" />
                  {t("common.restarting")}
                </>
              ) : pendingDesktopServerExposureMode === "network-accessible" ? (
                t("network.restartAndEnable")
              ) : (
                t("network.restartAndDisable")
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/**
 * Settings → Add a device: this computer's access state, the dialog
 * and its network-access confirmation, mounted on the first click so the page
 * holds no access subscription until then. `opening` counts clicks; each one
 * mints its own code, as the Access button does.
 */
export function AddDeviceFlow({ opening }: { readonly opening: number }) {
  const access = useLocalBackendAccess();
  const { canManageLocalBackend, handleOpenAddDevice, relaunchGuardDialog } = access;
  // A click counts once this computer's role is known (a browser asks the
  // backend first); a reader who may not manage it never sees the dialog.
  const [seenOpening, setSeenOpening] = useState(0);
  if (canManageLocalBackend && opening !== seenOpening) {
    setSeenOpening(opening);
    handleOpenAddDevice();
  }
  if (!canManageLocalBackend) return null;
  return (
    <>
      <LocalBackendAddDeviceDialogs access={access} />
      {relaunchGuardDialog}
    </>
  );
}

/**
 * The devices this app connects to besides its own: the Hub connection and
 * saved remote environments, whole on the frozen phone tier.
 */
export function ConnectedDevicesSettings({
  show = "all",
}: {
  /**
   * The desktop settings page has each on its own: the devices paired directly
   * under the map (`list`), and pairing one under Add a device (`add`).
   */
  readonly show?: "all" | "list" | "add";
} = {}) {
  const t = useTranslation(settingsDevicesMessages);
  const hubT = useTranslation(settingsHubMessages);
  const desktopBridge = window.desktopBridge;
  const savedEnvironmentsById = useSavedEnvironmentRegistryStore((state) => state.byId);
  const savedEnvironmentIds = useMemo(
    () =>
      Object.values(savedEnvironmentsById)
        .toSorted((left, right) => left.label.localeCompare(right.label))
        .map((record) => record.environmentId),
    [savedEnvironmentsById],
  );
  const savedDesktopSshEnvironmentsByAlias = useMemo(
    () =>
      Object.values(savedEnvironmentsById).reduce<Record<string, SavedEnvironmentRecord>>(
        (accumulator, record) => {
          if (record.desktopSsh?.alias) {
            accumulator[record.desktopSsh.alias] = record;
          }
          return accumulator;
        },
        {},
      ),
    [savedEnvironmentsById],
  );
  const savedDesktopSshEnvironmentKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const record of Object.values(savedEnvironmentsById)) {
      const target = record.desktopSsh;
      if (!target) continue;
      keys.add(target.alias);
      keys.add(formatDesktopSshTarget(target));
    }
    return keys;
  }, [savedEnvironmentsById]);
  const [discoveredSshHosts, setDiscoveredSshHosts] = useState<
    ReadonlyArray<DesktopDiscoveredSshHost>
  >([]);
  const [hasLoadedDiscoveredSshHosts, setHasLoadedDiscoveredSshHosts] = useState(false);
  const [isLoadingDiscoveredSshHosts, setIsLoadingDiscoveredSshHosts] = useState(false);
  const [discoveredSshHostsError, setDiscoveredSshHostsError] = useState<string | null>(null);
  const [connectingSshHostAlias, setConnectingSshHostAlias] = useState<string | null>(null);

  const [addBackendDialogOpen, setAddBackendDialogOpen] = useState(false);
  const [savedBackendMode, setSavedBackendMode] = useState<"remote" | "ssh">("remote");
  const [savedBackendHost, setSavedBackendHost] = useState("");
  const [savedBackendPairingCode, setSavedBackendPairingCode] = useState("");
  const [savedBackendSshHost, setSavedBackendSshHost] = useState("");
  const [savedBackendSshUsername, setSavedBackendSshUsername] = useState("");
  const [savedBackendSshPort, setSavedBackendSshPort] = useState("");
  const [savedBackendError, setSavedBackendError] = useState<string | null>(null);
  const [isAddingSavedBackend, setIsAddingSavedBackend] = useState(false);
  const unsavedDiscoveredSshHosts = useMemo(
    () =>
      discoveredSshHosts.filter((target) => {
        const address = formatDesktopSshTarget(target);
        return (
          !savedDesktopSshEnvironmentKeys.has(target.alias) &&
          !savedDesktopSshEnvironmentKeys.has(address)
        );
      }),
    [discoveredSshHosts, savedDesktopSshEnvironmentKeys],
  );
  const [reconnectingSavedEnvironmentId, setReconnectingSavedEnvironmentId] =
    useState<EnvironmentId | null>(null);
  const [disconnectingSavedEnvironmentId, setDisconnectingSavedEnvironmentId] =
    useState<EnvironmentId | null>(null);
  const [removingSavedEnvironmentId, setRemovingSavedEnvironmentId] =
    useState<EnvironmentId | null>(null);
  const [switchingSavedEnvironmentId, setSwitchingSavedEnvironmentId] =
    useState<EnvironmentId | null>(null);

  const handleAddSavedBackend = useCallback(async () => {
    if (savedBackendMode === "ssh") {
      setIsAddingSavedBackend(true);
      setSavedBackendError(null);
      try {
        const target = parseManualDesktopSshTarget(
          {
            host: savedBackendSshHost,
            username: savedBackendSshUsername,
            port: savedBackendSshPort,
          },
          t,
        );
        const record = await connectDesktopSshEnvironment(target, { label: "" });
        setSavedBackendHost("");
        setSavedBackendPairingCode("");
        setSavedBackendSshHost("");
        setSavedBackendSshUsername("");
        setSavedBackendSshPort("");

        setAddBackendDialogOpen(false);
        toastManager.add({
          type: "success",
          title: t("remote.sshConnected"),
          description: t("remote.sshReady", { name: record.label }),
        });
      } catch (error) {
        const message = formatDesktopSshConnectionError(error, t);
        setSavedBackendError(message);
      } finally {
        setIsAddingSavedBackend(false);
      }
      return;
    }

    setIsAddingSavedBackend(true);
    setSavedBackendError(null);
    try {
      const remotePairingInput = parseRemotePairingFields(
        {
          host: savedBackendHost,
          pairingCode: savedBackendPairingCode,
        },
        t,
      );
      const record = await addSavedEnvironment({
        label: "",
        ...remotePairingInput,
      });
      setSavedBackendHost("");
      setSavedBackendPairingCode("");
      setSavedBackendSshHost("");
      setSavedBackendSshUsername("");
      setSavedBackendSshPort("");
      setAddBackendDialogOpen(false);
      toastManager.add({
        type: "success",
        title: t("remote.added"),
        description: t("remote.addedDescription", { name: record.label }),
      });
    } catch (error) {
      const message = errorMessage(error, t("remote.addFailed"));
      setSavedBackendError(message);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("remote.addFailedTitle"),
          description: message,
        }),
      );
    } finally {
      setIsAddingSavedBackend(false);
    }
  }, [
    savedBackendHost,
    savedBackendMode,
    savedBackendPairingCode,
    savedBackendSshHost,
    savedBackendSshPort,
    savedBackendSshUsername,
    t,
  ]);

  const handleConnectSavedBackend = useCallback(
    async (environmentId: EnvironmentId) => {
      setReconnectingSavedEnvironmentId(environmentId);
      setSavedBackendError(null);
      try {
        await reconnectSavedEnvironment(environmentId);
      } catch (error) {
        // Switched off while it connected: its row says so.
        if (error instanceof SavedEnvironmentSwitchedOffError) return;
        const message = errorMessage(error, t("remote.connectFailed"));
        setSavedBackendError(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("remote.connectFailedTitle"),
            description: message,
          }),
        );
      } finally {
        setReconnectingSavedEnvironmentId(null);
      }
    },
    [t],
  );

  const handleRepairSavedBackend = useCallback((environmentId: EnvironmentId) => {
    const record = useSavedEnvironmentRegistryStore.getState().byId[environmentId];
    if (!record) return;
    // Pairing the same node again replaces the rejected credential in place:
    // the record, its label, and its threads stay.
    setSavedBackendMode("remote");
    setSavedBackendHost(savedBackendRepairHost(record));
    setSavedBackendPairingCode("");
    setSavedBackendError(null);
    setAddBackendDialogOpen(true);
  }, []);

  const handleDisconnectSavedBackend = useCallback(
    async (environmentId: EnvironmentId) => {
      setDisconnectingSavedEnvironmentId(environmentId);
      setSavedBackendError(null);
      try {
        await disconnectSavedEnvironment(environmentId);
      } catch (error) {
        const message = errorMessage(error, t("remote.disconnectFailed"));
        setSavedBackendError(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("remote.disconnectFailedTitle"),
            description: message,
          }),
        );
      } finally {
        setDisconnectingSavedEnvironmentId(null);
      }
    },
    [t],
  );

  const handleSetSavedBackendEnabled = useCallback(
    async (environmentId: EnvironmentId, enabled: boolean) => {
      setSwitchingSavedEnvironmentId(environmentId);
      setSavedBackendError(null);
      try {
        await setSavedEnvironmentEnabled(environmentId, enabled);
      } catch (error) {
        const message = errorMessage(
          error,
          enabled ? t("remote.switchOnFailed") : t("remote.switchOffFailed"),
        );
        setSavedBackendError(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: enabled ? t("remote.switchOnFailedTitle") : t("remote.switchOffFailedTitle"),
            description: message,
          }),
        );
      } finally {
        setSwitchingSavedEnvironmentId(null);
      }
    },
    [t],
  );

  const handleRemoveSavedBackend = useCallback(
    async (environmentId: EnvironmentId) => {
      setRemovingSavedEnvironmentId(environmentId);
      setSavedBackendError(null);
      try {
        await removeSavedEnvironment(environmentId);
      } catch (error) {
        const message = errorMessage(error, t("remote.removeFailed"));
        setSavedBackendError(message);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("remote.removeFailedTitle"),
            description: message,
          }),
        );
      } finally {
        setRemovingSavedEnvironmentId(null);
      }
    },
    [t],
  );

  const loadDiscoveredSshHosts = useCallback(async () => {
    if (!desktopBridge) {
      setDiscoveredSshHosts([]);
      setHasLoadedDiscoveredSshHosts(false);
      setDiscoveredSshHostsError(null);
      return;
    }

    setIsLoadingDiscoveredSshHosts(true);
    setDiscoveredSshHostsError(null);
    try {
      const hosts = await desktopBridge.discoverSshHosts();
      setDiscoveredSshHosts(hosts);
      setHasLoadedDiscoveredSshHosts(true);
    } catch (error) {
      const message = errorMessage(error, t("ssh.discoverFailed"));
      setDiscoveredSshHostsError(message);
      setHasLoadedDiscoveredSshHosts(true);
    } finally {
      setIsLoadingDiscoveredSshHosts(false);
    }
  }, [desktopBridge, t]);

  const handleConnectSshHost = useCallback(
    async (target: DesktopSshEnvironmentTarget, label?: string) => {
      setConnectingSshHostAlias(target.alias);
      if (savedBackendMode === "ssh") {
        setSavedBackendError(null);
      } else {
        setDiscoveredSshHostsError(null);
      }
      try {
        const record = await connectDesktopSshEnvironment(
          target,
          label === undefined ? undefined : { label },
        );
        setSavedBackendSshHost("");
        setSavedBackendSshUsername("");
        setSavedBackendSshPort("");
        setAddBackendDialogOpen(false);
        toastManager.add({
          type: "success",
          title: savedDesktopSshEnvironmentsByAlias[target.alias]
            ? t("remote.sshReconnected")
            : t("remote.sshConnected"),
          description: t("remote.sshReady", { name: record.label }),
        });
      } catch (error) {
        const message = formatDesktopSshConnectionError(error, t);
        if (savedBackendMode === "ssh") {
          setSavedBackendError(message);
        } else {
          setDiscoveredSshHostsError(message);
        }
      } finally {
        setConnectingSshHostAlias(null);
      }
    },
    [savedBackendMode, savedDesktopSshEnvironmentsByAlias, t],
  );

  useEffect(() => {
    if (!desktopBridge || !addBackendDialogOpen || savedBackendMode !== "ssh") {
      return;
    }
    if (hasLoadedDiscoveredSshHosts || isLoadingDiscoveredSshHosts) {
      return;
    }
    void loadDiscoveredSshHosts();
  }, [
    addBackendDialogOpen,
    desktopBridge,
    hasLoadedDiscoveredSshHosts,
    isLoadingDiscoveredSshHosts,
    loadDiscoveredSshHosts,
    savedBackendMode,
  ]);

  const handleSavedBackendHostChange = useCallback((value: string) => {
    const parsedPairingUrl = parsePairingUrlFields(value);
    if (parsedPairingUrl) {
      setSavedBackendHost(parsedPairingUrl.host);
      setSavedBackendPairingCode(parsedPairingUrl.pairingCode);
      return;
    }
    setSavedBackendHost(value);
  }, []);

  const renderConnectionModeCard = (input: {
    readonly mode: "remote" | "ssh";
    readonly title: string;
    readonly description: string;
    readonly icon?: ReactNode;
  }) => {
    const selected = savedBackendMode === input.mode;
    return (
      <button
        type="button"
        aria-pressed={selected}
        className={cn(
          "group flex min-h-24 items-start gap-3 rounded-lg border p-4 text-left",
          selected ? "border-primary/50 bg-primary/5" : "border-border/60 hover:bg-muted/40",
        )}
        disabled={isAddingSavedBackend}
        onClick={() => {
          setSavedBackendMode(input.mode);
        }}
      >
        {input.icon ? (
          <span
            className={cn(
              "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border",
              selected
                ? "border-primary/30 bg-primary/10 text-primary"
                : "border-border/70 bg-background text-muted-foreground group-hover:text-foreground",
            )}
          >
            {input.icon}
          </span>
        ) : null}
        <span className="min-w-0">
          <span className="block text-sm font-medium text-foreground">{input.title}</span>
          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
            {input.description}
          </span>
        </span>
      </button>
    );
  };

  const renderRemoteFields = () => (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-foreground">
            {t("remote.host")}
          </span>
          <Input
            value={savedBackendHost}
            onChange={(event) => handleSavedBackendHostChange(event.target.value)}
            placeholder={REMOTE_HOST_SAMPLE}
            disabled={isAddingSavedBackend}
            spellCheck={false}
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-foreground">
            {t("remote.pairingCode")}
          </span>
          <Input
            value={savedBackendPairingCode}
            onChange={(event) => setSavedBackendPairingCode(event.target.value)}
            placeholder={PAIRING_CODE_SAMPLE}
            disabled={isAddingSavedBackend}
            spellCheck={false}
          />
        </label>
      </div>
      <div>
        <span className="mt-1 block text-[11px] text-muted-foreground">
          {t("remote.pasteHint", {
            lifetime: savedPairingLifetimeNote(desktopBridge ? "desktop" : "browser", t),
          })}
        </span>
      </div>
    </div>
  );
  const renderRemoteModeBody = () => (
    <div className="space-y-4">
      {renderRemoteFields()}
      {savedBackendError ? <p className="text-xs text-destructive">{savedBackendError}</p> : null}
      <Button
        variant="outline"
        className="w-full"
        disabled={isAddingSavedBackend}
        onClick={() => void handleAddSavedBackend()}
      >
        <PlusIcon className="size-3.5" />
        {isAddingSavedBackend ? t("common.adding") : t("common.addEnvironment")}
      </Button>
    </div>
  );
  const renderSshFields = () => (
    <div className="space-y-4">
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-foreground">{t("ssh.host")}</span>
          <Input
            value={savedBackendSshHost}
            onChange={(event) => setSavedBackendSshHost(event.target.value)}
            placeholder={t("ssh.hostPlaceholder")}
            disabled={isAddingSavedBackend}
            spellCheck={false}
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-foreground">
              {t("ssh.username")}
            </span>
            <Input
              value={savedBackendSshUsername}
              onChange={(event) => setSavedBackendSshUsername(event.target.value)}
              placeholder={SSH_USER_SAMPLE}
              disabled={isAddingSavedBackend}
              spellCheck={false}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-foreground">
              {t("ssh.port")}
            </span>
            <Input
              value={savedBackendSshPort}
              onChange={(event) => setSavedBackendSshPort(event.target.value)}
              placeholder="22"
              inputMode="numeric"
              disabled={isAddingSavedBackend}
              spellCheck={false}
            />
          </label>
        </div>
        {savedBackendError || discoveredSshHostsError ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            {savedBackendError ?? discoveredSshHostsError}
          </div>
        ) : null}
        <Button
          variant="outline"
          className="w-full"
          disabled={isAddingSavedBackend}
          onClick={() => void handleAddSavedBackend()}
        >
          <PlusIcon className="size-3.5" />
          {isAddingSavedBackend ? t("common.adding") : t("common.addEnvironment")}
        </Button>
      </div>
      <div className="overflow-hidden rounded-lg border border-border/60">
        <div className="flex items-center justify-between gap-3 border-b border-border/60 bg-muted/30 px-3 py-2">
          <div className="min-w-0">
            <p className="text-xs font-medium text-foreground">{t("ssh.suggested")}</p>
            <p className="text-[11px] text-muted-foreground">{t("ssh.suggestedSource")}</p>
          </div>
          <Button
            size="xs"
            variant="ghost"
            disabled={isLoadingDiscoveredSshHosts}
            onClick={() => void loadDiscoveredSshHosts()}
          >
            {isLoadingDiscoveredSshHosts ? (
              <RefreshCwIcon className="size-3 animate-spin" />
            ) : (
              <RefreshCwIcon className="size-3" />
            )}
            {t("ssh.refresh")}
          </Button>
        </div>
        <ScrollArea scrollFade className="max-h-56">
          <div>
            {unsavedDiscoveredSshHosts.map((target) => (
              <DesktopSshHostRow
                key={`${target.alias}:${target.hostname}:${target.port ?? ""}`}
                target={target}
                connectingHostAlias={connectingSshHostAlias}
                onConnect={(nextTarget) => void handleConnectSshHost(nextTarget)}
              />
            ))}
            {hasLoadedDiscoveredSshHosts &&
            !isLoadingDiscoveredSshHosts &&
            unsavedDiscoveredSshHosts.length === 0 ? (
              <div className={ITEM_ROW_CLASSNAME}>
                <p className="text-xs text-muted-foreground">{t("ssh.noneDiscovered")}</p>
              </div>
            ) : null}
          </div>
        </ScrollArea>
      </div>
    </div>
  );

  const addDialog = (
    <Dialog
      open={addBackendDialogOpen}
      onOpenChange={(open) => {
        setAddBackendDialogOpen(open);
        if (!open) {
          setSavedBackendError(null);
        }
      }}
    >
      <DialogTrigger
        render={
          <Button size="xs" variant="outline">
            <PlusIcon className="size-3" />
            {show === "add" ? hubT("add.serverAction") : t("common.addEnvironment")}
          </Button>
        }
      />
      <DialogPopup className="max-h-[80dvh] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("remote.dialogTitle")}</DialogTitle>
          <DialogDescription>{t("remote.dialogDescription")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              {renderConnectionModeCard({
                mode: "remote",
                title: t("remote.modeRemote"),
                description: t("remote.modeRemoteDescription"),
                icon: <ChevronsLeftRightEllipsisIcon aria-hidden className="size-4" />,
              })}
              {desktopBridge
                ? renderConnectionModeCard({
                    mode: "ssh",
                    title: SSH_MODE_TITLE,
                    description: t("remote.modeSshDescription"),
                    icon: <TerminalIcon aria-hidden className="size-4" />,
                  })
                : null}
            </div>
            <AnimatedHeight>
              {savedBackendMode === "ssh" ? renderSshFields() : renderRemoteModeBody()}
            </AnimatedHeight>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );

  if (show === "add") {
    return (
      <SettingsRow
        title={hubT("add.serverTitle")}
        description={desktopBridge ? hubT("add.serverDescription") : t("remote.dialogDescription")}
        control={addDialog}
      />
    );
  }
  // Paired devices are on the map too; this is where they are managed, once there is one.
  if (show === "list" && savedEnvironmentIds.length === 0) return null;
  return (
    <>
      {desktopBridge && show === "all" ? <HubSection desktopBridge={desktopBridge} /> : null}

      <SettingsSection
        title={show === "list" ? hubT("paired.title") : t("remote.title")}
        description={show === "list" ? hubT("paired.description") : undefined}
        headerAction={show === "all" ? addDialog : undefined}
      >
        {savedEnvironmentIds.map((environmentId) => (
          <SavedBackendListRow
            key={environmentId}
            environmentId={environmentId}
            reconnectingEnvironmentId={reconnectingSavedEnvironmentId}
            disconnectingEnvironmentId={disconnectingSavedEnvironmentId}
            removingEnvironmentId={removingSavedEnvironmentId}
            switchingEnvironmentId={switchingSavedEnvironmentId}
            onConnect={handleConnectSavedBackend}
            onDisconnect={handleDisconnectSavedBackend}
            onRepair={handleRepairSavedBackend}
            onRemove={handleRemoveSavedBackend}
            onSetEnabled={handleSetSavedBackendEnabled}
          />
        ))}

        {savedEnvironmentIds.length === 0 ? (
          <div className={ITEM_ROW_CLASSNAME}>
            <p className="text-xs text-muted-foreground">{t("remote.empty")}</p>
          </div>
        ) : null}
      </SettingsSection>
    </>
  );
}

/**
 * Which part of the connection settings to show. This computer's page shows its
 * own reach, pairing and clients (`access`); the frozen phone tier shows the
 * devices this app connects to with them (`all`).
 */
export type ConnectionsSettingsPart = "all" | "access";

export function ConnectionsSettings({
  part = "all",
}: { readonly part?: ConnectionsSettingsPart } = {}) {
  return (
    <SettingsPageContainer>
      <LocalBackendAccessSettings includeDesktopRows={part === "all"} />
      {part === "access" ? null : <ConnectedDevicesSettings />}
    </SettingsPageContainer>
  );
}
