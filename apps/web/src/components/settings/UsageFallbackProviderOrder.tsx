import {
  moveUsageFallbackProvider,
  setUsageFallbackProviderExcluded,
  usageFallbackProviderRows,
} from "@ryco/client-runtime/state/settings/usageFallbackSettings";
import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useServerConfig } from "../../rpc/serverState";
import { useSettingsEditingScope, useSettingsTarget } from "../../settingsTarget";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { isNodeSettingsTargetReadOnly } from "./settingsSections.logic";

/**
 * Which providers a new thread may fall back to when its default's account is out of usage, and
 * in which order (`usageFallbackProviders`). Stored on each node: it names that node's provider
 * instances. Shown while the node offers or switches to another provider.
 */
export function UsageFallbackProviderOrder() {
  const serverConfig = useServerConfig();
  const value = useSettings((settings) => settings.usageFallbackProviders);
  const mode = useSettings((settings) => settings.newThreadsProviderFallback);
  const { updateSettings } = useUpdateSettings();
  const settingsTarget = useSettingsTarget();
  const editingScope = useSettingsEditingScope();
  if (serverConfig?.environment.capabilities.usageLimitProviderFallback !== true || mode === "off")
    return null;
  const disabled = isNodeSettingsTargetReadOnly(editingScope, settingsTarget);
  const rows = usageFallbackProviderRows(serverConfig.providers, value);
  const customized = value.order.length > 0 || value.excluded.length > 0;
  return (
    <SettingsRow
      title="Fallback providers"
      description="The order in which new threads try other providers. Turn one off to never use it as a fallback. A provider is skipped while it is off, signed out, failing its check, out of usage, or unable to run the thread as configured (Agent Control, Auto, Plan or Ask)."
      owner="node"
      resetAction={
        !disabled && customized ? (
          <SettingResetButton
            label="fallback providers"
            onClick={() =>
              updateSettings({
                usageFallbackProviders: DEFAULT_UNIFIED_SETTINGS.usageFallbackProviders,
              })
            }
          />
        ) : null
      }
    >
      <ol className="mt-2 flex flex-col gap-1" aria-label="Fallback providers">
        {rows.map((row, index) => (
          <li key={row.instanceId} className="flex items-center gap-2 text-sm">
            <span className="w-5 text-right text-muted-foreground tabular-nums">{index + 1}</span>
            <span className={row.excluded ? "flex-1 text-muted-foreground line-through" : "flex-1"}>
              {row.label}
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={disabled || index === 0}
              aria-label={`Move ${row.label} up`}
              onClick={() =>
                updateSettings({
                  usageFallbackProviders: moveUsageFallbackProvider(
                    rows,
                    value,
                    row.instanceId,
                    -1,
                  ),
                })
              }
            >
              <ChevronUpIcon />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={disabled || index === rows.length - 1}
              aria-label={`Move ${row.label} down`}
              onClick={() =>
                updateSettings({
                  usageFallbackProviders: moveUsageFallbackProvider(rows, value, row.instanceId, 1),
                })
              }
            >
              <ChevronDownIcon />
            </Button>
            <Switch
              checked={!row.excluded}
              disabled={disabled}
              aria-label={`Use ${row.label} as a fallback`}
              onCheckedChange={(checked) =>
                updateSettings({
                  usageFallbackProviders: setUsageFallbackProviderExcluded(
                    value,
                    row.instanceId,
                    !checked,
                  ),
                })
              }
            />
          </li>
        ))}
      </ol>
    </SettingsRow>
  );
}
