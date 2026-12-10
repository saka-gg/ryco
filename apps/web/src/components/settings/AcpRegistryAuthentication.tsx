import { settingsProvidersMessages } from "@ryco/client-runtime/i18n/messages/settingsProviders";
import { useEffect, useRef, useState } from "react";
import {
  type AcpAgentSource,
  type AcpRegistryAuthMethod,
  type ProviderInstanceId,
  WS_METHODS,
} from "@ryco/contracts";
import { readEnvironmentApi } from "../../environmentApi";
import { useTranslation } from "../../i18n";
import { ensureLocalApi } from "../../localApi";
import { useSettingsTarget } from "../../settingsTarget";
import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { hostedCapabilityCopy } from "../../hostedHub/switchTarget";
import { Button } from "../ui/button";
import { errorMessage } from "~/lib/errorMessage";

function AcpRegistryAuthenticationContent({
  instanceId,
  source,
}: {
  readonly instanceId: ProviderInstanceId;
  readonly source: AcpAgentSource;
}) {
  const t = useTranslation(settingsProvidersMessages);
  const target = useSettingsTarget();
  const capability = useHostedRpcCapability(
    WS_METHODS.serverAuthenticateAcpRegistry,
    target?.environmentId ?? null,
  );
  const server = target
    ? readEnvironmentApi(target.environmentId)?.server
    : ensureLocalApi().server;
  const allowed =
    capability.allowed &&
    (!target || (target.connected && target.canManage !== false && target.canMutate !== false));
  const [methods, setMethods] = useState<ReadonlyArray<AcpRegistryAuthMethod> | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    return () => {
      generation.current = current + 1;
    };
  }, []);

  const run = async (methodId?: string) => {
    if (!server || !allowed || busy) return;
    const current = generation.current;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      if (methodId === undefined) {
        if (!server.getAcpRegistryAuthMethods) throw new Error(t("acpAuth.discoveryUnsupported"));
        const result = await server.getAcpRegistryAuthMethods({ instanceId });
        if (generation.current === current) {
          setMethods(result);
          if (result.length === 0) setMessage(t("acpAuth.noMethods"));
        }
      } else {
        const method = methods?.find((entry) => entry.id === methodId);
        if (!method || method.type === "env_var" || method.type === "terminal") return;
        if (!server.authenticateAcpRegistry) throw new Error(t("acpAuth.unsupported"));
        const result = await server.authenticateAcpRegistry({ instanceId, methodId });
        if (generation.current === current) {
          if (!result.authenticated) throw new Error(t("acpAuth.incomplete"));
          setMessage(t("acpAuth.completed"));
        }
      }
    } catch (cause) {
      if (generation.current === current) setError(errorMessage(cause, t("acpAuth.failed")));
    } finally {
      if (generation.current === current) setBusy(false);
    }
  };

  return (
    <div className="grid gap-3">
      <div className="space-y-1">
        <p className="text-xs font-medium">{t("acpAuth.title")}</p>
        <p className="text-xs text-muted-foreground">
          {source === "local" ? t("acpAuth.descriptionLocal") : t("acpAuth.descriptionRegistry")}
        </p>
      </div>
      <Button size="xs" variant="outline" disabled={!allowed || busy} onClick={() => void run()}>
        {busy ? t("acpAuth.working") : t("acpAuth.check")}
      </Button>
      {methods?.map((method) => (
        <div key={method.id} className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium">{method.name}</p>
            {method.description ? (
              <p className="text-xs text-muted-foreground">{method.description}</p>
            ) : null}
            {method.type === "env_var" ? (
              <div className="mt-1 space-y-1 text-xs text-muted-foreground">
                <p>{t("acpAuth.envVars")}</p>
                {method.variables?.map((variable) => (
                  <p key={variable.name}>
                    <code>{variable.name}</code>
                    {variable.label ? ` — ${variable.label}` : ""}
                    {variable.optional
                      ? ` (${t("acpAuth.optional")})`
                      : ` (${t("acpAuth.required")})`}
                    {variable.secret ? ` · ${t("acpAuth.sensitive")}` : ""}
                  </p>
                ))}
              </div>
            ) : method.type === "terminal" ? (
              <p className="mt-1 text-xs text-muted-foreground">{t("acpAuth.terminal")}</p>
            ) : null}
          </div>
          {method.type !== "env_var" && method.type !== "terminal" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!allowed || busy}
              onClick={() => void run(method.id)}
            >
              {t("acpAuth.signIn")}
            </Button>
          ) : null}
        </div>
      ))}
      {message ? (
        <p role="status" className="text-xs text-muted-foreground">
          {message}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {!allowed ? (
        <p className="text-xs text-muted-foreground">
          {hostedCapabilityCopy(capability, target?.nodeLabel) ?? t("acpAuth.blocked")}
        </p>
      ) : null}
    </div>
  );
}

export function AcpRegistryAuthentication(props: {
  readonly instanceId: ProviderInstanceId;
  readonly installationKey: string;
  readonly source?: AcpAgentSource;
}) {
  const target = useSettingsTarget();
  return (
    <AcpRegistryAuthenticationContent
      key={`${target?.environmentId ?? "primary"}:${props.instanceId}:${props.installationKey}`}
      instanceId={props.instanceId}
      source={props.source ?? "registry"}
    />
  );
}
