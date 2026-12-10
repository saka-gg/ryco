import { settingsDevicesMessages } from "@ryco/client-runtime/i18n/messages/settingsDevices";
import { DeviceIconPicker } from "./DeviceIconPicker";
import { useState } from "react";
import { useTranslation } from "../../i18n";
import { usePrimaryEnvironmentDescriptor } from "../../environments/primary";
import { useDesktopWorkspaceState } from "../../platform/desktopWorkspace";
import { useHostedHubStore, hostedHubController } from "../../hostedHub/state";
import { useSettingsTarget } from "../../settingsTarget";
import { isElectron, isHostedHubMode } from "../../env";
import { HostedNodeRenameDialog } from "../hostedHub/HostedNodeRenameDialog";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/** The Hub owns custom names; direct and relay connections retain their stable IDs. */
export function DeviceIdentitySettings() {
  const t = useTranslation(settingsDevicesMessages);
  const target = useSettingsTarget();
  const primary = usePrimaryEnvironmentDescriptor();
  const workspace = useDesktopWorkspaceState();
  const nodes = useHostedHubStore((state) => state.nodes);
  const [renaming, setRenaming] = useState(false);
  if (!target) return null;
  const catalogId =
    isElectron && target.environmentId === primary?.environmentId
      ? workspace.localEnvironmentId
      : target.environmentId;
  const desktopMachine = workspace.machines.find((machine) => machine.environmentId === catalogId);
  const hostedNode = nodes.find((node) => node.environmentId === catalogId);
  const canRename = isElectron
    ? desktopMachine?.canRename === true &&
      Boolean(window.desktopBridge?.renameDesktopWorkspaceDevice)
    : isHostedHubMode() && hostedNode?.effectiveRole === "owner" && hostedNode.revokedAt === null;
  const rename = async (label: string) => {
    if (isElectron && desktopMachine && window.desktopBridge?.renameDesktopWorkspaceDevice) {
      await window.desktopBridge.renameDesktopWorkspaceDevice({
        environmentId: desktopMachine.environmentId,
        label,
      });
    } else if (isHostedHubMode() && hostedNode) {
      // Loaded on demand: the Hub API (and its E2EE crypto) must not ship with
      // the Settings chunk of standard and desktop builds.
      const { hostedHubApi } = await import("../../hostedHub/api");
      await hostedHubApi.renameNode(hostedNode.id, label);
      await hostedHubController.refreshDirectory();
    } else {
      throw new Error(t("identity.renameNeedsHub"));
    }
  };
  return (
    <SettingsSection title={t("identity.title")} owner="node">
      <SettingsRow
        title={t("identity.name")}
        scope={target.nodeLabel}
        description={t("identity.description")}
        control={
          <>
            <span className="min-w-0 truncate text-[13px] text-muted-foreground">
              {target.nodeLabel}
            </span>
            {canRename ? (
              <Button size="xs" variant="outline" onClick={() => setRenaming(true)}>
                {t("identity.rename")}
              </Button>
            ) : null}
          </>
        }
        status={
          !canRename ? (
            <span>
              {catalogId && (desktopMachine || hostedNode)
                ? t("identity.ownerOnly")
                : t("identity.needsHub")}
            </span>
          ) : undefined
        }
      />
      <DeviceIconPicker key={target.environmentId} />
      {canRename && (
        <HostedNodeRenameDialog
          key={target.environmentId}
          node={{ label: target.nodeLabel }}
          open={renaming}
          onOpenChange={setRenaming}
          onRename={rename}
        />
      )}
    </SettingsSection>
  );
}
