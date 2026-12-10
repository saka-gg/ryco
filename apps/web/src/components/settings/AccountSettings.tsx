// Hosted account settings: passkeys, two-factor, password, email, and recovery
// codes, driven entirely by `hostedHubController` and the two runtime stores.
//
// Three rules shape this file, and none of them is cosmetic:
//
//   1. **Step-up is discovered, never assumed.** Nothing here can tell whether
//      the current session was minted from a passkey or from a fallback
//      credential — neither the client session nor the Hub says. So an action is
//      attempted, and a TOTP field appears only after the Hub has refused it
//      with the step-up gate. A field rendered up front would be a guess, and a
//      wrong one for every passkey session.
//   2. **Secret material is transient, but it is the user who ends it.** Recovery
//      codes and the TOTP enrolment secret live in one in-memory runtime slot
//      each. This surface renders them, never copies them into its own state,
//      never puts them in a URL or a log, and drops them when the user says so.
//      It does **not** drop them on teardown: this panel is unmounted by a node
//      switch, a dialog close, and a tier flip, none of which is the user
//      deciding they have saved a secret that by then is the only one that
//      works.
//   3. **A fallback is never dressed up as a passkey.** Password, recovery code,
//      and emailed link are the weaker ways in, and the copy says so.

import {
  CheckIcon,
  CopyIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  MailIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import {
  pendingEmailVerification,
  type HostedAccountOutcome,
  type HostedAccountSecurity,
  type HostedAccountStepUp,
  type HostedExternalIdentity,
  type HostedHubPasskey,
  type HostedPendingEmailVerification,
} from "@ryco/client-runtime/authorization";
import { settingsAccountMessages } from "@ryco/client-runtime/i18n/messages/settingsAccount";

import { useTranslation } from "../../i18n";
import { type LocaleFormatters, useLocaleFormatters } from "../../i18n/formatters";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  hostedHubController,
  useHostedAccountStore,
  useHostedHubStore,
} from "../../hostedHub/state";
import { hostedHubApi, HostedHubApiError } from "../../hostedHub/api";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input, TOUCH_INPUT_CLASS_NAME } from "../ui/input";
import { Label } from "../ui/label";
import { QRCodeSvg } from "../ui/qr-code";
import { GitHubIcon } from "../Icons";
import { Spinner } from "../ui/spinner";
import {
  accountPosture,
  activePasskeys,
  emailIssue,
  EMAIL_MAX_LENGTH,
  emailCodeRefusalMessage,
  inlineErrorMessage,
  isPasskeyRevoked,
  isPasskeySessionRequired,
  isStepUpRefusal,
  formatRecoveryCodesForClipboard,
  normalizePasskeyLabel,
  normalizeTotpCode,
  orderPasskeys,
  passkeyBackupSummary,
  passkeyDisplayLabel,
  passwordIssue,
  PASSWORD_MAX_LENGTH,
  isSubmittableTotpCode,
  shouldRetryStepUp,
  stepUpDescription,
  syncedPasskeyCount,
  stepUpTitle,
  stepUpUnresolvedMessage,
  TOTP_CODE_MAX_LENGTH,
  type AccountStepUpAction,
} from "./AccountSettings.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import {
  beginGitHubAuthorization,
  externalIdentityPendingErrorMessage,
  githubProviderPolicy,
} from "../hostedHub/ExternalIdentityWeb.logic";
import { AccountE2eeDevices } from "./AccountE2eeDevices";
import { ProfileSection, SessionsSection } from "./AccountProfileSections";

function formatEpoch(value: number | null, formatters: LocaleFormatters): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  return formatters.date(value, "dateTime");
}

/**
 * What a caller wants done with the outcome of one account action.
 *
 * `onCommitted` fires on exactly one of the paths that can succeed — the first
 * attempt, or the retry that carried a code — so a caller's cleanup cannot be
 * skipped just because the session turned out to need a step-up.
 */
interface AccountActionOptions {
  /** Cleanup for the one path where the action committed. */
  readonly onCommitted?: () => void;
  /**
   * Cleanup for an attempt the user walked away from, or that this surface gave
   * up on: a cancelled step-up, a dismissed form, a request aborted because it
   * was never going to answer, a step-up prompt abandoned because it could not
   * succeed. A caller holding secret material must drop it here — an attempt
   * that ended is not a reason to keep the user's typed password in a React
   * state.
   */
  readonly onAbandoned?: () => void;
}

/** An account action as this surface calls it: step-up in, outcome out. */
type AccountActionThunk = (input: HostedAccountStepUp) => Promise<HostedAccountOutcome>;

/**
 * A step-up the Hub asked for: the action's identity (for the prompt copy), the
 * caller's own thunk re-run verbatim with the code the user supplies, and the
 * caller's cleanups.
 *
 * Re-running the caller's thunk rather than reconstructing the request keeps the
 * retry identical to the attempt. It does **not** keep the user's secret out of
 * this state, and nothing here should claim otherwise: the thunk is a closure
 * over whatever the caller captured, the typed password included. So the
 * closure is released the moment the step-up ends, and `onAbandoned` gives the
 * caller the same chance to release its own copy.
 */
interface PendingStepUp {
  readonly action: AccountStepUpAction;
  readonly run: AccountActionThunk;
  readonly options: AccountActionOptions | undefined;
  /**
   * Whether the step-up code was the Hub's answer or this client's guess.
   *
   * `step_up_required` is synthesised from a bare `forbidden`, so the prompt
   * must not assert what the Hub did not say. Carried on the refusal that
   * opened the prompt rather than re-read from the store, which a concurrent
   * action can overwrite.
   */
  readonly inferred: boolean;
}

/**
 * Run an account action, and escalate to a step-up prompt if the refusal says
 * the session needs one.
 *
 * The runtime resolves a discriminated outcome, so what happened is read off the
 * value this surface is already holding. It is deliberately not re-read from
 * `hostedAccountStore` after the await: that read is racy (a concurrent action
 * or the post-commit confirming refresh writes the same slot) and ambiguous (a
 * cancelled action leaves no error behind, so "no error" is not success).
 */
function useAccountAction() {
  const [stepUp, setStepUp] = useState<PendingStepUp | null>(null);
  const [stepUpRefusals, setStepUpRefusals] = useState(0);
  const [stepUpCode, setStepUpCode] = useState("");
  /**
   * Set when a step-up prompt was abandoned because it could not succeed — an
   * inferred `step_up_required` refused to its limit. The refusal message on the
   * store still says "enter a code", which by then is the one thing known not to
   * be the whole story, so the surface says something honest instead.
   */
  const [stepUpUnresolved, setStepUpUnresolved] = useState(false);
  /**
   * Which attempt this surface is waiting on.
   *
   * The outcome now tells this hook whether an attempt committed, so a stale
   * continuation can no longer be mistaken for a success. What it can still do
   * is re-open a prompt, or clear a form, for an attempt the user already walked
   * away from. Bumping this on every start and every abandonment makes such a
   * continuation identifiable, and inert.
   */
  const attemptRef = useRef(0);

  const clearStepUp = useCallback(() => {
    setStepUp(null);
    setStepUpRefusals(0);
    setStepUpCode("");
  }, []);

  /**
   * Abandon whatever is in flight.
   *
   * A platform passkey sheet the user walks away from never returns and never
   * rejects, and a request can hang for as long as the network lets it. Without
   * an abort the surface stays busy for the life of the session behind a modal
   * whose every exit is disabled — only a reload gets out. This aborts the
   * runtime's operation, drops the pending step-up along with the closure it
   * holds over the caller's secret, and tells the caller to drop its own.
   */
  const cancel = useCallback(() => {
    attemptRef.current += 1;
    hostedHubController.cancelAccountAction();
    stepUp?.options?.onAbandoned?.();
    setStepUpUnresolved(false);
    clearStepUp();
  }, [clearStepUp, stepUp]);

  const run = useCallback(
    async (
      action: AccountStepUpAction,
      thunk: AccountActionThunk,
      options?: AccountActionOptions,
    ): Promise<void> => {
      const attempt = (attemptRef.current += 1);
      setStepUpUnresolved(false);
      const outcome = await thunk({});
      if (attemptRef.current !== attempt) return;
      if (isStepUpRefusal(outcome)) {
        setStepUpCode("");
        setStepUpRefusals(0);
        setStepUp({
          action,
          run: thunk,
          options,
          inferred: outcome.inferredErrorCode === true,
        });
        return;
      }
      if (outcome.status === "committed") options?.onCommitted?.();
    },
    [],
  );

  const submitStepUp = useCallback(async () => {
    if (!stepUp) return;
    const totpCode = normalizeTotpCode(stepUpCode);
    if (totpCode.length === 0) return;
    const attempt = (attemptRef.current += 1);
    const outcome = await stepUp.run({ totpCode });
    if (attemptRef.current !== attempt) return;
    if (isStepUpRefusal(outcome)) {
      const refusals = stepUpRefusals + 1;
      if (shouldRetryStepUp(outcome, refusals)) {
        setStepUpRefusals(refusals);
        setStepUpCode("");
        return;
      }
      // The code was synthesised from a bare `forbidden` and has been refused to
      // the limit, so this prompt is as likely to be answering the wrong
      // question as the right one. Stop asking, release the caller's secret, and
      // let the surface say what is actually known.
      setStepUpUnresolved(true);
      stepUp.options?.onAbandoned?.();
      clearStepUp();
      return;
    }
    if (outcome.status === "committed") stepUp.options?.onCommitted?.();
    clearStepUp();
  }, [clearStepUp, stepUp, stepUpCode, stepUpRefusals]);

  return {
    run,
    cancel,
    stepUp,
    stepUpAttempts: stepUpRefusals,
    stepUpCode,
    stepUpUnresolved,
    setStepUpCode,
    submitStepUp,
  };
}

/**
 * Declare that this surface is displaying the one-time recovery codes, for as
 * long as it is mounted. That is the whole of this surface's involvement in the
 * lifetime of the two secrets it renders.
 *
 * The lease is load-bearing rather than defensive: the runtime publishes rotated
 * codes only if a lease was live when the rotation was asked for, so without
 * this line every rotation from here would rotate the user's codes server-side
 * and then come back `displayed: false` with nothing to show. It also keeps
 * `HostedHubRoot`'s full-screen takeover out of the way while this surface is
 * the one showing them.
 *
 * **The release destroys nothing, and nothing else here does either.** This
 * cleanup used to end in `dismissRecoveryCodes()` and `dismissTotpEnrollment()`,
 * which made every involuntary teardown destroy a secret the Hub had already
 * made authoritative — and this panel is torn down for reasons that are not the
 * user's: `clearWebHostedNodeScopedState` calls `closeSettings()` on every
 * hosted node deactivate, suspend, and switch, and `SettingsSurfaceMount`
 * remounts it at a new position whenever the presentation tier flips. Both left
 * the account holding recovery codes nobody had ever seen. The codes and the
 * enrolment secret now go away on an explicit acknowledgement (the buttons
 * below) or with the account, and on nothing else.
 */
function useRecoveryCodeDisplayLease(displaying: boolean): void {
  // Only a panel that renders the recovery-code section may hold the lease: a
  // lease held by a page that cannot show the codes would suppress the
  // full-screen takeover and leave them displayed nowhere.
  useEffect(
    () => (displaying ? hostedHubController.leaseRecoveryCodeDisplay() : undefined),
    [displaying],
  );
}

/**
 * A form that wraps a dialog's header, panel and footer.
 *
 * The popup is a height-capped flex column. A plain `<form>` between it and the
 * panel breaks that chain: the panel can no longer shrink and scroll, so on a
 * short viewport the footer is pushed outside the popup and cannot be reached.
 */
const DIALOG_FORM_CLASS_NAME = "flex min-h-0 flex-1 flex-col";

/** A busy control: the label with a spinner while this action is the live one. */
function ActionLabel({ busy, children }: { readonly busy: boolean; readonly children: ReactNode }) {
  return busy ? (
    <>
      <Spinner className="size-3.5" />
      {children}
    </>
  ) : (
    <>{children}</>
  );
}

/**
 * Which part of the account this panel shows.
 *
 * The Hub website gives each group a page of its own — who you are, how you
 * sign in, where you are signed in — while a surface with one account screen
 * (`"all"`) shows them in that order on one page. The alerts, the step-up prompt
 * and the action fence are shared, so a group is a filter over one panel rather
 * than three panels with three copies of that state.
 */
export type AccountSettingsGroup = "all" | "profile" | "security" | "devices";

export function AccountSettingsPanel({ group = "all" }: { readonly group?: AccountSettingsGroup }) {
  const t = useTranslation(settingsAccountMessages);
  const accountStatus = useHostedHubStore((state) => state.accountStatus);
  const shows = (candidate: Exclude<AccountSettingsGroup, "all">) =>
    group === "all" || group === candidate;
  // Lifted out of `PasskeysSection` so the posture alert's "Add passkey" opens
  // the same dialog the section owns — one dialog, one piece of state.
  const [addPasskeyOpen, setAddPasskeyOpen] = useState(false);
  const passkeys = useHostedAccountStore((state) => state.passkeys);
  const passkeysStatus = useHostedAccountStore((state) => state.passkeysStatus);
  const security = useHostedAccountStore((state) => state.security);
  const securityStatus = useHostedAccountStore((state) => state.securityStatus);
  const accountEmail = useHostedAccountStore((state) => state.accountEmail ?? null);
  const externalIdentityConfiguration = useHostedAccountStore(
    (state) => state.externalIdentityConfiguration,
  );
  const actionStatus = useHostedAccountStore((state) => state.actionStatus);
  const errorMessage = useHostedAccountStore((state) => state.errorMessage);
  const errorCode = useHostedAccountStore((state) => state.errorCode ?? null);
  const errorAction = useHostedAccountStore((state) => state.errorAction ?? null);
  const recoveryCodes = useHostedHubStore((state) => state.recoveryCodes);
  const totpEnrollment = useHostedHubStore((state) => state.totpEnrollment ?? null);
  const [externalIdentityPending, setExternalIdentityPending] = useState(false);
  const [externalIdentityError, setExternalIdentityError] = useState<string | null>(null);
  const pendingExternalIdentityChecked = useRef(false);

  const action = useAccountAction();
  const runAccountAction = action.run;
  useRecoveryCodeDisplayLease(shows("security"));
  const busy = actionStatus !== "idle";
  const githubPolicy = githubProviderPolicy(externalIdentityConfiguration);
  const githubIdentity =
    security?.externalIdentities.find((identity) => identity.provider === "github") ?? null;

  const startGitHubConnection = async () => {
    if (externalIdentityPending) return;
    setExternalIdentityPending(true);
    setExternalIdentityError(null);
    try {
      await beginGitHubAuthorization({
        intent: "link",
        returnTo: "/account/security",
        start: (request) => hostedHubApi.startExternalIdentityAuthorization(request),
        navigate: (authorizationUrl) => window.location.assign(authorizationUrl),
      });
    } catch (cause) {
      setExternalIdentityError(
        cause instanceof HostedHubApiError ? cause.message : t("panel.githubUnavailable"),
      );
      setExternalIdentityPending(false);
    }
  };

  useEffect(() => {
    void hostedHubController.refreshPasskeys();
    void hostedHubController.refreshAccountSecurity();
    void hostedHubController.refreshExternalIdentityConfiguration();
  }, []);

  useEffect(() => {
    if (accountStatus !== "authenticated" || pendingExternalIdentityChecked.current) return;
    pendingExternalIdentityChecked.current = true;
    const operation = new AbortController();
    void hostedHubApi
      .getPendingExternalIdentity(operation.signal)
      .then((pending) => {
        if (pending.status === "link") {
          return runAccountAction("connect-github", (stepUp) =>
            hostedHubController.finishBrowserExternalIdentityConnection("github", stepUp),
          );
        }
        if (pending.status === "error") {
          setExternalIdentityError(externalIdentityPendingErrorMessage(pending.code));
        }
        return undefined;
      })
      .catch(() => undefined);
    return () => operation.abort();
  }, [accountStatus, runAccountAction]);

  if (accountStatus !== "authenticated") {
    return (
      <SettingsPageContainer>
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>{t("panel.signedOut.title")}</AlertTitle>
          <AlertDescription>{t("panel.signedOut.description")}</AlertDescription>
        </Alert>
      </SettingsPageContainer>
    );
  }

  // An abandoned step-up outranks the store's own message: the store still says
  // "enter a code", and by then that is the claim this surface has stopped
  // believing.
  const inlineError = action.stepUpUnresolved
    ? stepUpUnresolvedMessage(t)
    : inlineErrorMessage(errorMessage, errorCode, action.stepUp !== null, errorAction);
  const passkeySessionGate = !action.stepUpUnresolved && isPasskeySessionRequired(errorCode);
  const posture = accountPosture(passkeys, passkeysStatus, t);

  // The page descends by strength: passkey, second factor, last-resort
  // recovery, then the weak ways in. Recovery codes sit *above* the fallbacks
  // because they are the thing a user has to act on early, before losing a
  // device — under two write-only forms, one of which cannot deliver anything,
  // they were the least likely row on the page to be read.
  return (
    <SettingsPageContainer>
      {inlineError ? (
        <Alert variant={passkeySessionGate ? "info" : "error"} aria-live="polite">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>
            {passkeySessionGate ? t("panel.error.passkeyNeeded") : t("panel.error.failed")}
          </AlertTitle>
          <AlertDescription>{inlineError}</AlertDescription>
        </Alert>
      ) : null}

      {externalIdentityError ? (
        <Alert variant="warning" aria-live="polite">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>{t("panel.githubIncomplete")}</AlertTitle>
          <AlertDescription>{externalIdentityError}</AlertDescription>
        </Alert>
      ) : null}

      {security === null && securityStatus !== "stale" ? (
        <Alert variant="info" aria-live="polite">
          <ShieldCheckIcon aria-hidden />
          <AlertTitle>{t("panel.checking.title")}</AlertTitle>
          <AlertDescription>{t("panel.checking.description")}</AlertDescription>
        </Alert>
      ) : null}

      {securityStatus === "stale" ? (
        <Alert variant="warning" aria-live="polite">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>
            {security === null ? t("panel.stale.unavailable") : t("panel.stale.outdated")}
          </AlertTitle>
          <AlertDescription>
            {security === null
              ? t("panel.stale.unavailableDescription")
              : t("panel.stale.outdatedDescription")}
          </AlertDescription>
          <AlertAction>
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void hostedHubController.refreshAccountSecurity({ force: true })}
            >
              {t("panel.retry")}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {shows("profile") ? (
        <>
          <ProfileSection />
          <EmailSection
            busy={busy}
            actionStatus={actionStatus}
            email={security === null ? undefined : security.email}
            pendingKnown={accountEmail !== null}
            pending={pendingEmailVerification(accountEmail, Date.now())}
            deliveryConfigured={security?.emailDeliveryConfigured}
            run={action.run}
          />
        </>
      ) : null}

      {shows("security") ? (
        <>
          {posture ? (
            <Alert variant={posture.variant} aria-live="polite">
              <KeyRoundIcon aria-hidden />
              <AlertTitle>{posture.title}</AlertTitle>
              <AlertDescription>{posture.description}</AlertDescription>
              <AlertAction>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setAddPasskeyOpen(true)}
                >
                  {posture.actionLabel}
                </Button>
              </AlertAction>
            </Alert>
          ) : null}

          <PasskeysSection
            passkeys={passkeys}
            loading={passkeysStatus === "loading"}
            stale={passkeysStatus === "stale"}
            busy={busy}
            actionStatus={actionStatus}
            addOpen={addPasskeyOpen}
            setAddOpen={setAddPasskeyOpen}
            run={action.run}
            cancel={action.cancel}
          />

          <PasswordSection
            busy={busy}
            actionStatus={actionStatus}
            security={security}
            run={action.run}
            cancel={action.cancel}
          />

          <TwoFactorSection
            busy={busy}
            actionStatus={actionStatus}
            enrollment={totpEnrollment}
            enrolled={security?.totpEnrolled ?? null}
            run={action.run}
          />

          <RecoveryCodesSection
            busy={busy}
            actionStatus={actionStatus}
            recoveryCodes={recoveryCodes}
            run={action.run}
          />

          {githubIdentity || githubPolicy?.link ? (
            <ExternalIdentitySection
              identity={githubIdentity}
              actionsAvailable={githubPolicy?.link === true}
              busy={busy || externalIdentityPending}
              actionStatus={actionStatus}
              onConnect={() => void startGitHubConnection()}
              run={runAccountAction}
            />
          ) : null}
        </>
      ) : null}

      {shows("devices") ? (
        <>
          <SessionsSection />
          <AccountE2eeDevices />
        </>
      ) : null}

      {shows("profile") ? (
        <DeleteAccountSection busy={busy} actionStatus={actionStatus} run={action.run} />
      ) : null}

      <StepUpDialog
        pending={action.stepUp}
        attempts={action.stepUpAttempts}
        code={action.stepUpCode}
        onCodeChange={action.setStepUpCode}
        onSubmit={action.submitStepUp}
        onCancel={action.cancel}
        busy={busy}
      />
    </SettingsPageContainer>
  );
}

type RunAccountAction = (
  action: AccountStepUpAction,
  thunk: AccountActionThunk,
  options?: AccountActionOptions,
) => Promise<void>;

/** Abandon the action in flight, aborting it in the runtime. */
type CancelAccountAction = () => void;

function ExternalIdentitySection({
  identity,
  actionsAvailable,
  busy,
  actionStatus,
  onConnect,
  run,
}: {
  readonly identity: HostedExternalIdentity | null;
  readonly actionsAvailable: boolean;
  readonly busy: boolean;
  readonly actionStatus: string;
  readonly onConnect: () => void;
  readonly run: RunAccountAction;
}) {
  const t = useTranslation(settingsAccountMessages);
  const formatters = useLocaleFormatters();
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const connecting = actionStatus === "connecting-external-identity";
  const disconnecting = actionStatus === "disconnecting-external-identity";

  const disconnect = async () => {
    await run(
      "disconnect-github",
      (stepUp) => hostedHubController.disconnectExternalIdentity("github", stepUp),
      { onCommitted: () => setDisconnectOpen(false) },
    );
  };

  return (
    <SettingsSection
      id="account-connected-accounts"
      title={t("identity.title")}
      icon={<GitHubIcon aria-hidden className="size-3.5" />}
    >
      <SettingsRow
        title={
          identity ? t("identity.githubLogin", { login: identity.login }) : t("identity.github")
        }
        description={identity ? t("github.linkedDescription") : t("github.description")}
        status={
          identity
            ? identity.lastUsedAt === null
              ? t("identity.connected", {
                  connected:
                    formatEpoch(identity.connectedAt, formatters) ?? t("identity.unknownTime"),
                })
              : t("identity.connectedLastUsed", {
                  connected:
                    formatEpoch(identity.connectedAt, formatters) ?? t("identity.unknownTime"),
                  lastUsed:
                    formatEpoch(identity.lastUsedAt, formatters) ?? t("identity.unknownTime"),
                })
            : null
        }
        control={
          !actionsAvailable ? null : identity ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setDisconnectOpen(true)}
            >
              <ActionLabel busy={disconnecting}>{t("github.disconnect")}</ActionLabel>
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={busy} onClick={onConnect}>
              <ActionLabel busy={connecting}>{t("github.connect")}</ActionLabel>
            </Button>
          )
        }
      />
      <AlertDialog open={disconnectOpen} onOpenChange={setDisconnectOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("github.disconnectTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("identity.disconnectDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("dialog.cancel")}
            </AlertDialogClose>
            <Button disabled={busy} onClick={() => void disconnect()}>
              <ActionLabel busy={disconnecting}>{t("github.disconnectConfirm")}</ActionLabel>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}

/* ------------------------------------------------------------ delete account */

/**
 * Deleting the account, behind a typed confirmation and the usual step-up.
 * Nodes, their projects and chats stay where they are; only the Hub account,
 * its sessions, devices and node access go.
 */
function DeleteAccountSection({
  busy,
  actionStatus,
  run,
}: {
  readonly busy: boolean;
  readonly actionStatus: string;
  readonly run: RunAccountAction;
}) {
  const t = useTranslation(settingsAccountMessages);
  const [open, setOpen] = useState(false);
  const [identifier, setIdentifier] = useState("");
  const deleting = actionStatus === "deleting-account";
  const close = (next: boolean) => {
    setOpen(next);
    if (!next) setIdentifier("");
  };
  const confirm = async () => {
    const typed = identifier;
    await run(
      "delete-account",
      (stepUp) => hostedHubController.deleteAccount({ identifier: typed, ...stepUp }),
      { onCommitted: () => close(false) },
    );
  };

  return (
    <SettingsSection
      id="account-delete"
      title={t("deleteAccount.title")}
      icon={<Trash2Icon aria-hidden className="size-3.5" />}
    >
      <SettingsRow
        title={t("deleteAccount.rowTitle")}
        description={t("deleteAccount.rowDescription")}
        control={
          <Button
            size="sm"
            variant="destructive-outline"
            disabled={busy}
            onClick={() => close(true)}
          >
            <ActionLabel busy={deleting}>{t("deleteAccount.open")}</ActionLabel>
          </Button>
        }
      />
      <AlertDialog open={open} onOpenChange={close}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteAccount.dialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("deleteAccount.dialogDescription")}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-6 pb-2">
            <Input
              aria-label={t("deleteAccount.identifierLabel")}
              autoComplete="off"
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("deleteAccount.keep")}
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={busy || identifier.trim().length === 0}
              onClick={() => void confirm()}
            >
              <ActionLabel busy={deleting}>{t("deleteAccount.confirm")}</ActionLabel>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}

/* ------------------------------------------------------------------ passkeys */

function PasskeysSection({
  passkeys,
  loading,
  stale,
  busy,
  actionStatus,
  addOpen,
  setAddOpen,
  run,
  cancel,
}: {
  readonly passkeys: ReadonlyArray<HostedHubPasskey>;
  readonly loading: boolean;
  readonly stale: boolean;
  readonly busy: boolean;
  readonly actionStatus: string;
  readonly addOpen: boolean;
  readonly setAddOpen: (open: boolean) => void;
  readonly run: RunAccountAction;
  readonly cancel: CancelAccountAction;
}) {
  const t = useTranslation(settingsAccountMessages);
  const formatters = useLocaleFormatters();
  const [label, setLabel] = useState("");
  const [pendingRevoke, setPendingRevoke] = useState<HostedHubPasskey | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const adding = actionStatus === "adding-passkey";
  const revoking = actionStatus === "revoking-passkey";
  const active = activePasskeys(passkeys);
  const synced = syncedPasskeyCount(passkeys);
  const ordered = orderPasskeys(passkeys);

  const closeAdd = useCallback(() => {
    setLabel("");
    setAddOpen(false);
  }, [setAddOpen]);

  const submitAdd = async (event: FormEvent) => {
    event.preventDefault();
    const passkeyLabel = normalizePasskeyLabel(label);
    // Whether the credential was enrolled is data, not an inference. The runtime
    // reaches its confirming re-read only after the Hub has accepted the
    // ceremony, so a `committed` outcome means a credential exists whatever the
    // read then managed to see — `confirmation` says how well that could be
    // checked, and the runtime publishes its own message for the cases it could
    // not. Closing on it is what stops a second "Create passkey" press turning
    // an unverifiable enrolment into a duplicate credential; keeping it open on
    // a refusal is what lets a ceremony that really did fail be retried.
    await run(
      "add-passkey",
      (stepUp) => hostedHubController.addPasskey({ passkeyLabel, ...stepUp }),
      { onCommitted: closeAdd, onAbandoned: closeAdd },
    );
  };

  const confirmRevoke = async () => {
    const target = pendingRevoke;
    if (!target) return;
    setPendingRevoke(null);
    // Held past the confirmation so the row's spinner has something to key on:
    // revoking is destructive and slow enough to be worth reporting, and
    // clearing the pending target alone left `busy` false for its whole
    // duration and the spinner permanently unreachable.
    setRevokingId(target.id);
    try {
      await hostedHubController.revokePasskey(target.id);
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <SettingsSection
      id="account-passkeys"
      title={t("passkeys.title")}
      icon={<KeyRoundIcon aria-hidden className="size-3.5" />}
      headerAction={
        <Button size="xs" variant="outline" disabled={busy} onClick={() => setAddOpen(true)}>
          {t("passkeys.add")}
        </Button>
      }
    >
      <SettingsRow
        title={t("passkeys.rowTitle")}
        description={t("passkeys.rowDescription")}
        status={
          stale ? (
            t("passkeys.stale")
          ) : (
            <>
              {/* Its own element so the count stays independently addressable
                  and readable, whether or not the sync clause follows it. */}
              <span>{t("passkeys.usableCount", { count: active.length })}</span>
              {/* Only a positive count is reported. `backupState` is nullable
                  and `null` means the Hub did not say, so "0 synced" would be
                  a claim about credentials nobody made. */}
              {synced > 0 ? (
                <span>{` · ${t("passkeys.syncedCount", { count: synced })}`}</span>
              ) : null}
            </>
          )
        }
      />
      {loading && passkeys.length === 0 ? (
        <SettingsRow
          title={t("passkeys.loading.title")}
          description={t("passkeys.loading.description")}
        />
      ) : null}
      {!loading && passkeys.length === 0 ? (
        <SettingsRow
          title={t("passkeys.empty.title")}
          description={t("passkeys.empty.description")}
        />
      ) : null}
      {ordered.map((passkey) => {
        const revoked = isPasskeyRevoked(passkey);
        const backup = passkeyBackupSummary(passkey, t);
        const created = formatEpoch(passkey.createdAt, formatters);
        const lastUsed = formatEpoch(passkey.lastUsedAt, formatters);
        return (
          <SettingsRow
            key={passkey.id}
            title={
              <span className="flex items-center gap-2">
                {passkeyDisplayLabel(passkey, t)}
                {revoked ? (
                  <Badge variant="error" size="sm">
                    {t("passkeys.revoked")}
                  </Badge>
                ) : null}
              </span>
            }
            description={
              revoked
                ? passkey.revocationReasonCode
                  ? t("passkeys.revokedReason", { reason: passkey.revocationReasonCode })
                  : t("passkeys.revokedDescription")
                : (backup ?? t("passkeys.backup.unknown"))
            }
            status={[
              created ? t("passkeys.added", { time: created }) : null,
              lastUsed ? t("passkeys.lastUsed", { time: lastUsed }) : t("passkeys.neverUsed"),
            ]
              .filter((part): part is string => part !== null)
              .join(" · ")}
            control={
              revoked ? null : (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  aria-label={t("passkeys.revokeLabel", { label: passkeyDisplayLabel(passkey, t) })}
                  disabled={busy}
                  onClick={() => setPendingRevoke(passkey)}
                >
                  <ActionLabel busy={revoking && revokingId === passkey.id}>
                    <Trash2Icon aria-hidden />
                    {t("passkeys.revoke")}
                  </ActionLabel>
                </Button>
              )
            }
          />
        );
      })}

      <Dialog
        open={addOpen}
        onOpenChange={(open) => {
          if (open) {
            setAddOpen(true);
            return;
          }
          // A ceremony in flight is abandoned only through the explicit Cancel:
          // a stray Escape must not silently abort a platform passkey sheet the
          // user is still working through.
          if (busy) return;
          closeAdd();
        }}
      >
        <DialogPopup className="max-w-md">
          <form className={DIALOG_FORM_CLASS_NAME} onSubmit={(event) => void submitAdd(event)}>
            <DialogHeader>
              <DialogTitle>{t("passkeys.addDialog.title")}</DialogTitle>
              <DialogDescription>{t("passkeys.addDialog.description")}</DialogDescription>
            </DialogHeader>
            <DialogPanel className="space-y-3">
              <Label htmlFor="account-passkey-label">{t("passkeys.addDialog.nameLabel")}</Label>
              <Input
                id="account-passkey-label"
                value={label}
                autoComplete="off"
                placeholder={t("passkeys.addDialog.namePlaceholder")}
                disabled={adding}
                className={TOUCH_INPUT_CLASS_NAME}
                onChange={(event) => setLabel(event.target.value)}
              />
            </DialogPanel>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  // Routed through the action hook rather than straight to the
                  // controller: an aborted operation leaves the store idle with
                  // no error, which is indistinguishable from a commit, and the
                  // hook is what fences the abandoned attempt out.
                  cancel();
                  closeAdd();
                }}
              >
                {t("dialog.cancel")}
              </Button>
              <Button type="submit" disabled={busy}>
                <ActionLabel busy={adding}>{t("passkeys.addDialog.create")}</ActionLabel>
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={pendingRevoke !== null}
        onOpenChange={(open) => {
          if (busy) return;
          if (!open) setPendingRevoke(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("passkeys.revokeDialog.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {/* Stated, never enforced: the Hub is the authority here and
                  answers `conflict` on the last credential. A client-side
                  disable would be a guess whenever the list is stale, and a
                  client must not enforce a server rule it only inferred. */}
              {active.length === 1 ? `${t("passkeys.revokeDialog.onlyOne")} ` : ""}
              {t("passkeys.revokeDialog.description", {
                label: pendingRevoke ? passkeyDisplayLabel(pendingRevoke, t) : "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("passkeys.revokeDialog.keep")}
            </AlertDialogClose>
            <Button variant="destructive" disabled={busy} onClick={() => void confirmRevoke()}>
              {t("passkeys.revokeDialog.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}

/* ---------------------------------------------------------------- two-factor */

function TwoFactorSection({
  busy,
  actionStatus,
  enrollment,
  enrolled,
  run,
}: {
  readonly busy: boolean;
  readonly actionStatus: string;
  readonly enrollment: { readonly secretBase32: string; readonly provisioningUri: string } | null;
  readonly enrolled: boolean | null;
  readonly run: RunAccountAction;
}) {
  const t = useTranslation(settingsAccountMessages);
  const [code, setCode] = useState("");
  const [confirmRevokeOpen, setConfirmRevokeOpen] = useState(false);
  const enrolling = actionStatus === "enrolling-totp";
  const confirming = actionStatus === "confirming-totp";
  const revoking = actionStatus === "revoking-totp";

  const dismissEnrollment = useCallback(() => {
    setCode("");
    hostedHubController.dismissTotpEnrollment();
  }, []);

  const submitConfirm = async (event: FormEvent) => {
    event.preventDefault();
    const normalized = normalizeTotpCode(code);
    if (normalized.length === 0) return;
    await hostedHubController.confirmTotpEnrollment({ code: normalized });
    // The runtime drops the secret on a confirmed enrolment; clear the typed
    // code either way so a rejected attempt does not leave it in a field.
    setCode("");
  };

  const confirmRevoke = async () => {
    setConfirmRevokeOpen(false);
    await run("revoke-totp", (stepUp) => hostedHubController.revokeTotp(stepUp));
  };

  return (
    <SettingsSection
      id="account-two-factor"
      title={t("twoFactor.title")}
      icon={<ShieldCheckIcon aria-hidden className="size-3.5" />}
    >
      <SettingsRow
        title={t("twoFactor.rowTitle")}
        description={t("twoFactor.rowDescription")}
        status={
          enrolled === null
            ? t("security.checking")
            : enrolled
              ? t("twoFactor.on")
              : t("twoFactor.off")
        }
        control={
          enrolled === null ? null : enrolled ? (
            <Button
              size="xs"
              variant="destructive-outline"
              aria-label={t("twoFactor.turnOffLabel")}
              disabled={busy}
              onClick={() => setConfirmRevokeOpen(true)}
            >
              <ActionLabel busy={revoking}>{t("twoFactor.turnOff")}</ActionLabel>
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void hostedHubController.beginTotpEnrollment()}
            >
              <ActionLabel busy={enrolling}>{t("twoFactor.setUp")}</ActionLabel>
            </Button>
          )
        }
      />

      <Dialog
        open={enrollment !== null}
        onOpenChange={(open) => {
          if (!open) dismissEnrollment();
        }}
      >
        <DialogPopup className="max-w-md">
          <form className={DIALOG_FORM_CLASS_NAME} onSubmit={(event) => void submitConfirm(event)}>
            <DialogHeader>
              <DialogTitle>{t("twoFactor.setupDialog.title")}</DialogTitle>
              <DialogDescription>{t("twoFactor.setupDialog.description")}</DialogDescription>
            </DialogHeader>
            <DialogPanel className="space-y-4">
              {enrollment ? (
                <>
                  <div className="flex justify-center rounded-xl border border-border bg-white p-4">
                    <QRCodeSvg
                      value={enrollment.provisioningUri}
                      size={168}
                      level="M"
                      marginSize={1}
                      title={t("twoFactor.setupDialog.qrTitle")}
                    />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">
                      {t("twoFactor.setupDialog.manual")}
                    </p>
                    <p
                      aria-label={t("twoFactor.setupDialog.keyLabel")}
                      className="rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm break-all"
                    >
                      {enrollment.secretBase32}
                    </p>
                  </div>
                </>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="account-totp-confirm">{t("twoFactor.setupDialog.codeLabel")}</Label>
                <Input
                  id="account-totp-confirm"
                  value={code}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={TOTP_CODE_MAX_LENGTH}
                  disabled={confirming}
                  className={TOUCH_INPUT_CLASS_NAME}
                  onChange={(event) => setCode(normalizeTotpCode(event.target.value))}
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={dismissEnrollment}>
                {t("dialog.cancel")}
              </Button>
              <Button type="submit" disabled={busy || !isSubmittableTotpCode(code)}>
                <ActionLabel busy={confirming}>{t("twoFactor.setupDialog.turnOn")}</ActionLabel>
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={confirmRevokeOpen}
        onOpenChange={(open) => {
          if (busy) return;
          setConfirmRevokeOpen(open);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("twoFactor.removeDialog.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("twoFactor.removeDialog.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("twoFactor.removeDialog.keep")}
            </AlertDialogClose>
            <Button variant="destructive" disabled={busy} onClick={() => void confirmRevoke()}>
              {t("twoFactor.removeDialog.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}

/* ----------------------------------------------------------------- password */

/**
 * The account password.
 *
 * It sits below passkeys on the page, and the Hub still asks a session started
 * with one to prove itself again before it changes credentials — the ordering
 * and that gate carry the "weaker than a passkey" rule, so the copy can simply
 * say what a password is for.
 */
function PasswordSection({
  busy,
  actionStatus,
  security,
  run,
  cancel,
}: {
  readonly busy: boolean;
  readonly actionStatus: string;
  readonly security: HostedAccountSecurity | null;
  readonly run: RunAccountAction;
  readonly cancel: CancelAccountAction;
}) {
  const t = useTranslation(settingsAccountMessages);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [touched, setTouched] = useState(false);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const setting = actionStatus === "setting-password";
  const removing = actionStatus === "removing-password";
  const issue = passwordIssue(password, confirmation, t);

  const clear = useCallback(() => {
    setPassword("");
    setConfirmation("");
    setTouched(false);
  }, []);

  /**
   * Close and forget. The typed password is plaintext in this component's state
   * and, once a step-up is pending, in the closure the step-up re-runs; both
   * have to go the moment the attempt ends, however it ends.
   */
  const close = useCallback(() => {
    clear();
    setOpen(false);
  }, [clear]);

  /** Abandon an attempt: abort anything in flight, then close and forget. */
  const abandon = useCallback(() => {
    cancel();
    close();
  }, [cancel, close]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (issue) return;
    await run(
      "set-password",
      (stepUp) => hostedHubController.setPassword({ password, ...stepUp }),
      {
        onCommitted: close,
        onAbandoned: close,
      },
    );
  };

  const confirmRemove = async () => {
    setConfirmRemoveOpen(false);
    await run("remove-password", (stepUp) => hostedHubController.removePassword(stepUp));
  };

  return (
    <SettingsSection
      id="account-password"
      title={t("password.title")}
      icon={<LockKeyholeIcon aria-hidden className="size-3.5" />}
    >
      <SettingsRow
        title={t("password.title")}
        description={t("password.rowDescription")}
        status={
          security === null
            ? t("security.checking")
            : security.passwordConfigured
              ? t("password.set")
              : t("password.notSet")
        }
        control={
          security === null ? null : (
            <div className="flex flex-wrap gap-2">
              <Button size="xs" variant="outline" disabled={busy} onClick={() => setOpen(true)}>
                <ActionLabel busy={setting}>
                  {security.passwordConfigured ? t("password.change") : t("password.setAction")}
                </ActionLabel>
              </Button>
              {security.passwordConfigured ? (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  aria-label={t("password.removeLabel")}
                  disabled={busy}
                  onClick={() => setConfirmRemoveOpen(true)}
                >
                  <ActionLabel busy={removing}>{t("password.remove")}</ActionLabel>
                </Button>
              ) : null}
            </div>
          )
        }
      />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) {
            setOpen(true);
            return;
          }
          // Every dismissal is an abandonment, including one made while a
          // request is in flight: without the abort a set-password that never
          // answers leaves this dialog with no working exit at all. The typed
          // password is never carried across.
          abandon();
        }}
      >
        <DialogPopup className="max-w-md">
          <form className={DIALOG_FORM_CLASS_NAME} onSubmit={(event) => void submit(event)}>
            <DialogHeader>
              <DialogTitle>
                {security?.passwordConfigured
                  ? t("password.dialog.changeTitle")
                  : t("password.dialog.setTitle")}
              </DialogTitle>
              <DialogDescription>{t("password.dialog.description")}</DialogDescription>
            </DialogHeader>
            <DialogPanel className="space-y-3">
              <div className="space-y-2">
                <Label htmlFor="account-password">{t("password.dialog.newLabel")}</Label>
                <Input
                  id="account-password"
                  type="password"
                  value={password}
                  autoComplete="new-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  disabled={setting}
                  className={TOUCH_INPUT_CLASS_NAME}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="account-password-confirm">
                  {t("password.dialog.confirmLabel")}
                </Label>
                <Input
                  id="account-password-confirm"
                  type="password"
                  value={confirmation}
                  autoComplete="new-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  disabled={setting}
                  className={TOUCH_INPUT_CLASS_NAME}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </div>
              {touched && issue ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {issue}
                </p>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={abandon}>
                {t("dialog.cancel")}
              </Button>
              <Button type="submit" disabled={busy}>
                <ActionLabel busy={setting}>{t("password.dialog.save")}</ActionLabel>
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={confirmRemoveOpen}
        onOpenChange={(next) => {
          if (busy) return;
          setConfirmRemoveOpen(next);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("password.removeDialog.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("password.removeDialog.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("password.removeDialog.keep")}
            </AlertDialogClose>
            <Button variant="destructive" disabled={busy} onClick={() => void confirmRemove()}>
              {t("password.removeDialog.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}

/* --------------------------------------------------------------------- email */

/**
 * The account's email address, changed and confirmed in one place.
 *
 * Asking for a change mails a six-digit code (and a link) to the new address.
 * A Hub that reports pending verifications (`pendingKnown`) keeps the verified
 * address in use until the new one is confirmed, and the change can be
 * cancelled; that state comes from the Hub, so it survives a reload. An older
 * Hub replaces the address at once and leaves it unverified until confirmed.
 * A committed request means *accepted*, never delivered — the Hub answers the
 * same way whether or not the address is already known.
 */
function EmailSection({
  busy,
  actionStatus,
  email: configuredEmail,
  pendingKnown,
  pending,
  deliveryConfigured,
  run,
}: {
  readonly busy: boolean;
  readonly actionStatus: string;
  /** `undefined` means the security read has not produced a value yet. */
  readonly email: HostedAccountSecurity["email"] | undefined;
  /** Whether the Hub reported its pending verification state (absent on older Hubs). */
  readonly pendingKnown: boolean;
  readonly pending: HostedPendingEmailVerification | null;
  readonly deliveryConfigured: boolean | undefined;
  readonly run: RunAccountAction;
}) {
  const t = useTranslation(settingsAccountMessages);
  const formatters = useLocaleFormatters();
  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState("");
  const [touched, setTouched] = useState(false);
  /** The address a code was last mailed to in this visit; display only. */
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const requesting = actionStatus === "requesting-email-verification";
  const cancelling = actionStatus === "cancelling-email-verification";
  const issue = emailIssue(email, t);
  const unverified = configuredEmail != null && !configuredEmail.verified;
  const unverifiedAddress = unverified ? configuredEmail.address : null;
  const pendingChange = pending?.change === true ? pending : null;
  // A Hub that reports pending verifications is the authority on whether a
  // code is outstanding (asking for the verified address itself withdraws a
  // change and mails nothing); an older one only tells this visit what it sent.
  const awaitingCode = pendingKnown
    ? pending !== null || unverified
    : sentTo !== null || unverified;

  /** The address a fresh code would go to: the pending one, else the unverified one. */
  const resendAddress = pendingKnown
    ? (pending?.address ?? unverifiedAddress)
    : (sentTo ?? unverifiedAddress);

  const request = (address: string) =>
    run(
      "request-email-verification",
      (stepUp) => hostedHubController.requestEmailVerification({ email: address, ...stepUp }),
      {
        onCommitted: () => {
          setSentTo(address);
          setEditing(false);
          setEmail("");
          setTouched(false);
          setCode("");
          setCodeError(null);
        },
      },
    );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (issue) return;
    await request(email.trim());
  };

  const cancelChange = async () => {
    const outcome = await hostedHubController.cancelEmailVerification();
    if (outcome.status !== "committed") return;
    setSentTo(null);
    setCode("");
    setCodeError(null);
  };

  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || confirming || code.length !== EMAIL_CODE_LENGTH) return;
    setConfirming(true);
    setCodeError(null);
    const outcome = await hostedHubController.confirmEmailVerificationCode(code);
    setConfirming(false);
    setCode("");
    if (outcome.status === "committed") {
      setSentTo(null);
    } else {
      setCodeError(emailCodeRefusalMessage(outcome, t));
    }
  };

  return (
    <SettingsSection
      id="account-email"
      title={t("email.title")}
      icon={<MailIcon aria-hidden className="size-3.5" />}
    >
      {deliveryConfigured === false ? (
        <div className="px-4 pt-3.5 sm:px-5">
          <Alert variant="warning">
            <TriangleAlertIcon aria-hidden />
            <AlertTitle>{t("email.noDelivery.title")}</AlertTitle>
            <AlertDescription>{t("email.noDelivery.description")}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      <SettingsRow
        title={
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">
              {configuredEmail === undefined
                ? t("email.address")
                : configuredEmail === null
                  ? t("email.none")
                  : configuredEmail.address}
            </span>
            {configuredEmail ? (
              <Badge variant={configuredEmail.verified ? "success" : "warning"}>
                {configuredEmail.verified ? t("email.verified") : t("email.unverified")}
              </Badge>
            ) : null}
          </span>
        }
        description={t("email.rowDescription")}
        status={configuredEmail === undefined ? t("security.checking") : null}
        control={
          configuredEmail === undefined || editing ? null : (
            <Button
              size="xs"
              variant="outline"
              aria-label={configuredEmail === null ? undefined : t("email.changeLabel")}
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              {configuredEmail === null ? t("email.add") : t("email.change")}
            </Button>
          )
        }
      >
        {editing ? (
          <form className="pt-3 pb-3.5" onSubmit={(event) => void submit(event)}>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                aria-label={t("email.address")}
                type="email"
                autoFocus
                value={email}
                autoComplete="email"
                placeholder={t("email.placeholder")}
                maxLength={EMAIL_MAX_LENGTH}
                disabled={requesting}
                className={TOUCH_INPUT_CLASS_NAME}
                onChange={(event) => setEmail(event.target.value)}
              />
              <div className="flex shrink-0 gap-2">
                <Button type="submit" size="sm" disabled={busy}>
                  <ActionLabel busy={requesting}>{t("email.sendCode")}</ActionLabel>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={requesting}
                  onClick={() => {
                    setEditing(false);
                    setEmail("");
                    setTouched(false);
                  }}
                >
                  {t("dialog.cancel")}
                </Button>
              </div>
            </div>
            {touched && issue ? (
              <p role="alert" className="pt-2 text-xs text-destructive-foreground">
                {issue}
              </p>
            ) : (
              <p className="pt-2 text-xs text-muted-foreground">
                {pendingKnown && configuredEmail?.verified
                  ? t("email.hint.keepsCurrent")
                  : t("email.hint.replacesCurrent")}
              </p>
            )}
          </form>
        ) : awaitingCode ? (
          <form className="pt-3 pb-3.5" onSubmit={(event) => void confirm(event)}>
            <p role="status" className="text-xs text-muted-foreground">
              {pendingChange
                ? `${
                    configuredEmail?.address
                      ? t("email.pendingChange", {
                          address: pendingChange.address,
                          expires: formatEpoch(pendingChange.expiresAt, formatters) ?? "",
                          current: configuredEmail.address,
                        })
                      : t("email.pendingChangeNoCurrent", {
                          address: pendingChange.address,
                          expires: formatEpoch(pendingChange.expiresAt, formatters) ?? "",
                        })
                  } `
                : null}
              {deliveryConfigured === false
                ? t("email.status.undelivered")
                : pendingKnown && pending === null
                  ? t("email.status.expired")
                  : sentTo
                    ? t("email.status.sent", { address: sentTo })
                    : t("email.status.enterCode")}
            </p>
            <div className="flex flex-col gap-2 pt-2 sm:flex-row">
              <Input
                aria-label={t("email.codeLabel")}
                value={code}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                maxLength={EMAIL_CODE_LENGTH}
                disabled={confirming}
                aria-invalid={codeError !== null}
                className={`font-mono tracking-[0.3em] sm:max-w-40 ${TOUCH_INPUT_CLASS_NAME}`}
                onChange={(event) => {
                  setCode(event.target.value.replace(/\D/g, "").slice(0, EMAIL_CODE_LENGTH));
                  setCodeError(null);
                }}
              />
              <Button
                type="submit"
                size="sm"
                className="shrink-0"
                disabled={busy || confirming || code.length !== EMAIL_CODE_LENGTH}
              >
                <ActionLabel busy={confirming}>{t("email.verify")}</ActionLabel>
              </Button>
              {resendAddress === null ? null : (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="shrink-0"
                  disabled={busy || confirming}
                  onClick={() => void request(resendAddress)}
                >
                  <ActionLabel busy={requesting}>{t("email.resend")}</ActionLabel>
                </Button>
              )}
              {pendingChange === null ? null : (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="shrink-0"
                  disabled={busy || confirming}
                  onClick={() => void cancelChange()}
                >
                  <ActionLabel busy={cancelling}>{t("email.cancelChange")}</ActionLabel>
                </Button>
              )}
            </div>
            {codeError ? (
              <p role="alert" className="pt-2 text-xs text-destructive-foreground">
                {codeError}
              </p>
            ) : null}
          </form>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}

const EMAIL_CODE_LENGTH = 6;

/* ------------------------------------------------------------ recovery codes */

function RecoveryCodesSection({
  busy,
  actionStatus,
  recoveryCodes,
  run,
}: {
  readonly busy: boolean;
  readonly actionStatus: string;
  readonly recoveryCodes: ReadonlyArray<string>;
  readonly run: RunAccountAction;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const regenerating = actionStatus === "regenerating-recovery-codes";
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  /**
   * Regeneration is a rotation: it mints a new set and invalidates every code
   * the user has already written down. It runs from this confirmed handler and
   * from nowhere else — never on mount, focus, retry, or reconnect.
   *
   * Nothing wraps the call. The runtime reads this surface's display lease when
   * the rotation is asked for — the user is looking at the panel, so it is
   * live — and publishes the result whether or not the panel is still here when
   * the Hub answers. Anything else drops a set of codes that is by then the only
   * thing still opening the account.
   */
  const confirmRegenerate = async () => {
    setConfirmOpen(false);
    await run("regenerate-recovery-codes", (stepUp) =>
      hostedHubController.regenerateRecoveryCodes(stepUp),
    );
  };

  return (
    <SettingsSection
      title="Recovery codes"
      icon={<RefreshCwIcon aria-hidden className="size-3.5" />}
    >
      <SettingsRow
        title="One-time recovery codes"
        description="Single-use codes that get you back in if you lose your passkeys and your authenticator. Store them somewhere safe: anyone holding one can sign in as you."
        status="Shown once. Generating new codes replaces the old ones."
        control={
          <Button
            size="xs"
            variant="destructive-outline"
            disabled={busy}
            onClick={() => setConfirmOpen(true)}
          >
            <ActionLabel busy={regenerating}>Generate new codes</ActionLabel>
          </Button>
        }
      />

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (busy) return;
          setConfirmOpen(open);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace your recovery codes?</AlertDialogTitle>
            <AlertDialogDescription>
              Every code you have already saved stops working immediately. You will get a new set,
              shown once — if you lose them you will have to generate another set from a session you
              can still sign in to.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button variant="destructive" disabled={busy} onClick={() => void confirmRegenerate()}>
              Replace codes
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>

      <Dialog
        open={recoveryCodes.length > 0}
        disablePointerDismissal
        onOpenChange={(open, eventDetails) => {
          // The acknowledgement below is the only exit, exactly as it is on the
          // hosted root's bootstrap surface. By the time this renders, the
          // rotation has already invalidated every code the user had written
          // down, so an Escape, a backdrop press, or a stray close would destroy
          // the only copy of the set that now protects the account — and the
          // account would be left holding recovery codes its owner does not
          // have. Refusing the close is the whole point; there is no
          // "dismissed" state to fall back to.
          if (!open) eventDetails.cancel();
        }}
      >
        <DialogPopup className="max-w-md" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Save your recovery codes</DialogTitle>
            <DialogDescription>
              {/* The count is read from the set, never assumed: the Hub
                  validates 1..256 codes, so copy or a layout that hard-assumes
                  eight or ten is wrong the day an operator changes it. It sits
                  in the sentence rather than in the heading because "Save your
                  1 recovery codes" is what a heading template produces. */}
              Save all {String(recoveryCodes.length)} codes — they are shown once and cannot be
              retrieved later. Store them somewhere only you can reach — a password manager, or
              paper somewhere safe.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <ul
              aria-label="Recovery codes"
              className="grid gap-2 rounded-xl border border-border bg-background p-4 font-mono text-sm break-all sm:grid-cols-2"
            >
              {recoveryCodes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
          </DialogPanel>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() =>
                copyToClipboard(formatRecoveryCodesForClipboard(recoveryCodes), undefined)
              }
            >
              {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              {isCopied ? "Copied" : "Copy codes"}
            </Button>
            <Button onClick={() => hostedHubController.dismissRecoveryCodes()}>
              I saved the codes
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SettingsSection>
  );
}

/* ------------------------------------------------------------------- step-up */

function StepUpDialog({
  pending,
  attempts,
  code,
  onCodeChange,
  onSubmit,
  onCancel,
  busy,
}: {
  readonly pending: PendingStepUp | null;
  readonly attempts: number;
  readonly code: string;
  readonly onCodeChange: (value: string) => void;
  readonly onSubmit: () => Promise<void>;
  readonly onCancel: () => void;
  readonly busy: boolean;
}) {
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        // Every exit abandons the attempt, in flight or not. A retry that hangs
        // must not be able to wedge this prompt shut: `onCancel` aborts the
        // runtime operation, so Escape, the backdrop, and the button below all
        // work while the request is still outstanding.
        if (!open) onCancel();
      }}
    >
      <DialogPopup className="max-w-sm">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{pending ? stepUpTitle(pending.action) : ""}</DialogTitle>
            <DialogDescription>
              {stepUpDescription(attempts, pending?.inferred ?? false)}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-2">
            <Label htmlFor="account-step-up-code">Authenticator code</Label>
            <Input
              id="account-step-up-code"
              value={code}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={TOTP_CODE_MAX_LENGTH}
              disabled={busy}
              className={TOUCH_INPUT_CLASS_NAME}
              onChange={(event) => onCodeChange(normalizeTotpCode(event.target.value))}
            />
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !isSubmittableTotpCode(code)}>
              <ActionLabel busy={busy}>Confirm code</ActionLabel>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
