import {
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  STATIC_KEYBINDING_COMMANDS,
  THREAD_JUMP_KEYBINDING_COMMANDS,
  type KeybindingCommand,
  type StaticKeybindingCommand,
} from "@ryco/contracts";
import { APP_DEFAULT_KEYBINDINGS } from "@ryco/client-runtime/state/settings";

import { sourceTranslator, type Translator } from "@ryco/client-runtime/i18n";
import { settingsKeyboardMessages } from "@ryco/client-runtime/i18n/messages/settingsKeyboard";

import {
  getCommandMeta,
  KEYBINDING_CATEGORIES,
  keybindingRowId,
} from "../../lib/keybindingCategories";
import { bilingualMatchText, type SettingsSearchEntry } from "./settingsSearchIndex";

type KeyboardTranslator = Translator<typeof settingsKeyboardMessages.source>;

const ENGLISH = sourceTranslator(settingsKeyboardMessages);

// Each numbered set is one result, at the row of its first command.
const NUMBERED_COMMAND_SETS: ReadonlyArray<{
  readonly commands: ReadonlyArray<StaticKeybindingCommand>;
  readonly title: "command.jumpToThreads" | "command.pickModels";
}> = [
  { commands: THREAD_JUMP_KEYBINDING_COMMANDS, title: "command.jumpToThreads" },
  { commands: MODEL_PICKER_JUMP_KEYBINDING_COMMANDS, title: "command.pickModels" },
];

// Default keys are saved as "mod+…"; people search for the key they press.
function keySearchTerms(key: string): ReadonlyArray<string> {
  return key.startsWith("mod+")
    ? [key, key.replace("mod+", "cmd+"), key.replace("mod+", "ctrl+")]
    : [key];
}

function keybindingSearchEntry(
  commands: ReadonlyArray<StaticKeybindingCommand>,
  titleOf: (t: KeyboardTranslator) => string,
  t: KeyboardTranslator,
): SettingsSearchEntry {
  const command = commands[0]!;
  const keys = APP_DEFAULT_KEYBINDINGS.filter((rule) =>
    (commands as ReadonlyArray<KeybindingCommand>).includes(rule.command),
  ).flatMap((rule) => keySearchTerms(rule.key));
  const category = getCommandMeta(command).category.id as keyof typeof KEYBINDING_CATEGORIES;
  const describe = (translate: KeyboardTranslator) =>
    translate("command.shortcutOf", { category: translate(`category.${category}`) });
  const title = titleOf(t);
  const description = describe(t);
  const keywords = [...new Set([...commands, ...keys])].join(" ");
  return {
    section: "keybindings",
    storage: "app",
    title,
    description,
    keywords,
    matchText: bilingualMatchText(
      [title, description, keywords],
      t === ENGLISH
        ? [title, description, keywords]
        : [titleOf(ENGLISH), describe(ENGLISH), keywords],
    ),
    targetId: keybindingRowId(command),
  };
}

/**
 * One search result per built-in command, by its title, its id or its default key. Kept out of
 * `SETTINGS_SEARCH_INDEX`, so only the settings search lists them, after the settings themselves.
 */
export function buildKeybindingSearchEntries(
  t: KeyboardTranslator,
): ReadonlyArray<SettingsSearchEntry> {
  return STATIC_KEYBINDING_COMMANDS.flatMap((command) => {
    const numbered = NUMBERED_COMMAND_SETS.find((set) => set.commands.includes(command));
    if (!numbered)
      return [keybindingSearchEntry([command], (translate) => translate(`command.${command}`), t)];
    return numbered.commands[0] === command
      ? [keybindingSearchEntry(numbered.commands, (translate) => translate(numbered.title), t)]
      : [];
  });
}

/** In English, the source language. */
export const KEYBINDING_SEARCH_ENTRIES: ReadonlyArray<SettingsSearchEntry> =
  buildKeybindingSearchEntries(ENGLISH);
