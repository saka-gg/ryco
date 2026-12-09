import {
  type KeybindingCommand,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  type ResolvedKeybindingsConfig,
  THREAD_JUMP_KEYBINDING_COMMANDS,
  type ModelPickerJumpKeybindingCommand,
  type ThreadJumpKeybindingCommand,
} from "@ryco/contracts";
import {
  matchesKeybindingModifiers,
  matchesKeybindingShortcut,
  normalizeShortcutEventKey,
  type ShortcutEventLike as KeydownLike,
  type ShortcutModifierStateLike,
} from "@ryco/shared/keybindingMatch";
import { isMacPlatform } from "./lib/utils";

export type { ShortcutModifierStateLike };

/** A keydown and the element it reached, where AltGr may be typing text. */
export interface ShortcutEventLike extends KeydownLike {
  target?: EventTarget | null;
}

export interface ShortcutMatchContext {
  terminalFocus: boolean;
  terminalOpen: boolean;
  modelPickerOpen: boolean;
  commandPaletteOpen: boolean;
  composerFocus: boolean;
  /** The platform is macOS, for defaults that need another chord there (`threadTab.next`). */
  isMac: boolean;
  /**
   * The Send shortcut is one of the Mod+Enter options, so Mod+Enter is the composer's plain send
   * (see `shortcutForContext`).
   */
  modEnterSends: boolean;
  [key: string]: boolean;
}

interface ShortcutMatchOptions {
  platform?: string;
  context?: Partial<ShortcutMatchContext>;
}

interface ExactModShortcutOptions extends ShortcutMatchOptions {
  shiftKey?: boolean;
  altKey?: boolean;
}

interface ResolvedShortcutLabelOptions extends ShortcutMatchOptions {
  platform?: string;
}

const TERMINAL_WORD_BACKWARD = "\u001bb";
const TERMINAL_WORD_FORWARD = "\u001bf";
const TERMINAL_LINE_START = "\u0001";
const TERMINAL_LINE_END = "\u0005";
const TERMINAL_DELETE_TO_LINE_START = "\u0015";
const BARE_MODIFIER_KEYS = new Set(["alt", "altgraph", "control", "ctrl", "meta", "os", "shift"]);

function matchesShortcutModifiers(
  event: ShortcutModifierStateLike,
  shortcut: KeybindingShortcut,
  platform = navigator.platform,
): boolean {
  return matchesKeybindingModifiers(event, shortcut, isMacPlatform(platform));
}

function matchesShortcut(
  event: ShortcutEventLike,
  shortcut: KeybindingShortcut,
  platform: string,
  editableTarget: boolean,
): boolean {
  return matchesKeybindingShortcut(event, shortcut, isMacPlatform(platform), { editableTarget });
}

export function isBareModifierKeyEvent(event: Pick<ShortcutEventLike, "key">): boolean {
  return BARE_MODIFIER_KEYS.has(normalizeShortcutEventKey(event.key));
}

export function matchesExactShortcut(
  event: ShortcutEventLike,
  shortcut: KeybindingShortcut,
  platform = navigator.platform,
): boolean {
  if (event.type !== undefined && event.type !== "keydown") return false;
  if (isBareModifierKeyEvent(event)) return false;
  return matchesShortcut(event, shortcut, platform, isEditableShortcutTarget(event.target));
}

export function matchesExactModShortcut(
  event: ShortcutEventLike,
  key: string,
  options?: ExactModShortcutOptions,
): boolean {
  return matchesExactShortcut(
    event,
    {
      key,
      metaKey: false,
      ctrlKey: false,
      shiftKey: options?.shiftKey ?? false,
      altKey: options?.altKey ?? false,
      modKey: true,
    },
    resolvePlatform(options),
  );
}

export function hasNoShortcutModifiers(event: ShortcutModifierStateLike): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

const DIALOG_TARGET_SELECTOR = [
  '[data-slot="dialog-popup"]',
  '[data-slot="alert-dialog-popup"]',
  '[data-slot="sheet-popup"]',
  '[data-slot="command-dialog-popup"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
].join(",");

const EDITABLE_TARGET_SELECTOR = [
  "input",
  "select",
  "textarea",
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  "[data-lexical-editor]",
  ".cm-content",
  ".cm-editor",
  ".monaco-editor",
].join(",");

function elementFromEventTarget(target: EventTarget | null | undefined): Element | null {
  if (typeof Element === "undefined") return null;
  return target instanceof Element ? target : null;
}

export function isDialogShortcutTarget(target: EventTarget | null | undefined): boolean {
  const element = elementFromEventTarget(target);
  return element !== null && element.closest(DIALOG_TARGET_SELECTOR) !== null;
}

function dialogShortcutElementForTarget(target: EventTarget | null | undefined): Element | null {
  return elementFromEventTarget(target)?.closest(DIALOG_TARGET_SELECTOR) ?? null;
}

export function isDifferentDialogShortcutTarget(input: {
  currentTarget: EventTarget | null | undefined;
  target: EventTarget | null | undefined;
}): boolean {
  const currentElement = elementFromEventTarget(input.currentTarget);
  const targetDialog = dialogShortcutElementForTarget(input.target);
  return currentElement !== null && targetDialog !== null && targetDialog !== currentElement;
}

function isVisibleDialogElement(element: Element): boolean {
  if (element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") {
    return false;
  }

  if (typeof HTMLElement === "undefined" || !(element instanceof HTMLElement)) {
    return true;
  }

  if (element.dataset.state === "closed") {
    return false;
  }

  return element.getClientRects().length > 0;
}

// Toast roots carry role="dialog" but never hold the keyboard: a toast on
// screen must not switch off every app shortcut. Focus inside one still does.
const NON_MODAL_DIALOG_SELECTOR = '[data-slot="toast-root"]';

export function hasOpenDialogShortcutTarget(
  /** Dialogs that do not count (e.g. the sheet hosting a scoped surface). */
  ignoreDialog?: (dialog: Element) => boolean,
): boolean {
  if (typeof document === "undefined") return false;
  const counts = (dialog: Element) => !ignoreDialog?.(dialog) && isVisibleDialogElement(dialog);
  const activeDialog = dialogShortcutElementForTarget(document.activeElement);
  if (activeDialog && counts(activeDialog)) return true;
  return Array.from(document.querySelectorAll(DIALOG_TARGET_SELECTOR)).some(
    (element) => !element.matches(NON_MODAL_DIALOG_SELECTOR) && counts(element),
  );
}

export function isEditableShortcutTarget(target: EventTarget | null | undefined): boolean {
  const element = elementFromEventTarget(target);
  if (!element) return false;

  const editableElement = element.closest(EDITABLE_TARGET_SELECTOR);
  if (!editableElement) return false;

  if (typeof HTMLInputElement !== "undefined" && editableElement instanceof HTMLInputElement) {
    return editableElement.type !== "hidden";
  }

  return true;
}

export function shouldIgnoreGlobalNavigationShortcut(
  event: ShortcutEventLike & {
    isComposing?: boolean;
    target?: EventTarget | null;
  },
): boolean {
  if (event.type !== undefined && event.type !== "keydown") return true;
  if (event.isComposing) return true;
  if (isBareModifierKeyEvent(event)) return true;
  if (isEditableShortcutTarget(event.target)) return true;
  return isDialogShortcutTarget(event.target) || hasOpenDialogShortcutTarget();
}

/**
 * Keys owned by one surface (a pull request reader inside the workspace
 * panel). They follow the global navigation rules, except that a dialog
 * hosting the surface itself (the narrow-viewport workspace sheet) does not
 * silence them; any other dialog still does.
 */
export function shouldIgnoreScopedNavigationShortcut(
  event: ShortcutEventLike & {
    isComposing?: boolean;
    target?: EventTarget | null;
  },
  scope: Element,
): boolean {
  if (event.type !== undefined && event.type !== "keydown") return true;
  if (event.isComposing) return true;
  if (isBareModifierKeyEvent(event)) return true;
  if (isEditableShortcutTarget(event.target)) return true;
  return dialogOwnsShortcut(event.target, (dialog) => dialog.contains(scope));
}

/** Whether a dialog holds the keyboard, apart from the dialogs `ignoreDialog` accepts. */
function dialogOwnsShortcut(
  target: EventTarget | null | undefined,
  ignoreDialog?: (dialog: Element) => boolean,
): boolean {
  const targetDialog = dialogShortcutElementForTarget(target);
  if (targetDialog && !ignoreDialog?.(targetDialog)) return true;
  return hasOpenDialogShortcutTarget(ignoreDialog);
}

/**
 * Split-view chords never edit text, so unlike navigation shortcuts they also
 * run while typing (the composer is where focus usually is). Dialogs and IME
 * composition still own the keyboard, apart from the dialogs `ignoreDialog`
 * accepts.
 */
export function shouldIgnoreSplitViewShortcut(
  event: ShortcutEventLike & {
    isComposing?: boolean;
    target?: EventTarget | null;
  },
  ignoreDialog?: (dialog: Element) => boolean,
): boolean {
  if (event.type !== undefined && event.type !== "keydown") return true;
  if (event.isComposing) return true;
  if (isBareModifierKeyEvent(event)) return true;
  return dialogOwnsShortcut(event.target, ignoreDialog);
}

export function isSplitViewCommand(
  command: KeybindingCommand | null,
): command is "pane.split" | "pane.close" | "pane.focusNext" | "pane.focusPrevious" {
  return (
    command === "pane.split" ||
    command === "pane.close" ||
    command === "pane.focusNext" ||
    command === "pane.focusPrevious"
  );
}

function resolvePlatform(options: ShortcutMatchOptions | undefined): string {
  return options?.platform ?? navigator.platform;
}

function resolveContext(options: ShortcutMatchOptions | undefined): ShortcutMatchContext {
  return {
    terminalFocus: false,
    terminalOpen: false,
    modelPickerOpen: false,
    commandPaletteOpen: false,
    composerFocus: false,
    modEnterSends: false,
    ...options?.context,
    isMac: isMacPlatform(resolvePlatform(options)),
  };
}

/**
 * The shortcut a binding takes in `context`. While Mod+Enter is the composer's plain send
 * (`modEnterSends`), `composer.sendAndNextThread` bound to Mod+Enter takes Mod+Shift+Enter, the key
 * that does the opposite of the follow-up setting while a turn runs. Any other binding of it stays.
 */
function shortcutForContext(
  binding: ResolvedKeybindingsConfig[number],
  context: ShortcutMatchContext,
): KeybindingShortcut {
  const { shortcut } = binding;
  if (
    context.modEnterSends &&
    binding.command === "composer.sendAndNextThread" &&
    shortcut.key === "enter" &&
    shortcut.modKey &&
    !shortcut.shiftKey &&
    !shortcut.altKey &&
    !shortcut.metaKey &&
    !shortcut.ctrlKey
  ) {
    return { ...shortcut, shiftKey: true };
  }
  return shortcut;
}

function evaluateWhenNode(node: KeybindingWhenNode, context: ShortcutMatchContext): boolean {
  switch (node.type) {
    case "identifier":
      if (node.name === "true") return true;
      if (node.name === "false") return false;
      return Boolean(context[node.name]);
    case "not":
      return !evaluateWhenNode(node.node, context);
    case "and":
      return evaluateWhenNode(node.left, context) && evaluateWhenNode(node.right, context);
    case "or":
      return evaluateWhenNode(node.left, context) || evaluateWhenNode(node.right, context);
  }
}

function matchesWhenClause(
  whenAst: KeybindingWhenNode | undefined,
  context: ShortcutMatchContext,
): boolean {
  if (!whenAst) return true;
  return evaluateWhenNode(whenAst, context);
}

function shortcutConflictKey(shortcut: KeybindingShortcut, platform = navigator.platform): string {
  const useMetaForMod = isMacPlatform(platform);
  const metaKey = shortcut.metaKey || (shortcut.modKey && useMetaForMod);
  const ctrlKey = shortcut.ctrlKey || (shortcut.modKey && !useMetaForMod);

  return [
    shortcut.key,
    metaKey ? "meta" : "",
    ctrlKey ? "ctrl" : "",
    shortcut.shiftKey ? "shift" : "",
    shortcut.altKey ? "alt" : "",
  ].join("|");
}

function findEffectiveShortcutForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
  options?: ShortcutMatchOptions,
): KeybindingShortcut | null {
  const platform = resolvePlatform(options);
  const context = resolveContext(options);
  const claimedShortcuts = new Set<string>();

  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const binding = keybindings[index];
    if (!binding) continue;
    if (!matchesWhenClause(binding.whenAst, context)) continue;

    const shortcut = shortcutForContext(binding, context);
    const conflictKey = shortcutConflictKey(shortcut, platform);
    if (claimedShortcuts.has(conflictKey)) {
      continue;
    }

    claimedShortcuts.add(conflictKey);
    if (binding.command === command) {
      return shortcut;
    }
  }

  return null;
}

function matchesCommandShortcut(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
  options?: ShortcutMatchOptions,
): boolean {
  return resolveShortcutCommand(event, keybindings, options) === command;
}

export function resolveShortcutCommand(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): KeybindingCommand | null {
  if (event.type !== undefined && event.type !== "keydown") return null;
  if (isBareModifierKeyEvent(event)) return null;

  const platform = resolvePlatform(options);
  const context = resolveContext(options);
  const editableTarget = isEditableShortcutTarget(event.target);

  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const binding = keybindings[index];
    if (!binding) continue;
    if (!matchesWhenClause(binding.whenAst, context)) continue;
    if (!matchesShortcut(event, shortcutForContext(binding, context), platform, editableTarget)) {
      continue;
    }
    return binding.command;
  }
  return null;
}

function formatShortcutKeyLabel(key: string): string {
  if (key === " ") return "Space";
  if (key.length === 1) return key.toUpperCase();
  if (key === "escape") return "Esc";
  if (key === "arrowup") return "Up";
  if (key === "arrowdown") return "Down";
  if (key === "arrowleft") return "Left";
  if (key === "arrowright") return "Right";
  if (key === "pageup") return "PageUp";
  if (key === "pagedown") return "PageDown";
  return key.slice(0, 1).toUpperCase() + key.slice(1);
}

export function formatShortcutLabel(
  shortcut: KeybindingShortcut,
  platform = navigator.platform,
): string {
  const keyLabel = formatShortcutKeyLabel(shortcut.key);
  const useMetaForMod = isMacPlatform(platform);
  const showMeta = shortcut.metaKey || (shortcut.modKey && useMetaForMod);
  const showCtrl = shortcut.ctrlKey || (shortcut.modKey && !useMetaForMod);
  const showAlt = shortcut.altKey;
  const showShift = shortcut.shiftKey;

  if (useMetaForMod) {
    return `${showCtrl ? "\u2303" : ""}${showAlt ? "\u2325" : ""}${showShift ? "\u21e7" : ""}${showMeta ? "\u2318" : ""}${keyLabel}`;
  }

  const parts: string[] = [];
  if (showCtrl) parts.push("Ctrl");
  if (showAlt) parts.push("Alt");
  if (showShift) parts.push("Shift");
  if (showMeta) parts.push("Meta");
  parts.push(keyLabel);
  return parts.join("+");
}

export function shortcutLabelForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
  options?: string | ResolvedShortcutLabelOptions,
): string | null {
  const resolvedOptions =
    typeof options === "string"
      ? ({ platform: options } satisfies ResolvedShortcutLabelOptions)
      : options;
  const platform = resolvePlatform(resolvedOptions);
  const shortcut = findEffectiveShortcutForCommand(keybindings, command, resolvedOptions);
  return shortcut ? formatShortcutLabel(shortcut, platform) : null;
}

export function threadJumpCommandForIndex(index: number): ThreadJumpKeybindingCommand | null {
  return THREAD_JUMP_KEYBINDING_COMMANDS[index] ?? null;
}

export function threadJumpIndexFromCommand(command: string): number | null {
  const index = THREAD_JUMP_KEYBINDING_COMMANDS.indexOf(command as ThreadJumpKeybindingCommand);
  return index === -1 ? null : index;
}

export function threadTraversalDirectionFromCommand(
  command: string | null,
): "previous" | "next" | null {
  if (command === "thread.previous") return "previous";
  if (command === "thread.next") return "next";
  return null;
}

export function shouldShowThreadJumpHintsForModifiers(
  modifiers: ShortcutModifierStateLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  const platform = resolvePlatform(options);

  for (const command of THREAD_JUMP_KEYBINDING_COMMANDS) {
    const shortcut = findEffectiveShortcutForCommand(keybindings, command, options);
    if (!shortcut) continue;
    if (matchesShortcutModifiers(modifiers, shortcut, platform)) {
      return true;
    }
  }

  return false;
}

export function modelPickerJumpCommandForIndex(
  index: number,
): ModelPickerJumpKeybindingCommand | null {
  return MODEL_PICKER_JUMP_KEYBINDING_COMMANDS[index] ?? null;
}

export function modelPickerJumpIndexFromCommand(command: string): number | null {
  const index = MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.indexOf(
    command as ModelPickerJumpKeybindingCommand,
  );
  return index === -1 ? null : index;
}

export function shouldShowModelPickerJumpHints(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return shouldShowModelPickerJumpHintsForModifiers(event, keybindings, options);
}

export function shouldShowModelPickerJumpHintsForModifiers(
  modifiers: ShortcutModifierStateLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  const platform = resolvePlatform(options);

  for (const command of MODEL_PICKER_JUMP_KEYBINDING_COMMANDS) {
    const shortcut = findEffectiveShortcutForCommand(keybindings, command, options);
    if (!shortcut) continue;
    if (matchesShortcutModifiers(modifiers, shortcut, platform)) {
      return true;
    }
  }

  return false;
}

export function isTerminalToggleShortcut(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(event, keybindings, "terminal.toggle", options);
}

export function isTerminalSplitShortcut(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(event, keybindings, "terminal.split", options);
}

export function isTerminalNewShortcut(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(event, keybindings, "terminal.new", options);
}

export function isTerminalCloseShortcut(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(event, keybindings, "terminal.close", options);
}

export function isDiffToggleShortcut(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(event, keybindings, "diff.toggle", options);
}

export function isOpenFavoriteEditorShortcut(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(event, keybindings, "editor.openFavorite", options);
}

export function isTerminalClearShortcut(
  event: ShortcutEventLike,
  platform = navigator.platform,
): boolean {
  if (event.type !== undefined && event.type !== "keydown") {
    return false;
  }

  const key = event.key.toLowerCase();

  if (key === "l" && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    return true;
  }

  return (
    isMacPlatform(platform) &&
    key === "k" &&
    event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  );
}

export function terminalDeleteShortcutData(
  event: ShortcutEventLike,
  platform = navigator.platform,
): string | null {
  if (event.type !== undefined && event.type !== "keydown") {
    return null;
  }

  if (!isMacPlatform(platform)) {
    return null;
  }

  const key = normalizeShortcutEventKey(event.key);
  if (key !== "backspace") {
    return null;
  }

  return event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    ? TERMINAL_DELETE_TO_LINE_START
    : null;
}

export function terminalNavigationShortcutData(
  event: ShortcutEventLike,
  platform = navigator.platform,
): string | null {
  if (event.type !== undefined && event.type !== "keydown") {
    return null;
  }

  if (event.shiftKey) return null;

  const key = normalizeShortcutEventKey(event.key);
  if (key !== "arrowleft" && key !== "arrowright") {
    return null;
  }

  const moveWord = key === "arrowleft" ? TERMINAL_WORD_BACKWARD : TERMINAL_WORD_FORWARD;
  const moveLine = key === "arrowleft" ? TERMINAL_LINE_START : TERMINAL_LINE_END;

  if (isMacPlatform(platform)) {
    if (event.altKey && !event.metaKey && !event.ctrlKey) {
      return moveWord;
    }
    if (event.metaKey && !event.altKey && !event.ctrlKey) {
      return moveLine;
    }
    return null;
  }

  if (event.ctrlKey && !event.metaKey && !event.altKey) {
    return moveWord;
  }

  if (event.altKey && !event.metaKey && !event.ctrlKey) {
    return moveWord;
  }

  return null;
}
