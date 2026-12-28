import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import { EnvironmentId } from "@ryco/contracts";
import type { HubAppNode } from "@ryco/contracts/hub-apps";
import { useEffect, useId, useState } from "react";

import { appEnvironmentId, retainHubNode, useThisDeviceId } from "../../../hostedHub/hubDirectory";
import { useEnvironmentSettingsTarget } from "../../../hooks/useEnvironmentSettingsTarget";
import { useTranslation } from "../../../i18n";
import { cn } from "../../../lib/utils";
import { SettingsEditingScopeProvider, SettingsTargetProvider } from "../../../settingsTarget";
import { DeviceIcon } from "../../DeviceIcon";
import { HubAppDeviceSwitch } from "../../hostedHub/apps/HubAppDeviceStatus";
import { HubApps } from "../../hostedHub/apps/HubApps";
import { HUB_DISCLOSURE_CLASS_NAME, HUB_IN_SETTINGS_PROPS } from "../../hostedHub/shell/HubSection";
import { Button } from "../../ui/button";
import { DisclosureChevron } from "../../ui/DisclosureChevron";
import { DisclosureRegion } from "../../ui/DisclosureRegion";
import { HubAppsDeviceRows } from "../HubAppsSettings";
import { SettingsEmpty, SettingsSection, SETTINGS_INSET_CLASS } from "../settingsLayout";

/**
 * Settings → Connected apps with a Hub account on this computer: the account's
 * apps, connecting another, and every device's own switch and limits
 * (`docs/hub-apps.md`). Without one, the page shows the chosen device's alone.
 */
export function ConnectedAppsSettings() {
  return (
    <div {...HUB_IN_SETTINGS_PROPS}>
      <HubApps renderDevices={(nodes) => <AppDeviceLimits nodes={nodes} />} />
    </div>
  );
}

function AppDeviceLimits({ nodes }: { readonly nodes: ReadonlyArray<HubAppNode> }) {
  const t = useTranslation(settingsHubMessages);
  return (
    <SettingsSection title={t("apps.devices")} description={t("apps.devicesDescription")}>
      {nodes.length === 0 ? (
        <SettingsEmpty title={t("apps.noDevices")} />
      ) : (
        <ul role="list" className="divide-y divide-border/60">
          {nodes.map((node) => (
            <AppDevice key={node.nodeId} node={node} />
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

function AppDevice({ node }: { readonly node: HubAppNode }) {
  const t = useTranslation(settingsHubMessages);
  const [open, setOpen] = useState(false);
  // Stays once it was opened, so that it can close and is not read again.
  const [opened, setOpened] = useState(false);
  const regionId = useId();
  const thisComputer = useThisDeviceId() === node.environmentId;
  // Limits are the device's own settings: there once it takes apps and answers.
  const limited = node.role === "owner" && node.status === "on";
  return (
    <li>
      <div className={cn("flex min-w-0 items-center gap-3 py-3", SETTINGS_INSET_CLASS)}>
        <span
          aria-hidden
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted",
            node.status === "offline" && "text-muted-foreground",
          )}
        >
          <DeviceIcon
            environmentId={EnvironmentId.make(node.environmentId)}
            label={node.label}
            className="size-4"
          />
        </span>
        <HubAppDeviceSwitch
          node={node}
          title={
            <span className="flex min-w-0 items-center gap-2 font-medium text-[13px]">
              <span className="truncate">{node.label}</span>
              {thisComputer ? (
                <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10.5px] text-muted-foreground">
                  {t("devices.thisComputer")}
                </span>
              ) : null}
            </span>
          }
          className="flex-1"
        />
        {limited ? (
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={open}
            aria-controls={regionId}
            aria-label={t("apps.limitsLabel", { device: node.label })}
            onClick={() => {
              setOpened(true);
              setOpen((value) => !value);
            }}
          >
            {t("apps.limits")}
            <DisclosureChevron open={open} />
          </Button>
        ) : null}
      </div>
      <div id={regionId}>
        <DisclosureRegion open={open} className={HUB_DISCLOSURE_CLASS_NAME}>
          {opened ? <DeviceLimits node={node} /> : null}
        </DisclosureRegion>
      </div>
    </li>
  );
}

/** The device's own settings about apps, on the device itself. */
function DeviceLimits({ node }: { readonly node: HubAppNode }) {
  const t = useTranslation(settingsHubMessages);
  const environmentId = appEnvironmentId(EnvironmentId.make(node.environmentId));
  const { target } = useEnvironmentSettingsTarget(environmentId);
  // Held while it is open: a device nothing else needs is connected for it.
  useEffect(() => retainHubNode(environmentId), [environmentId]);
  if (target?.connected !== true) {
    return (
      <p className={cn("pb-3.5 text-muted-foreground text-xs", SETTINGS_INSET_CLASS)}>
        {t("apps.waitsForDevice", { device: node.label })}
      </p>
    );
  }
  return (
    <div className="border-border/60 border-t bg-muted/25">
      <SettingsEditingScopeProvider value="node">
        <SettingsTargetProvider value={target}>
          <HubAppsDeviceRows disabled={target.canMutate === false} disabledReason={null} />
        </SettingsTargetProvider>
      </SettingsEditingScopeProvider>
    </div>
  );
}
