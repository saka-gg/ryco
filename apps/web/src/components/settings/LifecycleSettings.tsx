import type { LifecycleSuggestionPolicy } from "@ryco/contracts";

import {
  formatSuggestionDays,
  lifecycleSuggestionCopy,
  parseSuggestionDays,
  suggestionDayOptions,
  suggestionDaysValue,
  type LifecycleSuggestionField,
} from "./lifecycleSuggestionPolicy";
import { SettingsSection } from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";
import { settingsProjectsMessages } from "@ryco/client-runtime/i18n/messages/settingsProjects";
import { useTranslation } from "../../i18n";

const FIELDS = ["archiveInactiveThreadsDays", "removeArchivedCheckoutsDays"] as const;

// Each row compares only the suggestion it edits.
const SELECT_FIELD: Record<
  LifecycleSuggestionField,
  (policy: LifecycleSuggestionPolicy) => unknown
> = {
  archiveInactiveThreadsDays: (policy) => policy.archiveInactiveThreadsDays,
  removeArchivedCheckoutsDays: (policy) => policy.removeArchivedCheckoutsDays,
};

/**
 * The device default for approval-only cleanup suggestions, shared across devices; "Off"
 * disables one. Each project can override it on its page, under Workspaces. Nothing is
 * archived or removed without a confirmed action.
 */
export function LifecycleSuggestionSettings(props: { readonly disabled: boolean }) {
  const t = useTranslation(settingsProjectsMessages);
  return (
    <SettingsSection title={t("cleanup.title")} owner="node" description={t("cleanup.description")}>
      {FIELDS.map((field, index) => {
        const copy = lifecycleSuggestionCopy(field, t);
        return (
          <SharedSettingRow
            key={field}
            settingKey="lifecycleSuggestions"
            title={copy.title}
            description={copy.description}
            compareBy={SELECT_FIELD[field]}
            applyField={(current, edited) => ({ ...current, [field]: edited[field] })}
            // The first row is the setting's own ("Open" reveals it); the other names its field.
            {...(index === 0 ? {} : { field })}
            formatValue={(policy) => formatSuggestionDays(policy[field], t)}
            render={(control) => (
              <SettingsSelect
                ariaLabel={sharedControlLabel(copy.ariaLabel, control)}
                width="sm"
                disabled={props.disabled || control.disabled}
                value={suggestionDaysValue(control.value[field])}
                onValueChange={(value) =>
                  control.onChange({ ...control.value, [field]: parseSuggestionDays(value) })
                }
                options={suggestionDayOptions(control.value[field], t)}
              />
            )}
          />
        );
      })}
    </SettingsSection>
  );
}
