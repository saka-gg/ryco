import type {
  SecretReferenceStatus as SecretReferenceStatusValue,
  SecretVariableResolution,
} from "@ryco/contracts";
import {
  invalidSecretReferenceMessage,
  malformedSecretReferenceProvider,
  parseSecretReference,
  secretProviderLabel,
  secretReferenceStateLabel,
} from "@ryco/shared/secretReferences";
import { KeyRoundIcon, LoaderIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { errorMessage } from "../../lib/errorMessage";
import { ensureLocalApi } from "../../localApi";
import { useServerConfig } from "../../rpc/serverState";
import { type SettingsTarget, useSettingsTarget } from "../../settingsTarget";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

/** How long a typed reference rests before it is checked: one read per finished reference. */
const CHECK_AFTER_TYPING_MS = 800;

/** Help text for a field that accepts a secret reference. */
export const SECRET_REFERENCE_HINT =
  "Or a reference the node reads when it needs the value: op://vault/item/field (1Password), keychain://service/account or wincred://target (Windows Credential Manager).";

/** Asks the settings' node whether `value` resolves; the answer never holds the secret. */
function checkReference(
  target: SettingsTarget | null,
  value: string,
  refresh: boolean,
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
    handlers.setError("This node is not connected.");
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
          handlers.setError(errorMessage(cause, "Could not check the reference."));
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
    checkReference(target, value, refresh, {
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
        checkReference(target, referenceValue, false, {
          isCurrent: () => latest.current === referenceValue,
          setChecking,
          setStatus,
          setError,
        }),
      CHECK_AFTER_TYPING_MS,
    );
    return () => clearTimeout(timer);
  }, [referenceValue, supported, target]);

  if (malformed !== null) {
    return (
      <p id={props.id} className="text-xs text-destructive-foreground">
        {invalidSecretReferenceMessage(malformed)}
      </p>
    );
  }
  if (reference === null) return null;
  if (!supported) {
    return (
      <p id={props.id} className="text-xs text-warning">
        This node predates secret references and would use this text as the value. Update Ryco on it
        first.
      </p>
    );
  }

  const state = status?.reference === reference.reference ? status : null;
  return (
    <div id={props.id} className="grid gap-1 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-2">
        <KeyRoundIcon className="size-3.5" aria-hidden />
        <span>Read from {secretProviderLabel(reference.provider)} on this node</span>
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
            {secretReferenceStateLabel(state.state)}
          </Badge>
        ) : null}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={checking}
          onClick={() => check(reference.reference, true)}
        >
          {checking ? "Checking…" : state ? "Check again" : "Check"}
        </Button>
      </div>
      {state?.message ? <p className="text-warning">{state.message}</p> : null}
      {error ? <p className="text-destructive-foreground">{error}</p> : null}
    </div>
  );
}

/**
 * A reference the node is reading where it is used (a provider instance's environment, a
 * source-control variable of the node's environment), or could not read. Pending shows that the
 * node waits, maybe for an unlock prompt; failed offers a retry, which reads the reference again
 * on the node. Once it resolves, a provider instance is rebuilt by the node on its own;
 * `onResolved` lets a caller whose status is not pushed (source control) read it again.
 */
export function SecretResolutionNotice(props: {
  readonly resolution: SecretVariableResolution | undefined;
  readonly onResolved?: () => void;
}) {
  const target = useSettingsTarget();
  const [status, setStatus] = useState<SecretReferenceStatusValue | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reference = props.resolution?.reference ?? null;
  const latest = useRef(reference);
  useEffect(() => {
    latest.current = reference;
    setStatus(null);
    setError(null);
  }, [reference, props.resolution?.state]);
  const resolution = props.resolution;
  if (!resolution) return null;

  const provider = parseSecretReference(resolution.reference)?.provider;
  const label = provider ? secretProviderLabel(provider) : "its secret provider";
  const failed = resolution.state === "failed";
  const retry = () =>
    checkReference(target, resolution.reference, failed, {
      isCurrent: () => latest.current === resolution.reference,
      setChecking,
      setError,
      setStatus: (next) => {
        setStatus(next);
        if (next?.state === "resolved") props.onResolved?.();
      },
    });
  const resolvedNow = status?.state === "resolved";
  return (
    <span className="flex basis-full flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      {failed ? (
        <Badge size="sm" variant={resolution.failure === "timeout" ? "warning" : "error"}>
          {secretReferenceStateLabel(resolution.failure ?? "unavailable")}
        </Badge>
      ) : (
        <LoaderIcon className="size-3 animate-spin" aria-hidden />
      )}
      <span>
        {resolvedNow
          ? `${resolution.variable} resolves now.`
          : failed
            ? `${resolution.variable} did not resolve.`
            : `Waiting for ${label} on the node to read ${resolution.variable}.`}
      </span>
      {resolvedNow ? null : (
        <Button type="button" size="xs" variant="ghost" disabled={checking} onClick={retry}>
          {checking ? "Checking…" : failed ? "Retry" : "Check"}
        </Button>
      )}
      {status && !resolvedNow && status.message ? (
        <span className="text-warning">{status.message}</span>
      ) : failed && !status && resolution.message ? (
        <span className="text-warning">{resolution.message}</span>
      ) : null}
      {error ? <span className="text-destructive-foreground">{error}</span> : null}
    </span>
  );
}
