import { settingsNotificationsMessages } from "@ryco/client-runtime/i18n/messages/settingsNotifications";
import { useState } from "react";

import { type Translator, useTranslation } from "../../i18n";
import { type LocaleFormatters, useLocaleFormatters } from "../../i18n/formatters";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/**
 * Sample notifications for previewing the toast design from Settings →
 * Diagnostics. Each preset mirrors a real notification archetype the app
 * produces (payload shape, actions, timeouts), so the preview exercises the
 * same rendering paths — none of them touch providers, git, or the network.
 */

type NotificationsTranslator = Translator<typeof settingsNotificationsMessages.source>;

/** What a sample shows its text with: the catalog and the locale's formatters. */
interface SampleText {
  readonly t: NotificationsTranslator;
  readonly formatters: LocaleFormatters;
}

const SAMPLE_SLOW_REQUESTS = [
  { method: "thread/snapshot", requestId: "req_9f2c81d4a6", startedSecondsAgo: 12 },
  { method: "git/status", requestId: "req_c07b3e51fd", startedSecondsAgo: 9 },
] as const;

/** Git's own output, which no interface language changes. */
const SAMPLE_GIT_ERROR_OUTPUT =
  "remote: Permission to sak0a/ryco.git denied to deploy-bot.\nfatal: unable to access 'https://github.com/sak0a/ryco.git/': The requested URL returned error: 403";

/**
 * Mirrors the real update flow (`updateProviderUpdateToast`): the prompt toast
 * itself morphs into the loading and then the success state, rather than a
 * second toast stacking next to a stranded prompt.
 */
function runSampleProviderUpdate(
  promptToastId: ReturnType<typeof toastManager.add>,
  { t }: SampleText,
) {
  toastManager.update(promptToastId, {
    type: "loading",
    title: t("sample.providerUpdate.updating"),
    description: t("sample.providerUpdate.running"),
    timeout: 0,
    // `update` is a shallow merge, so the prompt's "Update" action must be
    // cleared explicitly; the fresh `data` drops the "Settings" secondary.
    actionProps: undefined,
    data: { hideCopyButton: true },
  });
  window.setTimeout(() => {
    toastManager.update(promptToastId, {
      type: "success",
      title: t("sample.providerUpdate.done"),
      description: t("sample.providerUpdate.doneDescription"),
      timeout: 0,
      data: { hideCopyButton: true, dismissAfterVisibleMs: 3_000 },
    });
  }, 1_800);
}

interface NotificationTestPreset {
  readonly value: NotificationTestPresetId;
  readonly fire: (text: SampleText) => void;
}

type NotificationTestPresetId =
  | "provider-update"
  | "pr-checks-passed"
  | "git-push"
  | "git-failed"
  | "git-pull"
  | "slow-requests"
  | "reconnected"
  | "long-error";

const PRESETS: ReadonlyArray<NotificationTestPreset> = [
  {
    value: "provider-update",
    fire: (text) => {
      const { t } = text;
      // Same helper the real prompt goes through, so the preview inherits the
      // helper-owned stacked action layout instead of drifting from it.
      const promptToastId = toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: t("sample.providerUpdate.title"),
          description: t("sample.providerUpdate.description"),
          timeout: 0,
          actionProps: {
            children: t("sample.providerUpdate.update"),
            onClick: () => runSampleProviderUpdate(promptToastId, text),
          },
          actionVariant: "default",
          data: {
            hideCopyButton: true,
            secondaryActionProps: {
              children: t("sample.providerUpdate.settings"),
              onClick: () => useSettingsDialogStore.getState().openSettings("providers"),
            },
            secondaryActionVariant: "outline",
          },
        }),
      );
    },
  },
  {
    value: "pr-checks-passed",
    fire: ({ t }) => {
      toastManager.add({
        type: "success",
        title: t("sample.prChecks.title", { number: 316 }),
        description: t("sample.prChecks.description", { commit: "3273af68e412" }),
        timeout: 6_000,
        actionProps: { children: t("sample.openPr"), onClick: () => undefined },
        data: { actionVariant: "outline" },
      });
    },
  },
  {
    value: "git-push",
    fire: ({ t }) => {
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: t("sample.push.title"),
          description: t("sample.push.description", {
            count: 3,
            branch: "origin/feat/notifications-toasts",
          }),
          timeout: 0,
          actionProps: { children: t("sample.openPr"), onClick: () => undefined },
          actionVariant: "outline",
          data: { dismissAfterVisibleMs: 10_000 },
        }),
      );
    },
  },
  {
    value: "git-failed",
    fire: ({ t }) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("sample.gitFailed.title"),
          description: SAMPLE_GIT_ERROR_OUTPUT,
          timeout: 0,
        }),
      );
    },
  },
  {
    value: "git-pull",
    fire: ({ t }) => {
      void toastManager.promise(
        new Promise((resolve) => {
          window.setTimeout(resolve, 2_400);
        }),
        {
          loading: { title: t("sample.pull.loading") },
          success: {
            title: t("sample.pull.title"),
            description: t("sample.pull.description", { branch: "main", upstream: "origin/main" }),
          },
          error: {
            title: t("sample.pull.failed"),
            description: t("sample.pull.failedDescription"),
          },
        },
      );
    },
  },
  {
    value: "slow-requests",
    fire: ({ t, formatters }) => {
      toastManager.add({
        type: "warning",
        title: t("sample.slow.title"),
        description: t("sample.slow.description", {
          count: SAMPLE_SLOW_REQUESTS.length,
          seconds: 5,
        }),
        timeout: 0,
        data: {
          expandableDescriptionTrigger: true,
          expandableLabels: {
            expand: t("sample.slow.expand"),
            collapse: t("sample.slow.collapse"),
          },
          expandableContent: (
            <ul className="flex flex-col gap-1.5">
              {SAMPLE_SLOW_REQUESTS.map((request) => (
                <li className="flex min-w-0 items-baseline gap-2" key={request.requestId}>
                  <span className="shrink-0 rounded-sm bg-muted px-1 py-0.5 font-mono text-[10px]">
                    {request.method}
                  </span>
                  <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                    {request.requestId}
                  </span>
                  <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                    {formatters.relativeTime(
                      Date.now() - request.startedSecondsAgo * 1000,
                      Date.now(),
                      "narrow",
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ),
        },
      });
    },
  },
  {
    value: "reconnected",
    fire: ({ t, formatters }) => {
      toastManager.add({
        type: "success",
        title: t("sample.reconnected.title"),
        description: t("sample.reconnected.description", {
          time: formatters.date(new Date(), "timeWithSeconds"),
        }),
        timeout: 0,
        data: { dismissAfterVisibleMs: 8_000, hideCopyButton: true },
      });
    },
  },
  {
    value: "long-error",
    fire: ({ t }) => {
      toastManager.add({
        type: "error",
        title: t("sample.crash.title"),
        description: t("sample.crash.description", {
          code: 137,
          output:
            "FATAL ERROR: Reached heap limit — allocation failed, JavaScript heap out of memory.",
        }),
        timeout: 0,
      });
    },
  },
];

const STACK_SAMPLE_VALUES = ["pr-checks-passed", "provider-update", "git-failed"] as const;

function fireStackSample(text: SampleText) {
  STACK_SAMPLE_VALUES.forEach((value, index) => {
    const preset = PRESETS.find((entry) => entry.value === value);
    if (!preset) return;
    window.setTimeout(() => preset.fire(text), index * 350);
  });
}

export function NotificationsTestSection({ title }: { readonly title?: string } = {}) {
  const t = useTranslation(settingsNotificationsMessages);
  const formatters = useLocaleFormatters();
  const text: SampleText = { t, formatters };
  const [presetValue, setPresetValue] = useState<string>(PRESETS[0]?.value ?? "");
  const preset = PRESETS.find((entry) => entry.value === presetValue) ?? PRESETS[0];

  return (
    <SettingsSection title={title ?? t("section.title")}>
      <SettingsRow
        title={t("test.title")}
        description={t("test.description")}
        control={
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Select
              value={presetValue}
              onValueChange={(value) => {
                if (typeof value === "string") setPresetValue(value);
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-56"
                aria-label={t("test.sampleLabel")}
              >
                <SelectValue>{preset ? t(`preset.${preset.value}`) : null}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {PRESETS.map((entry) => (
                  <SelectItem hideIndicator key={entry.value} value={entry.value}>
                    {t(`preset.${entry.value}`)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button aria-label={t("test.showLabel")} size="xs" onClick={() => preset?.fire(text)}>
              {t("test.show")}
            </Button>
          </div>
        }
      />
      <SettingsRow
        title={t("stack.title")}
        description={t("stack.description")}
        control={
          <Button size="xs" variant="outline" onClick={() => fireStackSample(text)}>
            {t("stack.show")}
          </Button>
        }
      />
    </SettingsSection>
  );
}
