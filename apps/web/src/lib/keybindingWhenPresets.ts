import { settingsKeyboardMessages } from "@ryco/client-runtime/i18n/messages/settingsKeyboard";

const ENGLISH = settingsKeyboardMessages.source;

export interface WhenPreset {
  /** Keys the preset's label in `settingsKeyboard` (`when.<id>`). */
  readonly id: WhenPresetId;
  /** English; the settings page shows `when.<id>` translated. */
  readonly label: string;
  readonly value: string | undefined;
}

export type WhenPresetId =
  | "always"
  | "terminalFocus"
  | "notTerminalFocus"
  | "terminalOpen"
  | "notTerminalOpen"
  | "modelPickerOpen"
  | "commandPaletteOpen"
  | "composerFocus"
  | "notComposerFocus";

export const WHEN_PRESETS: ReadonlyArray<WhenPreset> = [
  { id: "always", label: ENGLISH["when.always"], value: undefined },
  { id: "terminalFocus", label: ENGLISH["when.terminalFocus"], value: "terminalFocus" },
  { id: "notTerminalFocus", label: ENGLISH["when.notTerminalFocus"], value: "!terminalFocus" },
  { id: "terminalOpen", label: ENGLISH["when.terminalOpen"], value: "terminalOpen" },
  { id: "notTerminalOpen", label: ENGLISH["when.notTerminalOpen"], value: "!terminalOpen" },
  { id: "modelPickerOpen", label: ENGLISH["when.modelPickerOpen"], value: "modelPickerOpen" },
  {
    id: "commandPaletteOpen",
    label: ENGLISH["when.commandPaletteOpen"],
    value: "commandPaletteOpen",
  },
  { id: "composerFocus", label: ENGLISH["when.composerFocus"], value: "composerFocus" },
  { id: "notComposerFocus", label: ENGLISH["when.notComposerFocus"], value: "!composerFocus" },
];

const PRESET_VALUE_INDEX = new Map<string | undefined, WhenPreset>(
  WHEN_PRESETS.map((preset) => [preset.value, preset]),
);

const PRESET_VALUE_NORMALIZED_INDEX = new Map<string | undefined, WhenPreset>(
  WHEN_PRESETS.map((preset) => [
    preset.value === undefined ? undefined : preset.value.replace(/\s+/g, ""),
    preset,
  ]),
);

/**
 * Find the preset that matches a stored `when` string. Tolerates whitespace
 * variation. Returns `undefined` if the value is a custom expression like
 * `terminalOpen && !terminalFocus` that cannot be expressed as a preset.
 */
export function presetForWhen(when: string | undefined): WhenPreset | undefined {
  if (when === undefined) return PRESET_VALUE_INDEX.get(undefined);
  const direct = PRESET_VALUE_INDEX.get(when);
  if (direct) return direct;
  return PRESET_VALUE_NORMALIZED_INDEX.get(when.replace(/\s+/g, ""));
}

/** Plain-English label for any `when` string, falling back to the raw value. */
export function describeWhen(when: string | undefined): string {
  const preset = presetForWhen(when);
  if (preset) return preset.label;
  return when ?? "Always";
}

import type { KeybindingWhenNode } from "@ryco/contracts";

/**
 * Serialize a `whenAst` back to the canonical string form the server expects.
 * Mirrors the server's private `encodeWhenAst`.
 */
export function serializeWhenAst(node: KeybindingWhenNode | undefined): string | undefined {
  if (!node) return undefined;
  switch (node.type) {
    case "identifier":
      return node.name;
    case "not":
      return `!${serializeWhenAst(node.node)}`;
    case "and":
      return `(${serializeWhenAst(node.left)} && ${serializeWhenAst(node.right)})`;
    case "or":
      return `(${serializeWhenAst(node.left)} || ${serializeWhenAst(node.right)})`;
  }
}
