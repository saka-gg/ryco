import type {
  EnvironmentId,
  LifecycleSuggestionPolicy,
  ServerSettingsPatch,
} from "@ryco/contracts";
import { resolveLifecycleSuggestionPolicy } from "@ryco/shared/workspaceLifecycle";
import { useCallback, useState } from "react";

import { updateEnvironmentServerSettings } from "../../environments/runtime";
import { useServerConfig } from "../../rpc/serverState";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { errorMessage } from "~/lib/errorMessage";
import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsProjectsMessages } from "@ryco/client-runtime/i18n/messages/settingsProjects";
import { useTranslation } from "../../i18n";

export type LifecycleSuggestionField = keyof LifecycleSuggestionPolicy;

const DAY_OPTIONS = [7, 14, 30, 60, 90];

export type ProjectsTranslator = Translator<typeof settingsProjectsMessages.source>;

const SUGGESTION_KEY = {
  archiveInactiveThreadsDays: "archive",
  removeArchivedCheckoutsDays: "remove",
} as const satisfies Record<LifecycleSuggestionField, string>;

export function lifecycleSuggestionCopy(
  field: LifecycleSuggestionField,
  t: ProjectsTranslator,
): { readonly title: string; readonly description: string; readonly ariaLabel: string } {
  const key = SUGGESTION_KEY[field];
  return {
    title: t(`cleanup.${key}.title`),
    description: t(`cleanup.${key}.description`),
    ariaLabel: t(`cleanup.${key}.ariaLabel`),
  };
}

export function formatSuggestionDays(days: number | null, t: ProjectsTranslator): string {
  return days === null ? t("cleanup.off") : t("cleanup.days", { count: days });
}

/** "Off", then day counts; an unusual saved value stays selectable. */
export function suggestionDayOptions(
  current: number | null,
  t: ProjectsTranslator,
): Array<{ readonly value: string; readonly label: string }> {
  const days =
    current !== null && !DAY_OPTIONS.includes(current) ? [...DAY_OPTIONS, current] : DAY_OPTIONS;
  return [
    { value: "off", label: t("cleanup.off") },
    ...days
      .toSorted((a, b) => a - b)
      .map((value) => ({ value: String(value), label: formatSuggestionDays(value, t) })),
  ];
}

export const suggestionDaysValue = (days: number | null): string =>
  days === null ? "off" : String(days);

export const parseSuggestionDays = (value: string): number | null =>
  value === "off" ? null : Number(value);

/**
 * Reads and writes the approval-only cleanup suggestions of one device: the
 * device default (`projectId` null) or one project's override, which follows
 * the device default until it is set and can be reset back to it.
 */
export function useLifecycleSuggestionPolicyEditor(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: string | null;
}) {
  const { environmentId, projectId } = input;
  const t = useTranslation(settingsProjectsMessages);
  const settings = useServerConfig()?.settings;
  const [saving, setSaving] = useState(false);
  const policy = settings ? resolveLifecycleSuggestionPolicy(settings, projectId) : null;
  const devicePolicy = settings ? resolveLifecycleSuggestionPolicy(settings, null) : null;
  const overridden = Boolean(projectId && settings?.projectLifecycleSuggestions[projectId]);

  /** `null` clears a project override (the device default is never cleared). */
  const save = useCallback(
    async (next: LifecycleSuggestionPolicy | null) => {
      if (!environmentId || (!projectId && !next)) return;
      const patch: ServerSettingsPatch = projectId
        ? { projectLifecycleSuggestions: { [projectId]: next } }
        : { lifecycleSuggestions: next! };
      setSaving(true);
      try {
        await updateEnvironmentServerSettings(environmentId, patch);
        return true;
      } catch (error) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: t("cleanup.saveFailed"),
            description: errorMessage(error, t("cleanup.errorOccurred")),
          }),
        );
        return false;
      } finally {
        setSaving(false);
      }
    },
    [environmentId, projectId, t],
  );

  const setField = useCallback(
    (field: LifecycleSuggestionField, days: number | null) =>
      policy ? save({ ...policy, [field]: days }) : Promise.resolve(undefined),
    [policy, save],
  );

  return { policy, devicePolicy, overridden, saving, save, setField };
}
