import { useState } from "react";
import { ENVIRONMENT_MACHINE_KINDS, type EnvironmentMachineKind } from "@ryco/contracts";
import { settingsDevicesMessages } from "@ryco/client-runtime/i18n/messages/settingsDevices";
import { resolveEnvironmentMachineKind } from "@ryco/shared/environmentIcon";
import { updateEnvironmentServerSettings } from "../../environments/runtime";
import { useTranslation } from "../../i18n";
import { useSettingsTarget } from "../../settingsTarget";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Select, SelectTrigger, SelectPopup, SelectItem } from "../ui/select";
import { SETTINGS_CONTROL_WIDTH, SettingsRow } from "./settingsLayout";

export function DeviceIconPicker() {
  const t = useTranslation(settingsDevicesMessages);
  const target = useSettingsTarget();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!target) return null;
  const config = target.serverConfig;
  const supported = config?.environment.capabilities.environmentIcon === true;
  const allowed =
    target.connected && target.canManage !== false && target.canMutate !== false && supported;
  const kind = resolveEnvironmentMachineKind(config);
  const current = config?.settings.environmentIcon ?? "automatic";
  const save = async (value: EnvironmentMachineKind | "automatic" | null) => {
    if (!allowed || pending || value === null) return;
    setPending(true);
    setError(null);
    try {
      await updateEnvironmentServerSettings(target.environmentId, {
        environmentIcon: value === "automatic" ? null : value,
      });
    } catch {
      setError(t("icon.saveFailed", { device: target.nodeLabel }));
    } finally {
      setPending(false);
    }
  };
  return (
    <SettingsRow
      title={t("icon.title")}
      scope={target.nodeLabel}
      description={t("icon.description")}
      control={
        <Select<EnvironmentMachineKind | "automatic">
          value={current}
          disabled={!allowed || pending}
          onValueChange={save}
        >
          <SelectTrigger
            size="sm"
            aria-label={t("icon.selectLabel", { device: target.nodeLabel })}
            className={SETTINGS_CONTROL_WIDTH.md}
          >
            <span className="flex min-w-0 items-center gap-2">
              <EnvironmentMachineIcon kind={kind} className="size-4" />
              <span className="truncate">
                {current === "automatic"
                  ? t("icon.automaticWithKind", { kind: t(`machineKind.${kind}`) })
                  : t(`machineKind.${kind}`)}
              </span>
            </span>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value="automatic">{t("icon.automatic")}</SelectItem>
            {ENVIRONMENT_MACHINE_KINDS.map((value) => (
              <SelectItem key={value} value={value}>
                <span className="flex items-center gap-2">
                  <EnvironmentMachineIcon kind={value} className="size-4" />
                  {t(`machineKind.${value}`)}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
      status={
        error ? (
          <span role="alert">{error}</span>
        ) : !target.connected ? (
          <span>{t("icon.disconnected", { device: target.nodeLabel })}</span>
        ) : !supported ? (
          <span>{t("icon.unsupported")}</span>
        ) : !allowed ? (
          <span>{t("icon.notAllowed")}</span>
        ) : undefined
      }
    />
  );
}
