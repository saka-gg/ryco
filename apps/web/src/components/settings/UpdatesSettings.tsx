import { settingsUpdatesMessages } from "@ryco/client-runtime/i18n/messages/settingsUpdates";
import { ArrowUpCircleIcon, LoaderIcon, MonitorSmartphoneIcon, RefreshCwIcon } from "lucide-react";

import { useTranslation } from "../../i18n";
import { useNodeUpdateState, useUpdateEverything } from "../../updates/useUpdateEverything";
import { Button } from "../ui/button";
import { UpdateDeviceCard } from "../updates/UpdateDeviceCard";
import { useRunParticipants } from "../updates/useRunParticipants";
import {
  describeDeviceCard,
  describeRunResult,
  isRunActive,
  nodeUpdateMetaLabel,
  runProgress,
  updateEverythingDeviceEntries,
  updateEverythingPlanSummary,
  updateEverythingSubtitle,
  type UpdateEverythingDeviceEntry,
  type UpdateResultTone,
} from "../updates/updateEverything.logic";
import { AutomaticUpdatesSettings } from "./AutomaticUpdatesSettings";
import {
  SETTINGS_CARD_RADIUS_CLASS,
  SettingsCard,
  SettingsEmpty,
  SettingsNotice,
  SettingsPageContainer,
  SettingsSection,
  SettingsToolbar,
} from "./settingsLayout";
import { useRelativeLabelTick } from "../../hooks/useRelativeTimeTick";

const NOTICE_TONE: Readonly<Record<UpdateResultTone, "info" | "warning" | "error">> = {
  success: "info",
  warning: "warning",
  error: "error",
};

function UpdatesSettingsDevice({
  entry,
  busy,
  onUpdate,
}: {
  entry: UpdateEverythingDeviceEntry;
  busy: boolean;
  onUpdate: () => void;
}) {
  const t = useTranslation(settingsUpdatesMessages);
  const nodeUpdate = useNodeUpdateState(entry.environmentId);
  const checkedAtMs = nodeUpdate?.checkedAt ? Date.parse(nodeUpdate.checkedAt) : undefined;
  const nowMs = useRelativeLabelTick([checkedAtMs]);
  const view = describeDeviceCard(entry);
  return (
    <UpdateDeviceCard
      view={view}
      meta={nodeUpdateMetaLabel(nodeUpdate, nowMs)}
      className={`${SETTINGS_CARD_RADIUS_CLASS} bg-card px-4 py-3 text-card-foreground shadow-xs/5 dark:border-border/60`}
      action={
        view.canUpdate && !busy ? (
          <Button
            size="xs"
            variant="outline"
            aria-label={t("device.updateLabel", { device: view.label })}
            className="ml-1"
            onClick={onUpdate}
          >
            {t("device.update")}
          </Button>
        ) : null
      }
    />
  );
}

/**
 * Settings → Updates: every device this app reaches with what one click would
 * update there, a run for one device or all of them, and a fresh check.
 */
export function UpdatesSettings() {
  const t = useTranslation(settingsUpdatesMessages);
  const controller = useUpdateEverything();
  const { plan, run } = controller;
  const entries = updateEverythingDeviceEntries(plan, run);
  const active = isRunActive(run);
  const busy = controller.running || active;
  const participants = useRunParticipants(run);
  const progress = run !== null && active ? runProgress(run, participants) : null;
  const outcome = run !== null && !active ? describeRunResult(controller.result) : null;

  return (
    <SettingsPageContainer>
      <SettingsToolbar
        actions={
          <>
            <Button
              size="xs"
              variant="outline"
              disabled={controller.checking}
              onClick={() => void controller.checkAll()}
            >
              {controller.checking ? <LoaderIcon className="animate-spin" /> : <RefreshCwIcon />}
              {controller.checking ? t("toolbar.checking") : t("toolbar.check")}
            </Button>
            <Button size="xs" disabled={!plan.hasWork || busy} onClick={() => controller.start()}>
              {busy ? <LoaderIcon className="animate-spin" /> : <ArrowUpCircleIcon />}
              {busy ? t("toolbar.updating") : t("toolbar.updateAll")}
            </Button>
          </>
        }
      >
        <span aria-live="polite">
          {progress
            ? t("toolbar.progress", { done: progress.done, total: progress.total })
            : updateEverythingPlanSummary(plan)}
        </span>
      </SettingsToolbar>
      {outcome ? (
        <SettingsNotice
          tone={NOTICE_TONE[outcome.tone]}
          title={outcome.title}
          role="status"
          action={
            <Button size="xs" variant="ghost" onClick={() => controller.dismissRun()}>
              {t("outcome.dismiss")}
            </Button>
          }
        >
          {outcome.description}
        </SettingsNotice>
      ) : null}
      <SettingsSection title={t("devices.title")} description={updateEverythingSubtitle(plan)} bare>
        {entries.length === 0 ? (
          <SettingsCard>
            <SettingsEmpty
              icon={<MonitorSmartphoneIcon />}
              title={t("devices.emptyTitle")}
              description={t("devices.emptyDescription")}
            />
          </SettingsCard>
        ) : (
          <div className="flex flex-col gap-2">
            {entries.map((entry) => (
              <UpdatesSettingsDevice
                key={entry.environmentId}
                entry={entry}
                busy={busy}
                onUpdate={() => controller.start({ environmentIds: [entry.environmentId] })}
              />
            ))}
          </div>
        )}
      </SettingsSection>
      <AutomaticUpdatesSettings entries={entries} />
    </SettingsPageContainer>
  );
}
