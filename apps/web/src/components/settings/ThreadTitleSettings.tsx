import type { NodeSettingsConfig } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import {
  DEFAULT_THREAD_TITLE_MAX_WORDS,
  THREAD_TITLE_MAX_WORD_OPTIONS,
  type ThreadTitleMaxWords,
} from "@ryco/contracts/settings";

import { SettingsSection } from "./settingsLayout";
import { SettingsSelect, type SettingsSelectOption } from "./SettingsSelect";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";
import { threadTitleWordsLabel } from "./sharedSettings/sharedSettingsCatalog";

const WORD_OPTIONS: ReadonlyArray<SettingsSelectOption<`${ThreadTitleMaxWords}`>> =
  THREAD_TITLE_MAX_WORD_OPTIONS.map((words) => ({
    value: `${words}`,
    label: threadTitleWordsLabel(words),
  }));

const parseWords = (value: string): ThreadTitleMaxWords | null =>
  THREAD_TITLE_MAX_WORD_OPTIONS.find((words) => `${words}` === value) ?? null;

// An older node omits the key: it keeps its own limit, so the control stays disabled.
const nodeCapsTitleWords = (config: NodeSettingsConfig): boolean =>
  config.settings.threadTitleMaxWords !== undefined;

/** Node setting: the most words a generated thread title may have. */
export function ThreadTitleSettings() {
  return (
    <SettingsSection title="Titles" owner="node">
      <SharedSettingRow
        settingKey="threadTitleMaxWords"
        description="The most words a generated thread title may have. A title you set yourself is never changed."
        knowsSetting={nodeCapsTitleWords}
        unknownSettingStatus="Update this device to choose the length of generated titles."
        defaultValue={DEFAULT_THREAD_TITLE_MAX_WORDS}
        resetLabel="generated title length"
        render={(control) => (
          <SettingsSelect
            value={control.known ? `${control.value}` : ""}
            onValueChange={(next) => {
              const words = parseWords(next);
              if (words !== null) control.onChange(words);
            }}
            options={WORD_OPTIONS}
            ariaLabel={sharedControlLabel("Generated title length", control)}
            placeholder="Set by the node"
            disabled={control.disabled || !control.known}
          />
        )}
      />
    </SettingsSection>
  );
}
