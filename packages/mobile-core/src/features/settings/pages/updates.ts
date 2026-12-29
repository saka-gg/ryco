import {
  describeDeviceCard,
  describeRunResult,
  isRunActive,
  nextRunParticipants,
  runProgress,
  updateEverythingDeviceEntries,
  updateEverythingPlanSummary,
  type UpdateDeviceCardView,
  type UpdateEverythingRunParticipants,
} from "@ryco/client-runtime/updates/view";

import { machineText } from "../machineSettings.ts";
import {
  buttonRow,
  noteRow,
  plainRow,
  type PageRow,
  type PageSection,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";

/** Every machine's Ryco and agent CLIs, brought up to date in one go, with each one's progress. */
export function updatesPage({ settings }: SettingsCore): SettingsPage {
  const { runner, plan, subscribe, start, stopped, dismiss } = settings.updates;
  /** A machine that loses its connection in the middle of a run still counts. */
  let participants: UpdateEverythingRunParticipants | null = null;

  const chatsStopped = (ids: ReadonlyArray<string> | null) => {
    const t = machineText();
    const machines = plan().devices.filter(
      (device) =>
        (ids === null || ids.includes(device.environmentId)) &&
        device.runningChatCount > 0 &&
        !device.continuesChatsAfterRestart,
    );
    return machines.length === 0
      ? null
      : {
          title: t("updates.stopChats"),
          message: t("updates.stopChatsDetail", {
            machines: machines.map(({ label }) => label).join(", "),
          }),
          confirmLabel: t("updates.update"),
        };
  };

  const machineSection = (card: UpdateDeviceCardView, busy: boolean): PageSection => {
    const t = machineText();
    const id = (name: string) => `${card.environmentId}.${name}`;
    const { version, status } = card;
    const rows: PageRow[] = [];
    if (version !== null) {
      rows.push(
        plainRow({
          id: id("ryco"),
          symbol: "desktopcomputer",
          label: "Ryco",
          value:
            version.kind === "current" ? version.version : `${version.from ?? "?"} → ${version.to}`,
          detail: version.kind === "current" ? t("updates.upToDate") : null,
        }),
      );
    }
    for (const provider of card.providers) {
      rows.push(
        plainRow({
          id: id(provider.key),
          symbol: "terminal",
          label: provider.name,
          value: `${provider.from ?? "?"} → ${provider.to ?? t("updates.latest")}`,
        }),
      );
    }
    if (status !== null) {
      const text = status.message ? `${status.label} · ${status.message}` : status.label;
      rows.push(noteRow(id("status"), text, { tone: "plain", isBusy: status.active }));
      status.failures.forEach((failure, index) =>
        rows.push(noteRow(id(`failure.${index}`), failure, { tone: "danger" })),
      );
    }
    for (const item of card.manual) {
      rows.push(
        noteRow(
          id(`manual.${item.key}`),
          item.command ? t("updates.run", { text: item.text, command: item.command }) : item.text,
        ),
      );
    }
    if (card.canUpdate && !busy) {
      rows.push(
        buttonRow({
          id: id("update"),
          symbol: "arrow.down.circle",
          label: t("updates.updateMachine"),
          confirm: chatsStopped([card.environmentId]),
          act: () => start({ environmentIds: [card.environmentId] }),
        }),
      );
    }
    return {
      id: card.environmentId,
      title: card.installationLabel ? `${card.label} · ${card.installationLabel}` : card.label,
      footer: [card.chatWarning, ...card.notes].filter(Boolean).join("\n") || null,
      rows,
    };
  };

  return {
    read: () => {
      const t = machineText();
      const now = plan();
      const { run, running, checking, result } = runner.getSnapshot();
      const busy = running || isRunActive(run);
      participants = nextRunParticipants(participants, run);
      const progress = run !== null && busy ? runProgress(run, participants) : null;
      const reason = stopped();
      const ended = describeRunResult(result);
      const outcome = running
        ? null
        : reason !== null
          ? { text: reason, isError: true }
          : ended && {
              text: [ended.title, ended.description].filter(Boolean).join("\n"),
              isError: ended.tone === "error",
            };
      return {
        title: t("updates.title"),
        sections: [
          {
            id: "all",
            footer: busy ? t("updates.keepsRunning") : null,
            rows: [
              noteRow(
                "summary",
                progress
                  ? t("updates.progress", { done: progress.done, total: progress.total })
                  : checking
                    ? t("updates.checking")
                    : updateEverythingPlanSummary(now),
                { tone: "plain", isBusy: busy || checking },
              ),
              buttonRow({
                id: "update-everything",
                symbol: "arrow.down.circle",
                label: busy ? t("updates.updating") : t("updates.title"),
                isEnabled: now.hasWork && !busy,
                confirm: chatsStopped(null),
                act: () => start(),
              }),
              buttonRow({
                id: "check",
                symbol: "arrow.clockwise",
                label: t("updates.check"),
                isEnabled: !checking && !busy,
                act: () => void runner.checkAll(),
              }),
            ],
          },
          ...(outcome === null
            ? []
            : [
                {
                  id: "outcome",
                  rows: [
                    noteRow("outcome", outcome.text, {
                      tone: outcome.isError ? "danger" : "plain",
                    }),
                    buttonRow({
                      id: "dismiss",
                      label: t("updates.dismiss"),
                      act: () => dismiss(),
                    }),
                  ],
                },
              ]),
          ...updateEverythingDeviceEntries(now, run)
            .map((entry) => machineSection(describeDeviceCard(entry), busy))
            .filter(({ rows, footer }) => rows.length > 0 || footer !== null),
        ],
      };
    },
    subscribe,
    refresh: () => runner.checkAll(),
  };
}
