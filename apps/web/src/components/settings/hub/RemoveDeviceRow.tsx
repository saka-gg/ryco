import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import type { EnvironmentId } from "@ryco/contracts";
import { useState } from "react";

import { useTranslation } from "../../../i18n";
import { useHostedDirectory } from "../../hostedHub/directory/useHostedDirectory";
import { HostedNodeRevokeDialog } from "../../hostedHub/HostedNodeRevokeDialog";
import { Button } from "../../ui/button";
import { SettingsRow } from "../settingsLayout";

/** Taking a device off the account, for its owner. An offline one goes the same way. */
export function RemoveDeviceRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const t = useTranslation(settingsHubMessages);
  const { nodes, isOwner, revoke } = useHostedDirectory();
  const [open, setOpen] = useState(false);
  const node = nodes.find((entry) => entry.environmentId === environmentId);
  if (!node || !isOwner || node.revokedAt !== null) return null;
  return (
    <>
      <SettingsRow
        title={t("device.remove")}
        description={t("device.removeDescription")}
        control={
          <Button size="xs" variant="destructive-outline" onClick={() => setOpen(true)}>
            {t("device.removeAction")}
          </Button>
        }
      />
      <HostedNodeRevokeDialog
        node={node}
        open={open}
        onOpenChange={setOpen}
        onRevoke={() => revoke(node)}
      />
    </>
  );
}
