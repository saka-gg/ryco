import type { SecretReferenceStatus as SecretReferenceStatusValue } from "@ryco/contracts";
import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsSecurityMessages } from "@ryco/client-runtime/i18n/messages/settingsSecurity";
import {
  malformedSecretReferenceProvider,
  parseSecretReference,
  secretReferenceExample,
} from "@ryco/shared/secretReferences";
import { KeyRoundIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { useTranslation } from "../../i18n";
import { errorMessage } from "../../lib/errorMessage";
import { ensureLocalApi } from "../../localApi";
import { useServerConfig } from "../../rpc/serverState";
import { type SettingsTarget, useSettingsTarget } from "../../settingsTarget";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

/** How long a typed reference rests before it is checked: one read per finished reference. */
const CHECK_AFTER_TYPING_MS = 800;

type SecurityTranslator = Translator<typeof settingsSecurityMessages.source>;

/** Help text for a field that accepts a secret reference, in English (`secretReference.hint`). */
export const SECRET_REFERENCE_HINT = settingsSecurityMessages.source["secretReference.hint"];

/** Asks the settings' node whether `value` resolves; the answer never holds the secret. */
function checkReference(
  target: SettingsTarget | null,
  value: string,
  refresh: boolean,
  t: SecurityTranslator,
  handlers: {
    readonly isCurrent: () => boolean;
    readonly setChecking: (checking: boolean) => void;
    readonly setStatus: (status: SecretReferenceStatusValue | null) => void;
    readonly setError: (error: string | null) => void;
  },
): void {
  const server = target
    ? readEnvironmentApi(target.environmentId)?.server
    : ensureLocalApi().server;
  if (!server?.checkSecretReferences) {
    handlers.setError(t("secretReference.notConnected"));
    return;
  }
  handlers.setChecking(true);
  handlers.setError(null);
  void server
    .checkSecretReferences({ references: [value], ...(refresh ? { refresh: true } : {}) })
    .then(
      (result) => {
        if (handlers.isCurrent()) handlers.setStatus(result.statuses[0] ?? null);
      },
      (cause: unknown) => {
        if (handlers.isCurrent()) {
          handlers.setError(errorMessage(cause, t("secretReference.checkFailed")));
        }
      },
    )
    .then(() => handlers.setChecking(false));
}

/**
 * Which provider resolves a reference typed into a secret field, and whether it resolves on the
 * settings' node now. Renders nothing for a literal. Shows the provider's answer, never a value:
 * the node only says whether it could read it.
 *
 * A reference is checked once it has been typed (that may raise the provider's unlock prompt on
 * the node, which the user expects then) and when the user asks, but not just because Settings
 * opened.
 */
export function SecretReferenceStatus(props: { readonly value: string; readonly id?: string }) {
  const t = useTranslation(settingsSecurityMessages);
  const target = useSettingsTarget();
  const primaryConfig = useServerConfig();
  const config = target?.serverConfig ?? primaryConfig;
  const trimmed = props.value.trim();
  const reference = parseSecretReference(trimmed);
  const malformed = malformedSecretReferenceProvider(props.value);
  const supported = config?.environment.capabilities.secretReferences === true;
  const [status, setStatus] = useState<SecretReferenceStatusValue | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initialValue = useRef(trimmed);
  const latest = useRef(trimmed);
  useEffect(() => {
    latest.current = trimmed;
  }, [trimmed]);

  const check = (value: string, refresh: boolean) =>
    checkReference(target, value, refresh, t, {
      isCurrent: () => latest.current === value,
      setChecking,
      setStatus,
      setError,
    });

  const referenceValue = reference?.reference ?? null;
  useEffect(() => {
    setStatus((current) => (current?.reference === referenceValue ? current : null));
    if (referenceValue === null || !supported || referenceValue === initialValue.current) return;
    const timer = setTimeout(
      () =>
        checkReference(target, referenceValue, false, t, {
          isCurrent: () => latest.current === referenceValue,
          setChecking,
          setStatus,
          setError,
        }),
      CHECK_AFTER_TYPING_MS,
    );
    return () => clearTimeout(timer);
  }, [referenceValue, supported, target, t]);

  if (malformed !== null) {
    return (
      <p id={props.id} className="text-xs text-destructive-foreground">
        {t("secretReference.invalid", {
          provider: t(`secretReference.provider.${malformed}`),
          example: secretReferenceExample(malformed),
        })}
      </p>
    );
  }
  if (reference === null) return null;
  if (!supported) {
    return (
      <p id={props.id} className="text-xs text-warning">
        {t("secretReference.unsupported")}
      </p>
    );
  }

  const state = status?.reference === reference.reference ? status : null;
  return (
    <div id={props.id} className="grid gap-1 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-2">
        <KeyRoundIcon className="size-3.5" aria-hidden />
        <span>
          {t("secretReference.readFrom", {
            provider: t(`secretReference.provider.${reference.provider}`),
          })}
        </span>
        {state ? (
          <Badge
            size="sm"
            variant={
              state.state === "resolved"
                ? "success"
                : state.state === "locked" || state.state === "timeout"
                  ? "warning"
                  : "error"
            }
          >
            {t(`secretReference.state.${state.state}`)}
          </Badge>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={checking}
          onClick={() => check(reference.reference, true)}
        >
          {checking
            ? t("secretReference.checking")
            : state
              ? t("secretReference.checkAgain")
              : t("secretReference.check")}
        </Button>
      </div>
      {state?.message ? <p className="text-warning">{state.message}</p> : null}
      {error ? <p className="text-destructive-foreground">{error}</p> : null}
    </div>
  );
}
