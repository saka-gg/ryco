import type { DesktopCliCommandState } from "@ryco/contracts";
import { useEffect, useState } from "react";

import { desktopInvokeErrorMessage } from "~/lib/desktopInvokeError";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsProjectsMessages } from "@ryco/client-runtime/i18n/messages/settingsProjects";
import { useTranslation } from "../../i18n";

function describe(
  state: DesktopCliCommandState,
  t: Translator<typeof settingsProjectsMessages.source>,
): string {
  const name = state.commandName;
  if (state.shadowedBy) return t("cli.shadowed", { name, path: state.shadowedBy });
  if (state.installedPath === null) return t("cli.notInstalled", { name });
  return state.onPath
    ? t("cli.installed", { path: state.installedPath })
    : t("cli.notOnPath", { name, path: state.installedPath });
}

/** Installs the desktop app's `ryco` command (macOS and Linux, installed app only). */
export function CliCommandSettings({ scope }: { scope: string }) {
  const t = useTranslation(settingsProjectsMessages);
  const api = window.desktopBridge?.cliCommand;
  const [state, setState] = useState<DesktopCliCommandState | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void api
      ?.getState()
      .then((value) => {
        if (live) setState(value);
      })
      .catch(() => {
        if (live) setError(t("cli.readFailed"));
      });
    return () => {
      live = false;
    };
  }, [api, t]);
  if (!api || (state !== null && !state.supported)) return null;
  if (state === null && error === null) return null;
  const installed = state?.installedPath != null;
  const change = (action: "install" | "uninstall") => {
    setPending(true);
    setError(null);
    void api[action]()
      .then(setState)
      .catch((cause: unknown) => {
        setError(desktopInvokeErrorMessage(cause, t("cli.failed")));
      })
      .finally(() => setPending(false));
  };
  return (
    <SettingsSection title={t("cli.title")}>
      <SettingsRow
        title={t("cli.command")}
        owner="client"
        scope={scope}
        description={state ? describe(state, t) : undefined}
        status={error ? <span role="alert">{error}</span> : undefined}
        control={
          state ? (
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              aria-label={t(installed ? "cli.removeAria" : "cli.installAria", {
                name: state.commandName,
              })}
              onClick={() => change(installed ? "uninstall" : "install")}
            >
              {installed ? t("cli.remove") : t("cli.install")}
            </Button>
          ) : undefined
        }
      />
    </SettingsSection>
  );
}
