import { settingsAccountMessages } from "@ryco/client-runtime/i18n/messages/settingsAccount";
import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import type { EnvironmentId } from "@ryco/contracts";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "../../../i18n";
import {
  retainDesktopWorkspaceProviderScope,
  useDesktopWorkspaceState,
} from "../../../platform/desktopWorkspace";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { desktopWorkspaceMachineTrustPresentation } from "../hubStatus";
import { SettingsRow } from "../settingsLayout";

/** How long a device just verified stays connected to fill its first lists. */
const VERIFICATION_METADATA_BOOTSTRAP_MS = 10_000;

/**
 * How the connection to a device of the account is protected, and checking the
 * device's key by hand: main prepares an attempt, the device shows an approval
 * code, and the code entered here has to fit it (`docs/relay-e2ee-protocol.md`).
 */
export function DeviceTrustRow({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const t = useTranslation(settingsHubMessages);
  const accountT = useTranslation(settingsAccountMessages);
  const workspace = useDesktopWorkspaceState();
  const machine = workspace.machines.find((entry) => entry.environmentId === environmentId);
  const [handle, setHandle] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const handleRef = useRef<string | null>(null);
  const bridge = window.desktopBridge;

  const keep = (next: string | null) => {
    handleRef.current = next;
    setHandle(next);
    setCode("");
  };
  const release = async (attempt: string) => {
    await bridge?.cancelDesktopWorkspaceVerification?.(attempt).catch(() => undefined);
  };
  // An attempt that is left open ends with the row.
  useEffect(
    () => () => {
      if (handleRef.current !== null) {
        void window.desktopBridge
          ?.cancelDesktopWorkspaceVerification?.(handleRef.current)
          .catch(() => undefined);
      }
    },
    [],
  );

  if (!machine) return null;
  const { nodeId } = machine;
  const presentation = desktopWorkspaceMachineTrustPresentation(accountT, {
    nativeTrust: machine.nativeTrust,
    online: machine.online,
    connected: machine.connectionState === "connected",
    accountE2ee: workspace.accountE2ee,
  });

  const begin = async () => {
    if (nodeId === null || !bridge?.beginDesktopWorkspaceVerification) return;
    setError(null);
    try {
      if (handleRef.current !== null) await release(handleRef.current);
      const prepared = await bridge.beginDesktopWorkspaceVerification({ nodeId, environmentId });
      keep(prepared.handle);
    } catch {
      setError(t("device.verifyStartFailed"));
    }
  };
  const verify = async () => {
    if (nodeId === null || handle === null || !bridge?.verifyDesktopWorkspaceApproval) return;
    setError(null);
    try {
      await bridge.verifyDesktopWorkspaceApproval({ nodeId, environmentId, payload: code.trim() });
      // A new trust record has no project or thread list yet: connect once to fill them.
      const releaseBootstrap = retainDesktopWorkspaceProviderScope(environmentId);
      globalThis.setTimeout(releaseBootstrap, VERIFICATION_METADATA_BOOTSTRAP_MS);
      await release(handle);
      keep(null);
    } catch {
      setError(t("device.verifyFailed"));
    }
  };

  return (
    <SettingsRow
      title={t("device.trust")}
      description={presentation.label}
      status={error === null ? null : <span className="text-destructive">{error}</span>}
      control={
        presentation.verifyAction === null || nodeId === null || handle !== null ? null : (
          <Button
            size="xs"
            variant={presentation.verifyAction === "verify" ? "default" : "outline"}
            onClick={() => void begin()}
          >
            {t(
              presentation.verifyAction === "verify"
                ? "device.verify"
                : "device.verifyIndependently",
            )}
          </Button>
        )
      }
    >
      {handle === null ? null : (
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            void verify();
          }}
        >
          <Input
            autoFocus
            size="sm"
            value={code}
            aria-label={t("device.verifyCode", { device: label })}
            placeholder={t("device.verifyCode", { device: label })}
            onChange={(event) => setCode(event.currentTarget.value)}
          />
          <Button type="submit" size="sm" disabled={code.trim() === ""}>
            {t("device.verify")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              void release(handle);
              keep(null);
            }}
          >
            {t("device.cancel")}
          </Button>
        </form>
      )}
    </SettingsRow>
  );
}
