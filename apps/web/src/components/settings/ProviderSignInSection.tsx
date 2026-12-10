import { settingsProvidersMessages } from "@ryco/client-runtime/i18n/messages/settingsProviders";
import {
  type EnvironmentId,
  type ProviderInstanceId,
  type ProviderSignInState,
  type ServerProvider,
  WS_METHODS,
} from "@ryco/contracts";
import { isUnknownUnionMember } from "@ryco/contracts/base-schemas";
import {
  describeProviderSignIn,
  formatProviderSignInCountdown,
  getProviderSignInController,
  isProviderSignInPageUrl,
  isProviderSignInRunning,
  isProviderSignInTerminalWaiting,
  PROVIDER_SIGN_IN_FORBIDDEN,
  providerSignInOutcome,
  type ProviderSignInApi,
  type ProviderSignInController,
} from "@ryco/client-runtime/state/providerSignIn";
import { providerNeedsSignIn } from "@ryco/shared/providerSignIn";
import { CheckIcon, CopyIcon, ExternalLinkIcon, LoaderIcon, LogInIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useTranslation } from "../../i18n";
import {
  readEnvironmentConnection,
  subscribeEnvironmentConnections,
} from "../../environments/runtime";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { hostedCapabilityCopy } from "../../hostedHub/switchTarget";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { readLocalApi } from "../../localApi";
import {
  preloadableLazy,
  useLazyComponentReady,
  usePreloadWhenIdle,
} from "../../lib/preloadableLazy";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { notifySurfaceLoadFailure } from "../ui/surfaceLoadFailure";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { RedactedEmail } from "./RedactedSensitiveText";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";

export interface ProviderSignInSectionProps {
  /** The node the instance runs on; `null` is this app's primary node. */
  readonly environmentId: EnvironmentId | null;
  readonly nodeLabel: string;
  /** Whether the app holds a connection to the node now. */
  readonly connected: boolean;
  /** Whether this session may change the node's providers (a settings target's role). */
  readonly canManage?: boolean;
  readonly instanceId: ProviderInstanceId;
  /** The instance's own enabled flag, which a toggle changes before the node re-probes. */
  readonly instanceEnabled: boolean;
  readonly displayName: string;
  readonly provider: ServerProvider | undefined;
  /**
   * `inline` drops the card's rule and padding and names the instance in its heading, for a
   * surface that frames the section itself.
   */
  readonly variant?: "card" | "inline";
  /** Every state the node reports, e.g. to close a surface once its sign-in succeeded. */
  readonly onStateChange?: (state: ProviderSignInState) => void;
}

const readNoApi = () => null;

// Loads with the first terminal sign-in: xterm stays out of the settings and setup chunks.
const ProviderSignInTerminal = preloadableLazy(() =>
  import("./ProviderSignInTerminal").then((module) => module.ProviderSignInTerminal),
);

/** The sign-in methods of the app's connection to the node, following reconnects. */
function useConnectionSignInApi(environmentId: EnvironmentId | null): ProviderSignInApi | null {
  const read =
    environmentId === null
      ? readNoApi
      : () => readEnvironmentConnection(environmentId)?.client.providerSignIn ?? null;
  return useSyncExternalStore(subscribeEnvironmentConnections, read, read);
}

function Countdown({ expiresAt }: { readonly expiresAt: string | null }) {
  const t = useTranslation(settingsProvidersMessages);
  const nowMs = useRelativeTimeTick(1_000);
  const remaining = formatProviderSignInCountdown(expiresAt, nowMs);
  if (remaining === null) return null;
  return (
    <span className="text-muted-foreground">
      {t.rich("signIn.expires", {
        time: (
          <span key="time" className="font-mono tabular-nums">
            {remaining}
          </span>
        ),
      })}
    </span>
  );
}

function DeviceCode({
  verificationUrl,
  userCode,
}: {
  readonly verificationUrl: string;
  readonly userCode: string;
}) {
  const t = useTranslation(settingsProvidersMessages);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("signIn.copyFailed"),
          description: error.message,
        }),
      );
    },
  });
  const opensHere = isProviderSignInPageUrl(verificationUrl);
  return (
    <div className="space-y-2">
      <p>
        {t.rich("signIn.deviceCode", {
          url: (
            <span key="url" className="select-all break-all font-mono text-foreground">
              {verificationUrl}
            </span>
          ),
        })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code
          aria-label={t("signIn.codeLabel")}
          className="select-all rounded-md border border-border/70 bg-muted/40 px-2 py-1 font-mono text-base tracking-widest text-foreground"
        >
          {userCode}
        </code>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => copyToClipboard(userCode, undefined)}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
          {isCopied ? t("signIn.copied") : t("signIn.copy")}
        </Button>
        {opensHere ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => {
              void readLocalApi()
                ?.shell.openExternal(verificationUrl)
                .catch(() => {
                  toastManager.add(
                    stackedThreadToast({
                      type: "error",
                      title: t("signIn.openFailed"),
                      description: t("signIn.openFailedDescription"),
                    }),
                  );
                });
            }}
          >
            <ExternalLinkIcon />
            {t("signIn.openPage")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Signs a provider instance in on its node: the node runs the provider's own login, and this
 * shows what to do with it (a device code for Codex). Shown while the instance reports no
 * sign-in, and for as long as the node shows a flow this followed. The flow is the node's, so
 * closing this or the app does not end it.
 */
export function ProviderSignInSection({
  environmentId,
  nodeLabel,
  connected,
  canManage = true,
  instanceId,
  instanceEnabled,
  displayName,
  provider,
  variant = "card",
  onStateChange,
}: ProviderSignInSectionProps) {
  const t = useTranslation(settingsProvidersMessages);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const nodeEnvironmentId = environmentId ?? primaryEnvironmentId;
  const capability = useHostedRpcCapability(WS_METHODS.providerSignInStart, environmentId);
  const blockedReason = capability.allowed
    ? null
    : (hostedCapabilityCopy(capability, nodeLabel) ?? PROVIDER_SIGN_IN_FORBIDDEN);
  const api = useConnectionSignInApi(nodeEnvironmentId);
  const controller: ProviderSignInController | null =
    nodeEnvironmentId === null ? null : getProviderSignInController(nodeEnvironmentId, instanceId);

  const needsSignIn = provider !== undefined && providerNeedsSignIn(provider);
  // Followed from the first time the instance needs a sign-in, so a success stays visible.
  const [engaged, setEngaged] = useState(needsSignIn);
  if (needsSignIn && !engaged) setEngaged(true);
  const follows = engaged && capability.allowed && connected && canManage && api !== null;

  useEffect(() => {
    if (!follows || controller === null || api === null) return;
    return controller.attach(api);
  }, [api, controller, follows]);

  const snapshot = useSyncExternalStore(
    controller?.subscribe ?? subscribeToNothing,
    controller?.getSnapshot ?? readNothing,
    controller?.getSnapshot ?? readNothing,
  );
  const state = follows ? (snapshot?.state ?? null) : null;
  const running = isProviderSignInRunning(state);

  // A terminal flow keeps its terminal from the start, and after a failure while it shows why.
  const hasOutput = useSyncExternalStore(
    controller?.onOutput ?? subscribeToNothing,
    controller === null ? readNoOutput : () => controller.output() !== "",
    readNoOutput,
  );
  const terminalFlowId =
    state?.method === "terminal" &&
    state.flowId !== null &&
    (running || (state.phase === "failed" && hasOutput))
      ? state.flowId
      : null;
  const terminalReady = useLazyComponentReady(ProviderSignInTerminal, terminalFlowId !== null, {
    onLoadError: (loadError, retry) =>
      notifySurfaceLoadFailure("sign-in terminal", loadError, retry),
  });
  usePreloadWhenIdle(
    ProviderSignInTerminal,
    state?.phase === "idle" && state.method === "terminal",
  );

  const reported = useRef(onStateChange);
  useLayoutEffect(() => {
    reported.current = onStateChange;
  });
  useEffect(() => {
    if (state !== null) reported.current?.(state);
  }, [state]);

  const shown = needsSignIn || (state !== null && state.phase !== "idle");
  if (!engaged || !shown) return null;

  const {
    pending,
    unavailable,
    followFailed,
    canRetryFollow,
    canStart,
    canCancel,
    startLabel,
    error,
  } = describeProviderSignIn({
    snapshot,
    state,
    nodeLabel,
    blockedReason,
    connected: connected && api !== null,
    canManage,
    instanceEnabled,
  });
  const interaction = state?.phase === "waiting" ? state.interaction : null;

  return (
    <section
      aria-label={t("signIn.sectionLabel", { name: displayName })}
      className={cn(
        "phone:hidden space-y-2 text-xs",
        variant === "card" && "border-t border-border/60 px-4 py-3 sm:px-5",
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <strong>
          {variant === "inline"
            ? t("signIn.sectionLabel", { name: displayName })
            : t("signIn.heading")}
        </strong>
        {running ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!canCancel}
            onClick={() => void controller?.cancel()}
          >
            {t("signIn.cancel")}
          </Button>
        ) : state?.phase !== "succeeded" ? (
          <Button
            type="button"
            size="xs"
            variant={state?.phase === "idle" ? "default" : "outline"}
            disabled={!canStart && !canRetryFollow}
            onClick={() => {
              if (canRetryFollow) controller?.retryFollowing();
              else void controller?.start();
            }}
          >
            {pending === "start" ? <LoaderIcon className="animate-spin" /> : <LogInIcon />}
            {startLabel}
          </Button>
        ) : null}
      </div>

      {unavailable !== null ? (
        <p className="text-muted-foreground">{unavailable}</p>
      ) : followFailed ? null : state === null ? (
        <p className="text-muted-foreground" role="status">
          {t("signIn.checking", { node: nodeLabel })}
        </p>
      ) : state.phase === "idle" ? (
        state.method === null ? (
          <p className="text-muted-foreground">
            {state.unavailableReason ?? t("signIn.notAvailable")}
          </p>
        ) : (
          <p className="text-muted-foreground">
            {snapshot?.interrupted ? `${t("signIn.interrupted")} ` : null}
            {state.method === "terminal"
              ? t("signIn.runsTerminal", { name: displayName, node: nodeLabel })
              : t("signIn.runsBrowser", { name: displayName, node: nodeLabel })}
          </p>
        )
      ) : state.phase === "starting" ? (
        <p className="flex items-center gap-1.5 text-muted-foreground" role="status">
          <LoaderIcon className="size-3 animate-spin" />
          {t("signIn.starting", { node: nodeLabel })}
        </p>
      ) : state.phase === "waiting" ? (
        // No live region: the countdown would be announced every second.
        <div className="space-y-2">
          {interaction !== null &&
          !isUnknownUnionMember(interaction) &&
          interaction.type === "deviceCode" ? (
            <DeviceCode
              verificationUrl={interaction.verificationUrl}
              userCode={interaction.userCode}
            />
          ) : isProviderSignInTerminalWaiting(state) ? (
            <p className="text-muted-foreground">
              {t("signIn.answerTerminal", { name: displayName })}
            </p>
          ) : (
            <p className="text-muted-foreground">{t("signIn.needsNewerApp")}</p>
          )}
          <Countdown expiresAt={state.expiresAt} />
        </div>
      ) : state.phase === "verifying" ? (
        <p className="flex items-center gap-1.5 text-muted-foreground" role="status">
          <LoaderIcon className="size-3 animate-spin" />
          {t("signIn.verifying")}
        </p>
      ) : state.phase === "succeeded" ? (
        // Not the node's message: it names the account, which stays blurred until clicked.
        <p role="status">
          {provider?.auth.email
            ? t.rich("signIn.signedInAs", {
                account: <RedactedEmail key="account" email={provider.auth.email} />,
              })
            : provider?.auth.label
              ? t("signIn.signedInAsLabel", { account: provider.auth.label })
              : t("signIn.signedIn")}
        </p>
      ) : (
        <p role="status">{providerSignInOutcome(state)}</p>
      )}

      {terminalFlowId !== null && controller !== null ? (
        <div
          key={terminalFlowId}
          role="group"
          aria-label={t("signIn.terminalLabel", { name: displayName })}
          className="h-64 overflow-hidden rounded-md border border-border/70 bg-background p-2"
        >
          {terminalReady ? (
            <ProviderSignInTerminal
              controller={controller}
              interactive={isProviderSignInTerminalWaiting(state)}
            />
          ) : (
            <LoaderIcon className="size-3 animate-spin text-muted-foreground" />
          )}
        </div>
      ) : null}

      {error ? (
        <p className="text-destructive-foreground" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

const subscribeToNothing = () => () => undefined;
const readNothing = () => null;
const readNoOutput = () => false;
