import { settingsDataMessages } from "@ryco/client-runtime/i18n/messages/settingsData";
import { useShallow } from "zustand/react/shallow";
import { useSettingsTarget, useSettingsEditingScope } from "../../settingsTarget";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { useTranslation } from "../../i18n";
import { selectProjectsAcrossEnvironments, useStore } from "../../store";
import { openSessionImportDialog } from "../sessionImport/sessionImportDialogStore";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { SessionImportPanel } from "./SessionImportPanel";
import { useSessionImportAccess } from "./sessionImportAccess";
import { excludeChatProjects } from "@ryco/shared/projectKind";
export function SessionImportSettings() {
  const t = useTranslation(settingsDataMessages);
  const target = useSettingsTarget();
  const scope = useSettingsEditingScope();
  const tier = usePresentationTier();
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const { allowed, client } = useSessionImportAccess(target);
  if (tier === "phone" || scope === "client" || !target) return null;
  return (
    <SettingsSection
      title={t("import.title")}
      description={t("import.description", { device: target.nodeLabel })}
      owner="node"
    >
      <SettingsRow
        title={t("import.wholeProjects")}
        description={t("import.wholeProjectsDescription")}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={!allowed}
            onClick={() => openSessionImportDialog({ environmentId: target.environmentId })}
          >
            {t("import.projectsButton")}
          </Button>
        }
      />
      <SessionImportPanel
        key={target.environmentId}
        nodeLabel={target.nodeLabel}
        allowed={allowed}
        // Imports land in a real project; chats are not import targets.
        projects={excludeChatProjects(projects).filter(
          (project) => project.environmentId === target.environmentId,
        )}
        providerOptions={target.serverConfig?.providers ?? []}
        client={client}
      />
    </SettingsSection>
  );
}
