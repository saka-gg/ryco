// The parts of the hosted account that are not credentials: who the account is
// (its username) and where it is signed in. Both read plain, re-fetchable
// projections from `hostedHub/accountProfile`, so neither needs the step-up
// machinery the credential sections in `AccountSettings.tsx` run behind.

import {
  AtSignIcon,
  LaptopIcon,
  LogOutIcon,
  MonitorIcon,
  MonitorSmartphoneIcon,
  SmartphoneIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import type { HostedAccountSession } from "@ryco/client-runtime/authorization";
import { settingsAccountMessages } from "@ryco/client-runtime/i18n/messages/settingsAccount";

import {
  accountIdentity,
  changeAccountUsername,
  normalizeUsernameInput,
  refreshAccountProfile,
  refreshAccountSessions,
  revokeAccountSession,
  revokeOtherAccountSessions,
  useAccountProfileStore,
  USERNAME_MAX_LENGTH,
  usernameIssue,
} from "../../hostedHub/accountProfile";
import { isElectron } from "../../env";
import { useHubAccountDisplayName, useHubAccountId } from "../../hostedHub/hubAccount";
import { useHostedHubStore } from "../../hostedHub/state";
import { type Translator, useTranslation } from "../../i18n";
import { type LocaleFormatters, useLocaleFormatters } from "../../i18n/formatters";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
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
import { Input, TOUCH_INPUT_CLASS_NAME } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useRelativeTimeTick } from "../../hooks/useRelativeTimeTick";

type AccountTranslator = Translator<typeof settingsAccountMessages.source>;

/* ------------------------------------------------------------------ profile */

/**
 * The account's public identity: one username, the way a code host names an
 * account. The separate free-text display name is gone from this surface — an
 * account that still has only one (it predates usernames) is asked to pick a
 * username instead.
 */
export function ProfileSection() {
  const t = useTranslation(settingsAccountMessages);
  const formatters = useLocaleFormatters();
  const account = useHostedHubStore((state) => state.account);
  const profile = useAccountProfileStore((state) => state.profile);
  const status = useAccountProfileStore((state) => state.profileStatus);
  const identity = accountIdentity(profile, useHubAccountDisplayName());
  const [editing, setEditing] = useState(false);
  const nowMs = useRelativeTimeTick(60_000);

  const accountId = useHubAccountId();
  useEffect(() => {
    if (accountId !== null) void refreshAccountProfile();
  }, [accountId]);

  const lockedUntil =
    profile?.usernameChangeAvailableAt != null && profile.usernameChangeAvailableAt > nowMs
      ? profile.usernameChangeAvailableAt
      : null;
  const joined = profile?.createdAt ?? account?.createdAt ?? null;

  return (
    <SettingsSection
      id="account-profile"
      title={t("profile.title")}
      icon={<AtSignIcon aria-hidden className="size-3.5" />}
    >
      <div className="flex items-center gap-4 px-4 py-4 sm:px-5">
        <span
          aria-hidden
          className="flex size-14 shrink-0 items-center justify-center rounded-full bg-primary/12 font-semibold text-primary text-xl"
        >
          {identity.initial}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-base">{identity.handle}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
            {account ? <Badge variant="outline">{t(`profile.role.${account.role}`)}</Badge> : null}
            {joined === null ? null : (
              <span>{t("profile.memberSince", { date: formatters.date(joined, "date") })}</span>
            )}
          </p>
        </div>
      </div>

      {identity.needsUsername && !editing ? (
        <div className="border-border/60 border-t px-4 py-3.5 sm:px-5">
          <Alert variant="info">
            <AtSignIcon aria-hidden />
            <AlertTitle>{t("profile.chooseUsername.title")}</AlertTitle>
            <AlertDescription>{t("profile.chooseUsername.description")}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      {status === "unsupported" ? null : (
        <SettingsRow
          title={t("profile.username")}
          description={
            lockedUntil === null
              ? t("profile.usernameDescription")
              : t("profile.usernameLocked", { date: formatters.date(lockedUntil, "date") })
          }
          status={
            profile === null
              ? status === "error"
                ? t("profile.loadFailed")
                : t("hub.loading")
              : identity.needsUsername
                ? t("profile.notChosen")
                : null
          }
          control={
            editing || profile === null ? (
              status === "error" ? (
                <Button size="xs" variant="outline" onClick={() => void refreshAccountProfile()}>
                  {t("panel.retry")}
                </Button>
              ) : null
            ) : (
              <Button
                size="xs"
                variant={identity.needsUsername ? "default" : "outline"}
                aria-label={identity.needsUsername ? undefined : t("profile.changeUsernameLabel")}
                disabled={lockedUntil !== null}
                onClick={() => setEditing(true)}
              >
                {identity.needsUsername ? t("profile.chooseUsername.action") : t("profile.change")}
              </Button>
            )
          }
        >
          {editing && profile !== null ? (
            <UsernameForm
              initial={identity.needsUsername ? "" : profile.username}
              onDone={() => setEditing(false)}
            />
          ) : null}
        </SettingsRow>
      )}
    </SettingsSection>
  );
}

function UsernameForm({
  initial,
  onDone,
}: {
  readonly initial: string;
  readonly onDone: () => void;
}) {
  const t = useTranslation(settingsAccountMessages);
  const [value, setValue] = useState(initial);
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const issue = usernameIssue(value);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (issue || pending) return;
    if (value === initial) {
      onDone();
      return;
    }
    setPending(true);
    setRefusal(null);
    const result = await changeAccountUsername(value);
    setPending(false);
    if (result.ok) onDone();
    else setRefusal(result.message);
  };

  const error = refusal ?? (touched ? issue : null);

  return (
    <form className="pt-3 pb-3.5" onSubmit={(event) => void submit(event)}>
      <Label htmlFor="account-username" className="sr-only">
        {t("profile.newUsername")}
      </Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-3 z-10 flex items-center text-muted-foreground text-sm"
          >
            @
          </span>
          <Input
            id="account-username"
            autoFocus
            value={value}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={USERNAME_MAX_LENGTH}
            disabled={pending}
            aria-invalid={error !== null}
            aria-describedby="account-username-hint"
            className={`[&_input]:pl-7 ${TOUCH_INPUT_CLASS_NAME}`}
            onChange={(event) => {
              setValue(normalizeUsernameInput(event.target.value));
              setRefusal(null);
            }}
          />
        </div>
        <div className="flex shrink-0 gap-2">
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? <Spinner className="size-3.5" /> : null}
            {t("profile.save")}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onDone}>
            {t("dialog.cancel")}
          </Button>
        </div>
      </div>
      <p
        id="account-username-hint"
        role={error ? "alert" : undefined}
        className={`pt-2 text-xs ${error ? "text-destructive-foreground" : "text-muted-foreground"}`}
      >
        {error ?? t("profile.usernameHint")}
      </p>
    </form>
  );
}

/* ----------------------------------------------------------------- sessions */

/** The sign-in methods a session names; any other method is left unnamed. */
const SESSION_METHODS = [
  "passkey",
  "password",
  "recovery_code",
  "email_recovery",
  "external_identity",
  "github",
] as const;
type SessionMethod = (typeof SESSION_METHODS)[number];

function isSessionMethod(method: string): method is SessionMethod {
  return (SESSION_METHODS as ReadonlyArray<string>).includes(method);
}

function sessionTitle(session: HostedAccountSession, t: AccountTranslator): string {
  if (session.clientLabel) return session.clientLabel;
  return session.kind === "native" ? t("sessions.nativeApp") : t("sessions.webBrowser");
}

function sessionDetail(
  session: HostedAccountSession,
  nowMs: number,
  t: AccountTranslator,
  formatters: LocaleFormatters,
): string {
  const method = session.method !== null && isSessionMethod(session.method) ? session.method : null;
  const signedIn = formatters.date(session.createdAt, "date");
  const parts = [
    session.current
      ? t("sessions.activeNow")
      : t("sessions.active", { time: formatters.relativeTime(session.lastSeenAt, nowMs) }),
    method === null
      ? t("sessions.signedIn", { date: signedIn })
      : t("sessions.signedInWith", { date: signedIn, method: t(`sessions.method.${method}`) }),
  ];
  return parts.join(" · ");
}

/**
 * Every place the account is signed in, with a way to end each one.
 *
 * The current session has no button: ending it is signing out, which the
 * account menu already does and says.
 */
export function SessionsSection() {
  const t = useTranslation(settingsAccountMessages);
  const formatters = useLocaleFormatters();
  const sessions = useAccountProfileStore((state) => state.sessions);
  const status = useAccountProfileStore((state) => state.sessionsStatus);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [confirmOthers, setConfirmOthers] = useState(false);
  const [endingOthers, setEndingOthers] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nowMs = useRelativeTimeTick(60_000);

  const accountId = useHubAccountId();
  useEffect(() => {
    if (accountId !== null) void refreshAccountSessions();
  }, [accountId]);

  if (status === "unsupported") return null;

  const others = sessions.filter((session) => !session.current);

  const end = async (session: HostedAccountSession) => {
    setPendingId(session.id);
    setError(null);
    const result = await revokeAccountSession(session.id);
    setPendingId(null);
    if (!result.ok) setError(result.message);
  };

  const endOthers = async () => {
    setEndingOthers(true);
    setError(null);
    const result = await revokeOtherAccountSessions();
    setEndingOthers(false);
    setConfirmOthers(false);
    if (!result.ok) setError(result.message);
  };

  return (
    <SettingsSection
      id="account-sessions"
      title={t("sessions.title")}
      icon={<MonitorSmartphoneIcon aria-hidden className="size-3.5" />}
      headerAction={
        others.length > 0 ? (
          <Button
            size="xs"
            variant="outline"
            disabled={endingOthers || pendingId !== null}
            onClick={() => setConfirmOthers(true)}
          >
            {t("sessions.signOutOthers")}
          </Button>
        ) : null
      }
    >
      {error ? (
        <div className="px-4 pt-3.5 sm:px-5">
          <Alert variant="error" aria-live="polite">
            <TriangleAlertIcon aria-hidden />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        </div>
      ) : null}
      {sessions.length === 0 ? (
        <SettingsRow
          title={status === "error" ? t("sessions.loadFailed") : t("sessions.loading")}
          control={
            status === "error" ? (
              <Button size="xs" variant="outline" onClick={() => void refreshAccountSessions()}>
                {t("panel.retry")}
              </Button>
            ) : null
          }
        />
      ) : (
        sessions.map((session) => {
          const Icon =
            session.kind !== "native"
              ? MonitorIcon
              : session.current && isElectron
                ? LaptopIcon
                : SmartphoneIcon;
          return (
            <SettingsRow
              key={session.id}
              title={
                <span className="flex min-w-0 items-center gap-2">
                  <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{sessionTitle(session, t)}</span>
                  {session.current ? (
                    <Badge variant="success">{t("trust.thisDevice")}</Badge>
                  ) : null}
                </span>
              }
              description={sessionDetail(session, nowMs, t, formatters)}
              control={
                session.current ? null : (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={t("sessions.signOutLabel", { name: sessionTitle(session, t) })}
                    disabled={pendingId !== null || endingOthers}
                    onClick={() => void end(session)}
                  >
                    {pendingId === session.id ? (
                      <Spinner className="size-3.5" />
                    ) : (
                      <LogOutIcon aria-hidden />
                    )}
                    {t("sessions.signOut")}
                  </Button>
                )
              }
            />
          );
        })
      )}

      <AlertDialog
        open={confirmOthers}
        onOpenChange={(next) => {
          if (!endingOthers) setConfirmOthers(next);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sessions.signOutOthersDialog.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("sessions.signOutOthersDialog.description", { count: others.length })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("dialog.cancel")}
            </AlertDialogClose>
            <Button disabled={endingOthers} onClick={() => void endOthers()}>
              {endingOthers ? <Spinner className="size-3.5" /> : null}
              {t("sessions.signOutOthersDialog.confirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}
