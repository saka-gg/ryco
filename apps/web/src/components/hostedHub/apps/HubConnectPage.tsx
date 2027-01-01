import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import {
  HUB_APP_NAME_MAX_CHARS,
  type HubAppAccess,
  type HubAppAuthorization,
  type HubAppBrand,
  type HubAppNode,
} from "@ryco/contracts/hub-apps";
import {
  BadgeCheckIcon,
  ChevronDownIcon,
  EyeIcon,
  FolderPenIcon,
  LinkIcon,
  ListXIcon,
  MonitorSmartphoneIcon,
  PlayIcon,
  SquareTerminalIcon,
  ShieldAlertIcon,
  TriangleAlertIcon,
  UnlinkIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";

import { cn } from "~/lib/utils";
import { refreshAccountProfile, useAccountIdentity } from "../../../hostedHub/accountProfile";
import { hostedHubApi, HostedHubApiError } from "../../../hostedHub/api";
import { asTurnedOn, expireHubSessionIfUnauthorized, useHubApps } from "../../../hostedHub/hubApps";
import {
  holdHubSignInReturn,
  navigateHub,
  useHubConnectRequestId,
} from "../../../hostedHub/hubRoutes";
import { openHostedHome } from "../../../hostedHub/nodeRouteOrchestrator";
import { hostedHubController } from "../../../hostedHub/state";
import { useTranslation } from "../../../i18n";
import { runtimeModeConfig } from "../../chat/sessionPolicyPresentation";
import { RycoLetterMark } from "../../RycoLetterMark";
import { Alert, AlertDescription, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { DisclosureRegion } from "../../ui/DisclosureRegion";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Skeleton } from "../../ui/skeleton";
import { AnchoredToastProvider, ToastProvider } from "../../ui/toast";
import { HUB_SCROLL_TRACK_CLASS_NAME } from "../shell/hubLayout";
import { HubEntrance, useHubEntrance } from "../shell/HubMotion";
import { HubAvatar } from "../shell/HubUserMenu";
import {
  HUB_DISCLOSURE_CLASS_NAME,
  HUB_GROUP_CLASS_NAME,
  HUB_SURFACE_CLASS_NAME,
} from "../shell/HubSection";
import { HubAppAccessEditor } from "./HubAppAccessEditor";
import { HubAppAccountField } from "./HubAppAccount";
import { accountLabelChange, keepsAccountLabels } from "./hubAppAccount.logic";
import { HubAppDeviceSwitch, PendingLabel } from "./HubAppDeviceStatus";
import { HubAppIcon } from "./HubAppIcon";
import {
  anyDeviceTakesApps,
  hubAppAccessIssue,
  hubAppAccessSentences,
  hubAppMayUseNode,
  initialHubAppAccess,
  listInSentence,
  requestedButOff,
  type HubAppAccessSentence,
} from "./hubAppAccess.logic";
import { hubConnectIdentity, isAllowedConnectRedirect } from "./hubConnect.logic";

type AuthorizationRead =
  | { readonly status: "loading" }
  | { readonly status: "gone" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly authorization: HubAppAuthorization };

const CONNECT_PAGE_POLL_MS = 20_000;
/** How long the success state stays before the browser goes back to the app. */
const SUCCESS_PAUSE_MS = 900;

function followRedirect(redirectUrl: string): void {
  window.location.assign(redirectUrl);
}

/**
 * Where an app's sign-in lands: `/connect?request=<id>`. A page of its own, with
 * no navigation around it, because it asks one question and opens in windows an
 * app made. The Hub decided who may ask; this page only says what it can vouch
 * for and sends the person's answer.
 */
export function HubConnectPage({
  navigate = followRedirect,
}: {
  /** Leaves for the app, at an address the page checked. */
  readonly navigate?: (redirectUrl: string) => void;
}) {
  const t = useTranslation(hubAppsMessages);
  const requestId = useHubConnectRequestId();
  const [read, setRead] = useState<AuthorizationRead>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (requestId === null) return;
    const operation = new AbortController();
    setRead({ status: "loading" });
    hostedHubApi.getHubAppAuthorization(requestId, operation.signal).then(
      (authorization) =>
        setRead(authorization ? { status: "ready", authorization } : { status: "gone" }),
      (error: unknown) => {
        if (operation.signal.aborted) return;
        // A session that ended here signs in again and comes back to this address.
        void expireHubSessionIfUnauthorized(error);
        setRead({ status: "error" });
      },
    );
    return () => operation.abort();
  }, [attempt, requestId]);

  if (requestId === null || read.status === "gone") return <RequestGone />;
  if (read.status === "error") {
    return (
      <ConnectFrame>
        <h1 className="text-center font-semibold text-xl tracking-tight">
          {t("connect.failedTitle")}
        </h1>
        <p role="alert" className="mt-2 text-center text-muted-foreground text-sm">
          {t("connect.failed")}
        </p>
        <Button className="mt-6 w-full" size="lg" onClick={() => setAttempt((value) => value + 1)}>
          {t("common.tryAgain")}
        </Button>
      </ConnectFrame>
    );
  }
  if (read.status === "loading") {
    return (
      <ConnectFrame>
        <p role="status" className="sr-only">
          {t("connect.loading")}
        </p>
        <Skeleton className="mx-auto h-14 w-36 rounded-2xl" />
        <Skeleton className="mx-auto mt-6 h-6 w-64 rounded-md" />
        <Skeleton className="mt-8 h-40 w-full rounded-xl" />
        <Skeleton className="mt-6 h-10 w-full rounded-xl" />
      </ConnectFrame>
    );
  }
  return (
    <ConsentForm
      key={read.authorization.authorizationId}
      authorization={read.authorization}
      navigate={navigate}
    />
  );
}

/** The page's one column, centred, on the Hub's own ambient surface. */
function ConnectFrame({
  children,
  minHeight,
  cardRef,
}: {
  readonly children: ReactNode;
  /** Keeps the card as tall as it was, so an answer does not move what is under the pointer. */
  readonly minHeight?: number | null;
  readonly cardRef?: Ref<HTMLElement>;
}) {
  return (
    <ToastProvider>
      <AnchoredToastProvider>
        <main className={cn(HUB_SCROLL_TRACK_CLASS_NAME, "hub-ambient")}>
          <div className="flex min-h-full flex-col px-4 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-6">
            <section
              ref={cardRef}
              style={minHeight ? { minHeight } : undefined}
              className={cn(
                HUB_SURFACE_CLASS_NAME,
                "relative m-auto flex w-full max-w-lg flex-col p-5 sm:p-8",
              )}
            >
              {children}
            </section>
          </div>
        </main>
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

function RequestGone() {
  const t = useTranslation(hubAppsMessages);
  return (
    <ConnectFrame>
      <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
        <LinkIcon aria-hidden className="size-5" />
      </span>
      <h1 className="mt-5 text-center font-semibold text-xl tracking-tight">
        {t("connect.endedTitle")}
      </h1>
      <p className="mx-auto mt-2 max-w-sm text-center text-muted-foreground text-sm leading-relaxed">
        {t("connect.ended")}
      </p>
      <Button
        variant="outline"
        size="lg"
        className="mt-6 w-full"
        onClick={() => navigateHub({ kind: "apps" })}
      >
        {t("connect.seeApps")}
      </Button>
    </ConnectFrame>
  );
}

type Answer =
  | { readonly status: "idle" }
  | { readonly status: "connecting" | "cancelling" | "switching" }
  /** `redirectUrl` is `null` when the page refused to open where the Hub pointed. */
  | { readonly status: "connected" | "cancelled"; readonly redirectUrl: string | null };

function ConsentForm({
  authorization,
  navigate,
}: {
  readonly authorization: HubAppAuthorization;
  readonly navigate: (redirectUrl: string) => void;
}) {
  const t = useTranslation(hubAppsMessages);
  const { client, existing, requestedPermissions, authorizationId } = authorization;
  const identity = hubConnectIdentity(t, client);
  // The devices as the request listed them, then as the apps overview knows
  // them: that notices a device turned on here, or in another tab meanwhile.
  const { overview } = useHubApps(CONNECT_PAGE_POLL_MS);
  const nodes = overview?.nodes ?? authorization.nodes.map(asTurnedOn);
  const [access, setAccess] = useState<HubAppAccess>(() =>
    initialHubAppAccess({ existing: existing?.access ?? null, requested: requestedPermissions }),
  );
  const [name, setName] = useState(() =>
    (existing?.name ?? identity.name).slice(0, HUB_APP_NAME_MAX_CHARS),
  );
  const savedAccount = existing?.account?.label ?? null;
  const asksAccount = keepsAccountLabels(existing ? [existing] : (overview?.connections ?? []));
  const [account, setAccount] = useState(savedAccount ?? "");
  const [showDetails, setShowDetails] = useState(false);
  const [answer, setAnswer] = useState<Answer>({ status: "idle" });
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const returnTimerRef = useRef<number | undefined>(undefined);
  const [cardHeight, setCardHeight] = useState<number | null>(null);
  const entering = useHubEntrance("connect");
  const nameId = useId();
  const accountId = useId();
  const detailsId = useId();
  const busy = answer.status !== "idle";
  const issue = name.trim() === "" ? t("common.nameMissing") : hubAppAccessIssue(t, access);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
    // Whoever goes on to Ryco instead is not taken back to the app after all.
    return () => window.clearTimeout(returnTimerRef.current);
  }, []);

  const respond = async (kind: "connect" | "cancel") => {
    if (busy) return;
    setAnswer({ status: kind === "connect" ? "connecting" : "cancelling" });
    setError(null);
    try {
      const redirectUrl =
        kind === "connect"
          ? await hostedHubApi.approveHubAppAuthorization(authorizationId, {
              name: name.trim(),
              ...(asksAccount ? accountLabelChange(account, savedAccount) : {}),
              access,
            })
          : await hostedHubApi.denyHubAppAuthorization(authorizationId);
      const allowed = isAllowedConnectRedirect(redirectUrl) ? redirectUrl : null;
      const height = cardRef.current?.offsetHeight ?? 0;
      // Not where the person stays on the page, and not where opened details made the card
      // taller than the window: the answer starts at its top there.
      setCardHeight(allowed !== null && height < window.innerHeight ? height : null);
      setAnswer({ status: kind === "connect" ? "connected" : "cancelled", redirectUrl: allowed });
      if (allowed === null) return;
      if (kind === "cancel") navigate(allowed);
      else returnTimerRef.current = window.setTimeout(() => navigate(allowed), SUCCESS_PAUSE_MS);
    } catch (cause) {
      setAnswer({ status: "idle" });
      if (await expireHubSessionIfUnauthorized(cause)) return;
      setError(
        t(
          cause instanceof HostedHubApiError && cause.status === 404
            ? "connect.errorEnded"
            : "connect.error",
        ),
      );
    }
  };

  const switchAccount = async () => {
    if (busy) return;
    setAnswer({ status: "switching" });
    // The next account answers the same request.
    holdHubSignInReturn(authorizationId);
    await hostedHubController.signOut();
    setAnswer({ status: "idle" });
  };

  const answered = answer.status === "connected" || answer.status === "cancelled" ? answer : null;

  return (
    <ConnectFrame cardRef={cardRef} minHeight={answered ? cardHeight : null}>
      {/* The same element before and after the answer: the link between the two becomes the check. */}
      <HubEntrance index={0} active={entering}>
        <AppPair brand={client.brand} status={answer.status} />
      </HubEntrance>
      {answered ? (
        <AnsweredState
          connected={answered.status === "connected"}
          appName={identity.name}
          summary={<AccessSummary access={access} nodes={nodes} appName={identity.name} />}
          needsDevice={answered.status === "connected" && !anyDeviceTakesApps(access, nodes)}
          redirectUrl={answered.redirectUrl}
          navigate={navigate}
        />
      ) : (
        <>
          <HubEntrance index={1} active={entering}>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="mt-5 text-balance text-center font-semibold text-xl tracking-tight outline-none"
            >
              {t(existing ? "connect.titleAgain" : "connect.title", { app: identity.name })}
            </h1>
            <IdentityLine identity={identity} />

            {identity.warning ? (
              <Alert variant="warning" role="note" className="mt-5">
                <ShieldAlertIcon aria-hidden />
                <AlertDescription>{identity.warning.text}</AlertDescription>
              </Alert>
            ) : null}
          </HubEntrance>

          <HubEntrance index={2} active={entering}>
            <AccessSummary access={access} nodes={nodes} appName={identity.name} />

            <button
              type="button"
              aria-expanded={showDetails}
              aria-controls={detailsId}
              disabled={busy}
              onClick={() => setShowDetails((shown) => !shown)}
              className="mt-1 flex min-h-10 w-full items-center justify-center gap-1.5 rounded-lg text-muted-foreground text-sm outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring phone:min-h-11"
            >
              {t(showDetails ? "connect.hideDetails" : "connect.showDetails")}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-4 transition-transform duration-(--app-motion-duration-pop)",
                  showDetails && "rotate-180",
                )}
              />
            </button>
            <DisclosureRegion
              open={showDetails}
              className={HUB_DISCLOSURE_CLASS_NAME}
              contentClassName={HUB_DISCLOSURE_CLASS_NAME}
            >
              <div id={detailsId} className="space-y-7 pt-3 pb-4">
                <div>
                  <Label htmlFor={nameId} className="flex">
                    {t("connect.listName")}
                  </Label>
                  <Input
                    id={nameId}
                    className="mt-1.5"
                    value={name}
                    maxLength={HUB_APP_NAME_MAX_CHARS}
                    disabled={busy}
                    autoComplete="off"
                    onChange={(event) => setName(event.currentTarget.value)}
                  />
                </div>
                <HubAppAccessEditor
                  access={access}
                  nodes={nodes}
                  requested={requestedButOff(access, requestedPermissions)}
                  laterPermissions={authorization.laterPermissions}
                  disabled={busy}
                  onChange={setAccess}
                />
              </div>
            </DisclosureRegion>

            <DevicesNotice access={access} nodes={nodes} />
          </HubEntrance>

          <HubEntrance index={3} active={entering}>
            {asksAccount ? (
              <div className="mt-4">
                <HubAppAccountField
                  id={accountId}
                  title={t("connect.accountTitle", { app: identity.name })}
                  appName={identity.name}
                  saved={savedAccount}
                  value={account}
                  hint={t("connect.accountHint", { app: identity.name })}
                  disabled={busy}
                  onChange={setAccount}
                />
              </div>
            ) : null}

            {error ? (
              <Alert variant="error" className="mt-5">
                <TriangleAlertIcon aria-hidden />
                <AlertTitle>{t("connect.errorTitle")}</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}

            <ConnectAs busy={busy} onSwitch={() => void switchAccount()} />

            <div className={ANSWERS_CLASS_NAME}>
              <Button
                variant="outline"
                size="lg"
                className="phone:min-h-11"
                disabled={busy}
                onClick={() => void respond("cancel")}
              >
                {t("common.cancel")}
              </Button>
              <Button
                size="lg"
                className="phone:min-h-11"
                disabled={busy || issue !== null}
                aria-label={answer.status === "connecting" ? t("connect.connecting") : undefined}
                onClick={() => void respond("connect")}
              >
                <PendingLabel pending={answer.status === "connecting"}>
                  {t("connect.connect")}
                </PendingLabel>
              </Button>
            </div>
            <p role="status" className="mt-3 text-center text-muted-foreground text-xs">
              {issue ?? t("connect.changeLater")}
            </p>
          </HubEntrance>
        </>
      )}
    </ConnectFrame>
  );
}

/** The two answers, and after them the two ways on, in the same place. */
const ANSWERS_CLASS_NAME = "mt-4 grid grid-cols-2 gap-2.5";

/** The app and Ryco, and what is between them now. */
function AppPair({
  brand,
  status,
}: {
  readonly brand: HubAppBrand | null;
  readonly status: Answer["status"];
}) {
  const connected = status === "connected";
  const line = cn(
    "h-px w-3 transition-colors duration-(--app-motion-duration-pop)",
    connected ? "bg-success" : "bg-muted-foreground/40",
  );
  return (
    <div className="flex items-center justify-center gap-3" aria-hidden>
      <HubAppIcon brand={brand} size="lg" />
      <span className="flex w-14 items-center justify-center gap-1">
        <span className={line} />
        <span className="flex size-6 shrink-0 items-center justify-center">
          {connected ? (
            <span className="hub-pop flex size-6 items-center justify-center rounded-full bg-success/14 text-success">
              <svg viewBox="0 0 24 24" className="size-4">
                <path
                  d="M5 12.5l4.5 4.5L19 7.5"
                  pathLength={1}
                  className="hub-check-draw fill-none stroke-current"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
          ) : status === "cancelled" ? (
            <UnlinkIcon className="hub-pop size-3.5 text-muted-foreground" />
          ) : (
            <LinkIcon className="size-3.5 text-muted-foreground" />
          )}
        </span>
        <span className={line} />
      </span>
      <span className="flex size-14 items-center justify-center rounded-2xl bg-foreground text-background">
        <RycoLetterMark className="h-7" />
      </span>
    </div>
  );
}

/** Who vouches for the app, and where the answer goes: hosts, never the app's own claims. */
function IdentityLine({ identity }: { readonly identity: ReturnType<typeof hubConnectIdentity> }) {
  const t = useTranslation(hubAppsMessages);
  const { verifiedHost, returnsTo } = identity;
  const sameHost = verifiedHost !== null && verifiedHost === returnsTo;
  const strong = (chunks: string) => (
    <span key="strong" className="text-foreground">
      {chunks}
    </span>
  );
  return (
    <p className="mt-2 flex flex-wrap items-center justify-center gap-x-1.5 text-center text-muted-foreground text-sm">
      {verifiedHost !== null ? (
        <>
          <BadgeCheckIcon aria-hidden className="size-4 text-success" />
          <span>
            {t.rich(sameHost ? "connect.verified" : "connect.verifiedStop", {
              host: verifiedHost,
              strong,
            })}
          </span>
        </>
      ) : null}
      {sameHost ? null : <span>{t.rich("connect.returnsTo", { app: returnsTo, strong })}</span>}
    </p>
  );
}

const SENTENCE_ICONS: Readonly<Record<Exclude<HubAppAccessSentence["id"], "mode">, LucideIcon>> = {
  read: EyeIcon,
  write: PlayIcon,
  queue: ListXIcon,
  commands: SquareTerminalIcon,
  manage: FolderPenIcon,
  devices: MonitorSmartphoneIcon,
};

function AccessSummary({
  access,
  nodes,
  appName,
}: {
  readonly access: HubAppAccess;
  readonly nodes: HubAppAuthorization["nodes"];
  readonly appName: string;
}) {
  const t = useTranslation(hubAppsMessages);
  const sentences = hubAppAccessSentences(t, access, nodes);
  return (
    <div className={cn(HUB_GROUP_CLASS_NAME, "mt-6 px-4 py-4")}>
      <h2 className="text-muted-foreground text-xs">{t("connect.may", { app: appName })}</h2>
      <ul role="list" className="mt-3 space-y-3">
        {sentences.map((sentence) => {
          const Icon =
            sentence.id === "mode"
              ? runtimeModeConfig[access.maxRuntimeMode].icon
              : SENTENCE_ICONS[sentence.id];
          return (
            <li key={sentence.id} className="flex gap-2.5 text-sm leading-snug">
              <Icon
                aria-hidden
                className={cn(
                  "mt-px size-4 shrink-0",
                  sentence.caution ? "text-warning" : "text-muted-foreground",
                )}
              />
              <div className="min-w-0 flex-1">
                <p className={cn(sentence.caution && "text-warning-foreground")}>{sentence.text}</p>
                {sentence.id === "devices" ? <DevicesNow access={access} nodes={nodes} /> : null}
              </div>
            </li>
          );
        })}
      </ul>
      {/* Before Connect, not after: what passes is readable at both ends of it. */}
      <p className="mt-4 border-border/60 border-t pt-3 text-muted-foreground text-xs leading-relaxed">
        {t("connect.readable", { app: appName })}
      </p>
    </div>
  );
}

/**
 * Which of the chosen devices the app reaches as things are. Quiet: "all
 * devices" is the choice, this is only today's truth of it. With none ready the
 * notice below says so instead.
 */
function DevicesNow({
  access,
  nodes,
}: {
  readonly access: HubAppAccess;
  readonly nodes: HubAppAuthorization["nodes"];
}) {
  const t = useTranslation(hubAppsMessages);
  const chosen = nodes.filter((node) => hubAppMayUseNode(access, node.nodeId));
  const labels = (status: HubAppNode["status"]) =>
    chosen.filter((node) => node.status === status).map((node) => node.label);
  const ready = labels("on");
  const offline = labels("offline");
  const outdated = labels("unsupported");
  const off = chosen.filter((node) => node.status === "off");
  if (ready.length === 0) return null;
  const lines = [
    t("connect.readyNow", { devices: listInSentence(t, ready) }),
    offline.length > 0
      ? t("connect.offlineNow", { count: offline.length, devices: listInSentence(t, offline) })
      : null,
    outdated.length > 0 ? t("connect.outdated", { devices: listInSentence(t, outdated) }) : null,
  ].filter((line) => line !== null);
  return (
    <div className="mt-1 text-muted-foreground text-xs leading-relaxed">
      <p>{lines.join(" ")}</p>
      {off.map((node) => (
        <HubAppDeviceSwitch
          key={node.nodeId}
          node={node}
          title={<span className="mb-0.5 block truncate text-foreground">{node.label}</span>}
          className="mt-2"
        />
      ))}
    </div>
  );
}

/**
 * Connecting works without a device that takes apps, but then the app finds
 * nothing to work with. Said here, where it can be fixed, before or after.
 */
function DevicesNotice({
  access,
  nodes,
}: {
  readonly access: HubAppAccess;
  readonly nodes: HubAppAuthorization["nodes"];
}) {
  const t = useTranslation(hubAppsMessages);
  // Once one is on, the summary above names it.
  if (anyDeviceTakesApps(access, nodes)) return null;
  const reachable = nodes.filter((node) => hubAppMayUseNode(access, node.nodeId));
  return (
    <div className={cn(HUB_GROUP_CLASS_NAME, "mt-3 px-4 py-3.5")}>
      <p className="flex items-center gap-2.5 font-medium text-sm">
        <TriangleAlertIcon aria-hidden className="size-4 shrink-0 text-warning" />
        {t("connect.noDeviceTitle")}
      </p>
      <p className="mt-1 text-muted-foreground text-xs leading-relaxed">
        {t(nodes.length === 0 ? "connect.noDeviceAtAll" : "connect.noDevice")}
      </p>
      {reachable.length > 0 ? (
        <ul role="list" className="mt-3 space-y-2">
          {reachable.map((node) => (
            <li key={node.nodeId}>
              <HubAppDeviceSwitch
                node={node}
                title={<span className="block truncate text-sm">{node.label}</span>}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ConnectAs({
  busy,
  onSwitch,
}: {
  readonly busy: boolean;
  /** Left out once the answer is given: it was given as this account. */
  readonly onSwitch?: () => void;
}) {
  const t = useTranslation(hubAppsMessages);
  const account = useAccountIdentity();
  useEffect(() => {
    void refreshAccountProfile();
  }, []);
  return (
    <div className="mt-5 flex min-h-12 items-center gap-2.5 border-border/60 border-t pt-4 text-sm phone:min-h-15">
      <HubAvatar initial={account.initial} />
      <p className="min-w-0 flex-1 truncate">
        {t.rich("connect.signedInAs", {
          account: account.handle,
          label: (chunks) => (
            <span key="label" className="text-muted-foreground">
              {chunks}
            </span>
          ),
          strong: (chunks) => (
            <span key="strong" className="font-medium">
              {chunks}
            </span>
          ),
        })}
      </p>
      {onSwitch ? (
        <Button
          variant="ghost"
          size="sm"
          className="-mr-2.5 text-muted-foreground phone:min-h-11"
          disabled={busy}
          onClick={onSwitch}
        >
          {t("connect.notYou")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * After the answer, in the same card: what was granted stays where it was read,
 * and the ways on stand where the answers stood.
 */
function AnsweredState({
  connected,
  appName,
  summary,
  needsDevice,
  redirectUrl,
  navigate,
}: {
  readonly connected: boolean;
  readonly appName: string;
  readonly summary: ReactNode;
  readonly needsDevice: boolean;
  readonly redirectUrl: string | null;
  readonly navigate: (redirectUrl: string) => void;
}) {
  const t = useTranslation(hubAppsMessages);
  return (
    <>
      <div role="status" className="hub-answer text-center">
        <h1 className="mt-5 text-balance font-semibold text-xl tracking-tight">
          {connected ? t("connect.done", { app: appName }) : t("connect.cancelled")}
        </h1>
        <p className="mx-auto mt-2 max-w-sm text-muted-foreground text-sm">
          {redirectUrl === null
            ? t("connect.redirectRefused")
            : t(connected ? "connect.takingBack" : "connect.goingBack", { app: appName })}
        </p>
        {needsDevice ? (
          <p className="mx-auto mt-3 max-w-sm text-muted-foreground text-xs leading-relaxed">
            {t("connect.turnOnFirst")}
          </p>
        ) : null}
      </div>
      {connected ? summary : null}
      <div className="mt-auto">
        <ConnectAs busy />
        {/* The buttons stay as they were; only what they say changes. */}
        <div className={cn(ANSWERS_CLASS_NAME, redirectUrl === null && "grid-cols-1")}>
          <Button size="lg" variant="outline" className="phone:min-h-11" onClick={openHostedHome}>
            <span className="hub-answer">{t("connect.openRyco")}</span>
          </Button>
          {redirectUrl !== null ? (
            <Button
              size="lg"
              className="min-w-0 phone:min-h-11"
              onClick={() => navigate(redirectUrl)}
            >
              <span className="hub-answer truncate">{t("connect.backTo", { app: appName })}</span>
            </Button>
          ) : null}
        </div>
        <p className="mt-3 text-center text-muted-foreground text-xs">
          {t(connected ? "connect.changeLater" : "connect.nothingConnected")}
        </p>
      </div>
    </>
  );
}
