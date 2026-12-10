import type { NodeSettingsConfig } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import {
  DEFAULT_THREAD_TITLE_MAX_WORDS,
  THREAD_TITLE_MAX_WORD_OPTIONS,
  type ThreadTitleMaxWords,
} from "@ryco/contracts/settings";

import { SettingsSection } from "./settingsLayout";
import { SettingsSelect, type SettingsSelectOption } from "./SettingsSelect";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";
import { useTranslation, type Translator } from "../../i18n";

const wordOptions = (
  t: Translator<typeof settingsChatMessages.source>,
): ReadonlyArray<SettingsSelectOption<`${ThreadTitleMaxWords}`>> =>
  THREAD_TITLE_MAX_WORD_OPTIONS.map((words) => ({
    value: `${words}`,
    label: t("titles.words", { count: words }),
  }));

const parseWords = (value: string): ThreadTitleMaxWords | null =>
  THREAD_TITLE_MAX_WORD_OPTIONS.find((words) => `${words}` === value) ?? null;

// An older node omits the key: it keeps its own limit, so the control stays disabled.
const nodeCapsTitleWords = (config: NodeSettingsConfig): boolean =>
  config.settings.threadTitleMaxWords !== undefined;

/** Node setting: the most words a generated thread title may have. */
export function ThreadTitleSettings() {
  const t = useTranslation(settingsChatMessages);
  return (
    <SettingsSection title={t("titles.title")} owner="node">
      <SharedSettingRow
        settingKey="threadTitleMaxWords"
        description={t("titles.description")}
        knowsSetting={nodeCapsTitleWords}
        unknownSettingStatus={t("titles.unsupportedStatus")}
        defaultValue={DEFAULT_THREAD_TITLE_MAX_WORDS}
        resetLabel={t("titles.resetName")}
        render={(control) => (
          <SettingsSelect
            value={control.known ? `${control.value}` : ""}
            onValueChange={(next) => {
              const words = parseWords(next);
              if (words !== null) control.onChange(words);
            }}
            options={wordOptions(t)}
            ariaLabel={sharedControlLabel(t("titles.name"), control)}
            placeholder={t("node.setByNode")}
            disabled={control.disabled || !control.known}
          />
        )}
      />
    </SettingsSection>
  );
}
