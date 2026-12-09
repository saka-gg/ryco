import { assert, describe, it } from "vite-plus/test";

import {
  type KeybindingCommand,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  type ResolvedKeybindingsConfig,
} from "@ryco/contracts";
import {
  APP_DEFAULT_RESOLVED_KEYBINDINGS,
  resolveAppKeybindings,
} from "@ryco/client-runtime/state/settings";
import { NODE_DEFAULT_RESOLVED_KEYBINDINGS } from "@ryco/shared/keybindings";
import {
  formatShortcutLabel,
  hasNoShortcutModifiers,
  isBareModifierKeyEvent,
  isDialogShortcutTarget,
  isDiffToggleShortcut,
  modelPickerJumpCommandForIndex,
  modelPickerJumpIndexFromCommand,
  matchesExactModShortcut,
  isOpenFavoriteEditorShortcut,
  isTerminalClearShortcut,
  isTerminalCloseShortcut,
  isTerminalNewShortcut,
  isTerminalSplitShortcut,
  isTerminalToggleShortcut,
  resolveShortcutCommand,
  shouldShowModelPickerJumpHints,
  shouldShowThreadJumpHintsForModifiers,
  shortcutLabelForCommand,
  terminalDeleteShortcutData,
  terminalNavigationShortcutData,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
  type ShortcutEventLike,
} from "./keybindings";

function event(overrides: Partial<ShortcutEventLike> = {}): ShortcutEventLike {
  return {
    key: "j",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

function modShortcut(
  key: string,
  overrides: Partial<Omit<KeybindingShortcut, "key">> = {},
): KeybindingShortcut {
  return {
    key,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    modKey: true,
    ...overrides,
  };
}

function whenIdentifier(name: string): KeybindingWhenNode {
  return { type: "identifier", name };
}

function whenNot(node: KeybindingWhenNode): KeybindingWhenNode {
  return { type: "not", node };
}

function whenAnd(left: KeybindingWhenNode, right: KeybindingWhenNode): KeybindingWhenNode {
  return { type: "and", left, right };
}

interface TestBinding {
  shortcut: KeybindingShortcut;
  command: KeybindingCommand;
  whenAst?: KeybindingWhenNode;
}

function compile(bindings: TestBinding[]): ResolvedKeybindingsConfig {
  return bindings.map((binding) => ({
    command: binding.command,
    shortcut: binding.shortcut,
    ...(binding.whenAst ? { whenAst: binding.whenAst } : {}),
  }));
}

const DEFAULT_BINDINGS = compile([
  { shortcut: modShortcut("j"), command: "terminal.toggle" },
  {
    shortcut: modShortcut("d"),
    command: "terminal.split",
    whenAst: whenIdentifier("terminalFocus"),
  },
  {
    shortcut: modShortcut("d", { shiftKey: true }),
    command: "terminal.new",
    whenAst: whenIdentifier("terminalFocus"),
  },
  {
    shortcut: modShortcut("w"),
    command: "terminal.close",
    whenAst: whenIdentifier("terminalFocus"),
  },
  {
    shortcut: modShortcut("d"),
    command: "diff.toggle",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  {
    shortcut: modShortcut("p"),
    command: "workspace.files",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  {
    shortcut: { ...modShortcut("g"), modKey: false, ctrlKey: true, shiftKey: true },
    command: "workspace.review",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  {
    shortcut: { ...modShortcut("`"), modKey: false, ctrlKey: true },
    command: "workspace.terminal",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  {
    shortcut: modShortcut("k"),
    command: "commandPalette.toggle",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  {
    shortcut: modShortcut("i", { shiftKey: true }),
    command: "sidebar.showInbox",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  {
    shortcut: modShortcut("p", { shiftKey: true }),
    command: "sidebar.showProjects",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  {
    shortcut: modShortcut("m", { shiftKey: true }),
    command: "modelPicker.toggle",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  { shortcut: modShortcut("o", { shiftKey: true }), command: "chat.new" },
  { shortcut: modShortcut("n", { shiftKey: true }), command: "chat.newLocal" },
  { shortcut: modShortcut("o"), command: "editor.openFavorite" },
  {
    shortcut: modShortcut("f"),
    command: "thread.find",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  {
    shortcut: modShortcut("p", { altKey: true }),
    command: "thread.pinToggle",
    whenAst: whenNot(whenIdentifier("terminalFocus")),
  },
  { shortcut: modShortcut("[", { shiftKey: true }), command: "thread.previous" },
  { shortcut: modShortcut("]", { shiftKey: true }), command: "thread.next" },
  { shortcut: modShortcut("1"), command: "thread.jump.1" },
  { shortcut: modShortcut("2"), command: "thread.jump.2" },
  { shortcut: modShortcut("3"), command: "thread.jump.3" },
  {
    shortcut: modShortcut("1"),
    command: "modelPicker.jump.1",
    whenAst: whenIdentifier("modelPickerOpen"),
  },
  {
    shortcut: modShortcut("2"),
    command: "modelPicker.jump.2",
    whenAst: whenIdentifier("modelPickerOpen"),
  },
  {
    shortcut: modShortcut("3"),
    command: "modelPicker.jump.3",
    whenAst: whenIdentifier("modelPickerOpen"),
  },
]);

describe("isTerminalToggleShortcut", () => {
  it("matches Cmd+J on macOS", () => {
    assert.isTrue(
      isTerminalToggleShortcut(event({ metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
      }),
    );
  });

  it("matches Ctrl+J on non-macOS", () => {
    assert.isTrue(
      isTerminalToggleShortcut(event({ ctrlKey: true }), DEFAULT_BINDINGS, { platform: "Win32" }),
    );
  });

  it("matches Ctrl+J on non-macOS while terminalFocus is true", () => {
    assert.isTrue(
      isTerminalToggleShortcut(event({ ctrlKey: true }), DEFAULT_BINDINGS, {
        platform: "Win32",
        context: { terminalFocus: true },
      }),
    );
  });
});

describe("split/new/close terminal shortcuts", () => {
  it("requires terminalFocus for default split/new/close bindings", () => {
    assert.isFalse(
      isTerminalSplitShortcut(event({ key: "d", metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: false },
      }),
    );
    assert.isFalse(
      isTerminalNewShortcut(event({ key: "d", ctrlKey: true, shiftKey: true }), DEFAULT_BINDINGS, {
        platform: "Linux",
        context: { terminalFocus: false },
      }),
    );
    assert.isFalse(
      isTerminalCloseShortcut(event({ key: "w", ctrlKey: true }), DEFAULT_BINDINGS, {
        platform: "Linux",
        context: { terminalFocus: false },
      }),
    );
  });

  it("matches split/new when terminalFocus is true", () => {
    assert.isTrue(
      isTerminalSplitShortcut(event({ key: "d", metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: true },
      }),
    );
    assert.isTrue(
      isTerminalNewShortcut(event({ key: "d", ctrlKey: true, shiftKey: true }), DEFAULT_BINDINGS, {
        platform: "Linux",
        context: { terminalFocus: true },
      }),
    );
    assert.isTrue(
      isTerminalCloseShortcut(event({ key: "w", ctrlKey: true }), DEFAULT_BINDINGS, {
        platform: "Linux",
        context: { terminalFocus: true },
      }),
    );
  });

  it("supports when expressions", () => {
    const keybindings = compile([
      {
        shortcut: modShortcut("\\"),
        command: "terminal.split",
        whenAst: whenAnd(whenIdentifier("terminalOpen"), whenNot(whenIdentifier("terminalFocus"))),
      },
      {
        shortcut: modShortcut("n", { shiftKey: true }),
        command: "terminal.new",
        whenAst: whenAnd(whenIdentifier("terminalOpen"), whenNot(whenIdentifier("terminalFocus"))),
      },
      { shortcut: modShortcut("j"), command: "terminal.toggle" },
    ]);
    assert.isTrue(
      isTerminalSplitShortcut(event({ key: "\\", ctrlKey: true }), keybindings, {
        platform: "Win32",
        context: { terminalOpen: true, terminalFocus: false },
      }),
    );
    assert.isFalse(
      isTerminalSplitShortcut(event({ key: "\\", ctrlKey: true }), keybindings, {
        platform: "Win32",
        context: { terminalOpen: false, terminalFocus: false },
      }),
    );
    assert.isTrue(
      isTerminalNewShortcut(event({ key: "n", ctrlKey: true, shiftKey: true }), keybindings, {
        platform: "Win32",
        context: { terminalOpen: true, terminalFocus: false },
      }),
    );
  });

  it("supports when boolean literals", () => {
    const keybindings = compile([
      { shortcut: modShortcut("n"), command: "terminal.new", whenAst: whenIdentifier("true") },
      { shortcut: modShortcut("m"), command: "terminal.new", whenAst: whenIdentifier("false") },
    ]);

    assert.isTrue(
      isTerminalNewShortcut(event({ key: "n", ctrlKey: true }), keybindings, {
        platform: "Linux",
      }),
    );
    assert.isFalse(
      isTerminalNewShortcut(event({ key: "m", ctrlKey: true }), keybindings, {
        platform: "Linux",
      }),
    );
  });
});

describe("shortcutLabelForCommand", () => {
  it("returns the effective binding label", () => {
    const bindings = compile([
      {
        shortcut: modShortcut("\\"),
        command: "terminal.split",
        whenAst: whenIdentifier("terminalFocus"),
      },
      {
        shortcut: modShortcut("\\", { shiftKey: true }),
        command: "terminal.split",
        whenAst: whenNot(whenIdentifier("terminalFocus")),
      },
    ]);
    assert.strictEqual(
      shortcutLabelForCommand(bindings, "terminal.split", {
        platform: "Linux",
        context: { terminalFocus: false },
      }),
      "Ctrl+Shift+\\",
    );
  });

  it("returns effective labels for non-terminal commands", () => {
    assert.strictEqual(shortcutLabelForCommand(DEFAULT_BINDINGS, "chat.new", "MacIntel"), "⇧⌘O");
    assert.strictEqual(shortcutLabelForCommand(DEFAULT_BINDINGS, "diff.toggle", "Linux"), "Ctrl+D");
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "workspace.files", "MacIntel"),
      "⌘P",
    );
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "workspace.review", "MacIntel"),
      "⌃⇧G",
    );
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "commandPalette.toggle", "MacIntel"),
      "⌘K",
    );
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "sidebar.showInbox", "MacIntel"),
      "⇧⌘I",
    );
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "sidebar.showProjects", "Linux"),
      "Ctrl+Shift+P",
    );
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "modelPicker.toggle", "Linux"),
      "Ctrl+Shift+M",
    );
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "editor.openFavorite", "Linux"),
      "Ctrl+O",
    );
    assert.strictEqual(shortcutLabelForCommand(DEFAULT_BINDINGS, "thread.find", "MacIntel"), "⌘F");
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "thread.pinToggle", "MacIntel"),
      "⌥⌘P",
    );
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "thread.jump.3", "MacIntel"),
      "⌘3",
    );
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "thread.previous", "Linux"),
      "Ctrl+Shift+[",
    );
    assert.strictEqual(
      shortcutLabelForCommand(DEFAULT_BINDINGS, "modelPicker.jump.3", {
        platform: "MacIntel",
        context: { modelPickerOpen: true },
      }),
      "⌘3",
    );
  });

  it("returns null for commands shadowed by a later conflicting shortcut", () => {
    const bindings = compile([
      { shortcut: modShortcut("1", { shiftKey: true }), command: "thread.jump.1" },
      { shortcut: modShortcut("1", { shiftKey: true }), command: "thread.jump.7" },
    ]);

    assert.isNull(shortcutLabelForCommand(bindings, "thread.jump.1", "MacIntel"));
    assert.strictEqual(shortcutLabelForCommand(bindings, "thread.jump.7", "MacIntel"), "⇧⌘1");
  });

  it("respects when-context while resolving labels", () => {
    const bindings = compile([
      { shortcut: modShortcut("d"), command: "diff.toggle" },
      {
        shortcut: modShortcut("d"),
        command: "terminal.split",
        whenAst: whenIdentifier("terminalFocus"),
      },
    ]);

    assert.strictEqual(
      shortcutLabelForCommand(bindings, "diff.toggle", {
        platform: "Linux",
        context: { terminalFocus: false },
      }),
      "Ctrl+D",
    );
    assert.isNull(
      shortcutLabelForCommand(bindings, "diff.toggle", {
        platform: "Linux",
        context: { terminalFocus: true },
      }),
    );
    assert.strictEqual(
      shortcutLabelForCommand(bindings, "terminal.split", {
        platform: "Linux",
        context: { terminalFocus: true },
      }),
      "Ctrl+D",
    );
  });
});

describe("thread navigation helpers", () => {
  it("maps jump commands to visible thread indices", () => {
    assert.strictEqual(threadJumpCommandForIndex(0), "thread.jump.1");
    assert.strictEqual(threadJumpCommandForIndex(2), "thread.jump.3");
    assert.isNull(threadJumpCommandForIndex(9));
    assert.strictEqual(threadJumpIndexFromCommand("thread.jump.1"), 0);
    assert.strictEqual(threadJumpIndexFromCommand("thread.jump.3"), 2);
    assert.isNull(threadJumpIndexFromCommand("thread.next"));
  });

  it("maps traversal commands to directions", () => {
    assert.strictEqual(threadTraversalDirectionFromCommand("thread.previous"), "previous");
    assert.strictEqual(threadTraversalDirectionFromCommand("thread.next"), "next");
    assert.isNull(threadTraversalDirectionFromCommand("thread.jump.1"));
    assert.isNull(threadTraversalDirectionFromCommand(null));
  });

  it("shows jump hints only when configured modifiers match", () => {
    assert.isTrue(
      shouldShowThreadJumpHintsForModifiers(event({ metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
      }),
    );
    assert.isFalse(
      shouldShowThreadJumpHintsForModifiers(
        event({ metaKey: true, shiftKey: true }),
        DEFAULT_BINDINGS,
        {
          platform: "MacIntel",
        },
      ),
    );
    assert.isTrue(
      shouldShowThreadJumpHintsForModifiers(event({ ctrlKey: true }), DEFAULT_BINDINGS, {
        platform: "Linux",
      }),
    );
  });
});

describe("model picker navigation helpers", () => {
  it("maps jump commands to visible model indices", () => {
    assert.strictEqual(modelPickerJumpCommandForIndex(0), "modelPicker.jump.1");
    assert.strictEqual(modelPickerJumpCommandForIndex(2), "modelPicker.jump.3");
    assert.isNull(modelPickerJumpCommandForIndex(9));
    assert.strictEqual(modelPickerJumpIndexFromCommand("modelPicker.jump.1"), 0);
    assert.strictEqual(modelPickerJumpIndexFromCommand("modelPicker.jump.3"), 2);
    assert.isNull(modelPickerJumpIndexFromCommand("thread.jump.1"));
  });

  it("shows jump hints only while the model picker context is active", () => {
    assert.isFalse(
      shouldShowModelPickerJumpHints(event({ metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { modelPickerOpen: false },
      }),
    );
    assert.isTrue(
      shouldShowModelPickerJumpHints(event({ metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { modelPickerOpen: true },
      }),
    );
  });
});

describe("chat/editor shortcuts", () => {
  it("matches chat.new shortcut", () => {
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "o", metaKey: true, shiftKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
      }),
      "chat.new",
    );
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "o", ctrlKey: true, shiftKey: true }), DEFAULT_BINDINGS, {
        platform: "Linux",
      }),
      "chat.new",
    );
  });

  it("matches chat.newLocal shortcut", () => {
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "n", metaKey: true, shiftKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
      }),
      "chat.newLocal",
    );
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "n", ctrlKey: true, shiftKey: true }), DEFAULT_BINDINGS, {
        platform: "Linux",
      }),
      "chat.newLocal",
    );
  });

  it("matches editor.openFavorite shortcut", () => {
    assert.isTrue(
      isOpenFavoriteEditorShortcut(event({ key: "o", metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
      }),
    );
    assert.isTrue(
      isOpenFavoriteEditorShortcut(event({ key: "o", ctrlKey: true }), DEFAULT_BINDINGS, {
        platform: "Linux",
      }),
    );
  });

  it("matches commandPalette.toggle shortcut outside terminal focus", () => {
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "k", metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: false },
      }),
      "commandPalette.toggle",
    );
    assert.notStrictEqual(
      resolveShortcutCommand(event({ key: "k", metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: true },
      }),
      "commandPalette.toggle",
    );
  });

  it("resolves both sidebar-mode shortcuts outside terminal focus", () => {
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "i", metaKey: true, shiftKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: false },
      }),
      "sidebar.showInbox",
    );
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "p", ctrlKey: true, shiftKey: true }), DEFAULT_BINDINGS, {
        platform: "Linux",
        context: { terminalFocus: false },
      }),
      "sidebar.showProjects",
    );
  });

  it("matches diff.toggle shortcut outside terminal focus", () => {
    assert.isTrue(
      isDiffToggleShortcut(event({ key: "d", metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: false },
      }),
    );
    assert.isFalse(
      isDiffToggleShortcut(event({ key: "d", metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: true },
      }),
    );
  });

  it("matches thread.find shortcut outside terminal focus", () => {
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "f", metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: false },
      }),
      "thread.find",
    );
    assert.notStrictEqual(
      resolveShortcutCommand(event({ key: "f", metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: true },
      }),
      "thread.find",
    );
  });
});

describe("cross-command precedence", () => {
  it("uses when + order so a later focused rule overrides a global rule", () => {
    const keybindings = compile([
      { shortcut: modShortcut("n"), command: "chat.new" },
      {
        shortcut: modShortcut("n"),
        command: "terminal.new",
        whenAst: whenIdentifier("terminalFocus"),
      },
    ]);

    assert.isTrue(
      isTerminalNewShortcut(event({ key: "n", metaKey: true }), keybindings, {
        platform: "MacIntel",
        context: { terminalFocus: true },
      }),
    );
    assert.notStrictEqual(
      resolveShortcutCommand(event({ key: "n", metaKey: true }), keybindings, {
        platform: "MacIntel",
        context: { terminalFocus: true },
      }),
      "chat.new",
    );
    assert.isFalse(
      isTerminalNewShortcut(event({ key: "n", metaKey: true }), keybindings, {
        platform: "MacIntel",
        context: { terminalFocus: false },
      }),
    );
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "n", metaKey: true }), keybindings, {
        platform: "MacIntel",
        context: { terminalFocus: false },
      }),
      "chat.new",
    );
  });

  it("still lets a later global rule win when both rules match", () => {
    const keybindings = compile([
      {
        shortcut: modShortcut("n"),
        command: "terminal.new",
        whenAst: whenIdentifier("terminalFocus"),
      },
      { shortcut: modShortcut("n"), command: "chat.new" },
    ]);

    assert.isFalse(
      isTerminalNewShortcut(event({ key: "n", ctrlKey: true }), keybindings, {
        platform: "Linux",
        context: { terminalFocus: true },
      }),
    );
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "n", ctrlKey: true }), keybindings, {
        platform: "Linux",
        context: { terminalFocus: true },
      }),
      "chat.new",
    );
  });
});

describe("isDialogShortcutTarget", () => {
  it("does not treat non-element event targets as dialog shortcuts", () => {
    assert.isFalse(isDialogShortcutTarget(null));
    assert.isFalse(isDialogShortcutTarget(new EventTarget()));
  });
});

describe("resolveShortcutCommand", () => {
  it("ignores bare modifier key events", () => {
    assert.isTrue(isBareModifierKeyEvent(event({ key: "Meta", metaKey: true })));
    assert.isTrue(isBareModifierKeyEvent(event({ key: "Alt", altKey: true })));
    assert.isTrue(isBareModifierKeyEvent(event({ key: "Control", ctrlKey: true })));
    assert.isTrue(isBareModifierKeyEvent(event({ key: "Shift", shiftKey: true })));
    assert.isFalse(isBareModifierKeyEvent(event({ key: "1", metaKey: true })));

    assert.isNull(
      resolveShortcutCommand(event({ key: "Meta", metaKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
      }),
    );
    assert.isNull(
      resolveShortcutCommand(event({ key: "Alt", altKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
      }),
    );
  });

  it("matches exact platform mod shortcuts only with the intended modifiers", () => {
    assert.isTrue(
      matchesExactModShortcut(event({ key: "1", metaKey: true }), "1", {
        platform: "MacIntel",
      }),
    );
    assert.isTrue(
      matchesExactModShortcut(event({ key: "1", ctrlKey: true }), "1", {
        platform: "Linux",
      }),
    );
    assert.isFalse(
      matchesExactModShortcut(event({ key: "1", metaKey: true, altKey: true }), "1", {
        platform: "MacIntel",
      }),
    );
    assert.isFalse(
      matchesExactModShortcut(event({ key: "1", metaKey: true, ctrlKey: true }), "1", {
        platform: "MacIntel",
      }),
    );
    assert.isFalse(
      matchesExactModShortcut(event({ key: "Meta", metaKey: true }), "meta", {
        platform: "MacIntel",
      }),
    );
  });

  it("detects the no-modifier state exactly", () => {
    assert.isTrue(hasNoShortcutModifiers(event()));
    assert.isFalse(hasNoShortcutModifiers(event({ altKey: true })));
    assert.isFalse(hasNoShortcutModifiers(event({ metaKey: true })));
  });

  it("returns dynamic script commands", () => {
    const keybindings = compile([{ shortcut: modShortcut("r"), command: "script.setup.run" }]);

    assert.strictEqual(
      resolveShortcutCommand(event({ key: "r", ctrlKey: true }), keybindings, {
        platform: "Linux",
      }),
      "script.setup.run",
    );
  });

  it("resolves the active-thread pin toggle outside terminal focus", () => {
    assert.strictEqual(
      resolveShortcutCommand(event({ key: "p", metaKey: true, altKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: false },
      }),
      "thread.pinToggle",
    );
    assert.isNull(
      resolveShortcutCommand(event({ key: "p", metaKey: true, altKey: true }), DEFAULT_BINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus: true },
      }),
    );
  });

  it("matches bracket shortcuts using the physical key code", () => {
    assert.strictEqual(
      resolveShortcutCommand(
        event({ key: "{", code: "BracketLeft", metaKey: true, shiftKey: true }),
        DEFAULT_BINDINGS,
        {
          platform: "MacIntel",
        },
      ),
      "thread.previous",
    );
    assert.strictEqual(
      resolveShortcutCommand(
        event({ key: "}", code: "BracketRight", ctrlKey: true, shiftKey: true }),
        DEFAULT_BINDINGS,
        {
          platform: "Linux",
        },
      ),
      "thread.next",
    );
  });

  it("resolves the default split-view shortcuts from physical keys", () => {
    const resolve = (overrides: Partial<ShortcutEventLike>, context = {}) =>
      resolveShortcutCommand(event(overrides), APP_DEFAULT_RESOLVED_KEYBINDINGS, {
        platform: "MacIntel",
        context,
      });
    assert.strictEqual(resolve({ key: "\\", code: "Backslash", metaKey: true }), "pane.split");
    // Shift turns the key into "|"; the physical code still names the binding.
    assert.strictEqual(
      resolve({ key: "|", code: "Backslash", metaKey: true, shiftKey: true }),
      "pane.close",
    );
    // Option rewrites bracket keys on macOS ("‘", "“").
    assert.strictEqual(
      resolve({ key: "‘", code: "BracketRight", metaKey: true, altKey: true }),
      "pane.focusNext",
    );
    assert.strictEqual(
      resolve({ key: "“", code: "BracketLeft", metaKey: true, altKey: true }),
      "pane.focusPrevious",
    );
    // Terminal input keeps the split and close keys.
    assert.strictEqual(
      resolve({ key: "\\", code: "Backslash", metaKey: true }, { terminalFocus: true }),
      null,
    );
    assert.strictEqual(
      shortcutLabelForCommand(APP_DEFAULT_RESOLVED_KEYBINDINGS, "pane.close", "MacIntel"),
      "⇧⌘\\",
    );
  });

  it("resolves the default history, interrupt and copy shortcuts outside the terminal", () => {
    const resolve = (overrides: Partial<ShortcutEventLike>, platform = "MacIntel", context = {}) =>
      resolveShortcutCommand(event(overrides), APP_DEFAULT_RESOLVED_KEYBINDINGS, {
        platform,
        context,
      });
    const back = { key: "[", code: "BracketLeft", metaKey: true };
    const forward = { key: "]", code: "BracketRight", metaKey: true };
    const interrupt = { key: ".", code: "Period", metaKey: true };
    const copyReference = { key: "c", code: "KeyC", metaKey: true, shiftKey: true };
    assert.strictEqual(resolve(back), "navigation.back");
    assert.strictEqual(resolve(forward), "navigation.forward");
    assert.strictEqual(resolve(interrupt), "thread.interrupt");
    assert.strictEqual(resolve(copyReference), "thread.copyReference");
    assert.strictEqual(
      resolve({ key: "]", code: "BracketRight", ctrlKey: true }, "Linux"),
      "navigation.forward",
    );
    assert.strictEqual(
      resolve({ key: "C", code: "KeyC", ctrlKey: true, shiftKey: true }, "Linux"),
      "thread.copyReference",
    );
    // German layouts type "ü" on the physical [ key.
    assert.strictEqual(
      resolve({ key: "ü", code: "BracketLeft", metaKey: true }),
      "navigation.back",
    );
    for (const overrides of [back, forward, interrupt, copyReference]) {
      assert.isNull(resolve(overrides, "MacIntel", { terminalFocus: true }));
    }
    // Shift and Option keep the bracket keys' thread and pane commands.
    assert.strictEqual(
      resolve({ key: "{", code: "BracketLeft", metaKey: true, shiftKey: true }),
      "thread.previous",
    );
    assert.strictEqual(
      resolve({ key: "“", code: "BracketLeft", metaKey: true, altKey: true }),
      "pane.focusPrevious",
    );
  });

  it("resolves the default close and reopen view shortcuts outside the terminal", () => {
    const resolve = (overrides: Partial<ShortcutEventLike>, terminalFocus = false) =>
      resolveShortcutCommand(event(overrides), APP_DEFAULT_RESOLVED_KEYBINDINGS, {
        platform: "MacIntel",
        context: { terminalFocus },
      });
    assert.strictEqual(resolve({ key: "w", metaKey: true }), "view.close");
    // The focused terminal keeps mod+w for closing itself.
    assert.strictEqual(resolve({ key: "w", metaKey: true }, true), "terminal.close");
    assert.strictEqual(
      resolve({ key: "T", code: "KeyT", metaKey: true, shiftKey: true }),
      "view.reopenClosed",
    );
    assert.isNull(resolve({ key: "T", code: "KeyT", metaKey: true, shiftKey: true }, true));
  });

  it("also closes and reopens views with keys a browser tab passes to the page", () => {
    const resolve = (overrides: Partial<ShortcutEventLike>, platform: string) =>
      resolveShortcutCommand(event(overrides), APP_DEFAULT_RESOLVED_KEYBINDINGS, {
        platform,
        context: { terminalFocus: false },
      });
    // A browser tab never passes ctrl+w and ctrl+shift+t to the page.
    assert.strictEqual(
      resolve({ key: "w", code: "KeyW", ctrlKey: true, altKey: true }, "Linux x86_64"),
      "view.close",
    );
    assert.strictEqual(
      resolve({ key: "T", code: "KeyT", ctrlKey: true, altKey: true, shiftKey: true }, "Win32"),
      "view.reopenClosed",
    );
    // Option changes the letter on macOS; the physical key still matches.
    assert.strictEqual(
      resolve({ key: "∑", code: "KeyW", metaKey: true, altKey: true }, "MacIntel"),
      "view.close",
    );
    // Labels show the keys that work in a browser tab too.
    assert.strictEqual(
      shortcutLabelForCommand(APP_DEFAULT_RESOLVED_KEYBINDINGS, "view.close", "Linux x86_64"),
      "Ctrl+Alt+W",
    );
    assert.strictEqual(
      shortcutLabelForCommand(APP_DEFAULT_RESOLVED_KEYBINDINGS, "view.reopenClosed", "MacIntel"),
      "⌥⇧⌘T",
    );
  });

  it("opens quick open on mod+p, find in files on mod+shift+f and the Files panel on mod+shift+e by default", () => {
    const resolve = (
      overrides: Partial<ShortcutEventLike>,
      keybindings = APP_DEFAULT_RESOLVED_KEYBINDINGS,
      context = {},
    ) => resolveShortcutCommand(event(overrides), keybindings, { platform: "MacIntel", context });
    assert.strictEqual(resolve({ key: "p", code: "KeyP", metaKey: true }), "workspace.quickOpen");
    assert.strictEqual(
      resolve({ key: "F", code: "KeyF", metaKey: true, shiftKey: true }),
      "workspace.findInFiles",
    );
    // Thread search keeps mod+f.
    assert.strictEqual(resolve({ key: "f", code: "KeyF", metaKey: true }), "thread.find");
    assert.strictEqual(
      resolve({ key: "E", code: "KeyE", metaKey: true, shiftKey: true }),
      "workspace.files",
    );
    assert.strictEqual(
      shortcutLabelForCommand(APP_DEFAULT_RESOLVED_KEYBINDINGS, "workspace.files", "MacIntel"),
      "⇧⌘E",
    );
    // Terminal input keeps the key.
    assert.isNull(
      resolve({ key: "p", code: "KeyP", metaKey: true }, APP_DEFAULT_RESOLVED_KEYBINDINGS, {
        terminalFocus: true,
      }),
    );
    // A user's own mod+p rule for the Files panel still wins.
    const filesOnModP = resolveAppKeybindings({
      rules: [{ key: "mod+p", command: "workspace.files", when: "!terminalFocus" }],
      disabledCommands: [],
    });
    assert.strictEqual(
      resolve({ key: "p", code: "KeyP", metaKey: true }, filesOnModP),
      "workspace.files",
    );
  });

  it("matches alt+letter bindings through macOS Option dead keys and rewritten characters", () => {
    // The default is client-only: a node sends every default to clients that may predate the command.
    assert.isFalse(
      NODE_DEFAULT_RESOLVED_KEYBINDINGS.some((rule) => rule.command === "chat.newWithoutProject"),
    );
    const resolve = (overrides: Partial<ShortcutEventLike>, platform = "MacIntel") =>
      resolveShortcutCommand(event(overrides), APP_DEFAULT_RESOLVED_KEYBINDINGS, {
        platform,
        context: { terminalFocus: false },
      });
    // Option+N is the dead tilde key on macOS; the physical key names the binding.
    assert.strictEqual(
      resolve({ key: "Dead", code: "KeyN", metaKey: true, altKey: true }),
      "chat.newWithoutProject",
    );
    // Option+P produces "π".
    assert.strictEqual(
      resolve({ key: "π", code: "KeyP", metaKey: true, altKey: true }),
      "thread.pinToggle",
    );
    // Layouts that report the letter keep using it (Linux Ctrl+Alt+N).
    assert.strictEqual(
      resolve({ key: "n", code: "KeyN", ctrlKey: true, altKey: true }, "Linux"),
      "chat.newWithoutProject",
    );
    // A non-QWERTY layout whose physical KeyN yields "b" does not trigger an N binding.
    assert.notStrictEqual(
      resolve({ key: "b", code: "KeyN", metaKey: true, altKey: true }),
      "chat.newWithoutProject",
    );
    // Without Alt the physical key never stands in for the produced character.
    assert.isNull(resolve({ key: "Dead", code: "KeyN", metaKey: true }));
  });

  it("matches Ctrl+Alt defaults by their physical key outside a text field", () => {
    const resolve = (overrides: Partial<ShortcutEventLike>) =>
      resolveShortcutCommand(
        event({ ctrlKey: true, altKey: true, ...overrides }),
        APP_DEFAULT_RESOLVED_KEYBINDINGS,
        { platform: "Win32", context: { terminalFocus: false } },
      );
    const altGraph = { getModifierState: (key: string) => key === "AltGraph" };
    // Windows reports Ctrl+Alt as AltGr. Outside a text field it types nothing, so
    // US-International Ctrl+Alt+P ("ö") and Ctrl+Alt+N ("ñ") and Polish (Programmers)
    // Ctrl+Alt+N ("ń") keep their shortcuts. Text fields are covered in dialog.browser.tsx.
    assert.strictEqual(resolve({ key: "ö", code: "KeyP" }), "thread.pinToggle");
    assert.strictEqual(resolve({ key: "ñ", code: "KeyN" }), "chat.newWithoutProject");
    assert.strictEqual(resolve({ key: "ń", code: "KeyN", ...altGraph }), "chat.newWithoutProject");
    // US-International Ctrl+Alt+[ reports "«" with AltGraph.
    assert.strictEqual(
      resolve({ key: "«", code: "BracketLeft", ...altGraph }),
      "pane.focusPrevious",
    );
  });

  it("opens or minimizes the side chat on ⌘⌥S (Ctrl+Alt+S elsewhere), apart from snooze", () => {
    const resolve = (overrides: Partial<ShortcutEventLike>, platform = "MacIntel", context = {}) =>
      resolveShortcutCommand(event(overrides), APP_DEFAULT_RESOLVED_KEYBINDINGS, {
        platform,
        context,
      });
    // Option+S types "ß" on macOS; the physical key names the binding.
    const optionS = { key: "ß", code: "KeyS", metaKey: true, altKey: true };
    assert.strictEqual(resolve(optionS), "sideChat.toggle");
    assert.strictEqual(
      resolve({ key: "s", code: "KeyS", ctrlKey: true, altKey: true }, "Linux"),
      "sideChat.toggle",
    );
    assert.isNull(resolve(optionS, "MacIntel", { terminalFocus: true }));
    // Shift makes it snooze, and ⌘S alone stays the composer stash.
    assert.strictEqual(resolve({ ...optionS, key: "S", shiftKey: true }), "thread.snooze");
    assert.strictEqual(resolve({ key: "s", code: "KeyS", metaKey: true }), "composer.stash");
    const label = (platform: string) =>
      shortcutLabelForCommand(APP_DEFAULT_RESOLVED_KEYBINDINGS, "sideChat.toggle", platform);
    assert.strictEqual(label("MacIntel"), "⌥⌘S");
    assert.strictEqual(label("Linux"), "Ctrl+Alt+S");
  });

  it("resolves the next thread that needs you outside the terminal", () => {
    // The default is client-only: a node sends every default to clients that may predate the command.
    assert.isFalse(
      NODE_DEFAULT_RESOLVED_KEYBINDINGS.some((rule) =>
        rule.command.startsWith("thread.attention."),
      ),
    );
    const resolve = (overrides: Partial<ShortcutEventLike>, platform = "MacIntel", context = {}) =>
      resolveShortcutCommand(event(overrides), APP_DEFAULT_RESOLVED_KEYBINDINGS, {
        platform,
        context,
      });
    // Option+A types "å" on macOS; the physical key names the binding.
    const optionA = { key: "å", code: "KeyA", metaKey: true, altKey: true };
    assert.strictEqual(resolve(optionA), "thread.attention.next");
    assert.strictEqual(
      resolve({ key: "a", code: "KeyA", ctrlKey: true, altKey: true }, "Linux"),
      "thread.attention.next",
    );
    assert.isNull(resolve(optionA, "MacIntel", { terminalFocus: true }));
    // Polish AltGr+A, reported as Ctrl+Alt on Windows, types "ą" only in a text field
    // (dialog.browser.tsx covers that); anywhere else the A key names the binding.
    assert.strictEqual(
      resolve({ key: "ą", code: "KeyA", ctrlKey: true, altKey: true }, "Win32"),
      "thread.attention.next",
    );
    const label = (command: KeybindingCommand, platform: string) =>
      shortcutLabelForCommand(APP_DEFAULT_RESOLVED_KEYBINDINGS, command, platform);
    assert.strictEqual(label("thread.attention.next", "MacIntel"), "⌥⌘A");
    assert.strictEqual(label("thread.attention.next", "Linux"), "Ctrl+Alt+A");
    assert.isNull(label("thread.attention.previous", "MacIntel"));
  });
});

describe("formatShortcutLabel", () => {
  it("formats labels for macOS", () => {
    assert.strictEqual(
      formatShortcutLabel(modShortcut("d", { shiftKey: true }), "MacIntel"),
      "⇧⌘D",
    );
  });

  it("formats labels for non-macOS", () => {
    assert.strictEqual(
      formatShortcutLabel(modShortcut("d", { shiftKey: true }), "Linux"),
      "Ctrl+Shift+D",
    );
  });

  it("formats labels for plus key", () => {
    assert.strictEqual(formatShortcutLabel(modShortcut("+"), "MacIntel"), "⌘+");
    assert.strictEqual(formatShortcutLabel(modShortcut("+"), "Linux"), "Ctrl++");
  });
});

describe("isTerminalClearShortcut", () => {
  it("matches Ctrl+L on all platforms", () => {
    assert.isTrue(isTerminalClearShortcut(event({ key: "l", ctrlKey: true }), "Linux"));
    assert.isTrue(isTerminalClearShortcut(event({ key: "l", ctrlKey: true }), "MacIntel"));
  });

  it("matches Cmd+K on macOS", () => {
    assert.isTrue(isTerminalClearShortcut(event({ key: "k", metaKey: true }), "MacIntel"));
  });

  it("ignores non-keydown events", () => {
    assert.isFalse(
      isTerminalClearShortcut(event({ type: "keyup", key: "l", ctrlKey: true }), "Linux"),
    );
  });
});

describe("terminalDeleteShortcutData", () => {
  it("maps Cmd+Backspace on macOS to delete-to-line-start", () => {
    assert.strictEqual(
      terminalDeleteShortcutData(event({ key: "Backspace", metaKey: true }), "MacIntel"),
      "\u0015",
    );
  });

  it("ignores non-macOS platforms and modified variants", () => {
    assert.isNull(terminalDeleteShortcutData(event({ key: "Backspace", metaKey: true }), "Linux"));
    assert.isNull(
      terminalDeleteShortcutData(
        event({ key: "Backspace", metaKey: true, altKey: true }),
        "MacIntel",
      ),
    );
  });

  it("ignores non-keydown events", () => {
    assert.isNull(
      terminalDeleteShortcutData(
        event({ type: "keyup", key: "Backspace", metaKey: true }),
        "MacIntel",
      ),
    );
  });
});

describe("terminalNavigationShortcutData", () => {
  it("maps Option+Arrow on macOS to word movement", () => {
    assert.strictEqual(
      terminalNavigationShortcutData(event({ key: "ArrowLeft", altKey: true }), "MacIntel"),
      "\u001bb",
    );
    assert.strictEqual(
      terminalNavigationShortcutData(event({ key: "ArrowRight", altKey: true }), "MacIntel"),
      "\u001bf",
    );
  });

  it("maps Cmd+Arrow on macOS to line movement", () => {
    assert.strictEqual(
      terminalNavigationShortcutData(event({ key: "ArrowLeft", metaKey: true }), "MacIntel"),
      "\u0001",
    );
    assert.strictEqual(
      terminalNavigationShortcutData(event({ key: "ArrowRight", metaKey: true }), "MacIntel"),
      "\u0005",
    );
  });

  it("maps Ctrl+Arrow on non-macOS to word movement", () => {
    assert.strictEqual(
      terminalNavigationShortcutData(event({ key: "ArrowLeft", ctrlKey: true }), "Win32"),
      "\u001bb",
    );
    assert.strictEqual(
      terminalNavigationShortcutData(event({ key: "ArrowRight", ctrlKey: true }), "Linux"),
      "\u001bf",
    );
  });

  it("rejects unsupported combinations", () => {
    assert.isNull(
      terminalNavigationShortcutData(
        event({ key: "ArrowLeft", shiftKey: true, altKey: true }),
        "MacIntel",
      ),
    );
    assert.isNull(
      terminalNavigationShortcutData(event({ key: "ArrowLeft", metaKey: true }), "Linux"),
    );
    assert.isNull(terminalNavigationShortcutData(event({ key: "a", altKey: true }), "MacIntel"));
  });

  it("ignores non-keydown events", () => {
    assert.isNull(
      terminalNavigationShortcutData(
        event({ type: "keyup", key: "ArrowLeft", altKey: true }),
        "MacIntel",
      ),
    );
  });
});

describe("plus key parsing", () => {
  it("matches the plus key shortcut", () => {
    const plusBindings = compile([{ shortcut: modShortcut("+"), command: "terminal.toggle" }]);
    assert.isTrue(
      isTerminalToggleShortcut(event({ key: "+", metaKey: true }), plusBindings, {
        platform: "MacIntel",
      }),
    );
    assert.isTrue(
      isTerminalToggleShortcut(event({ key: "+", ctrlKey: true }), plusBindings, {
        platform: "Linux",
      }),
    );
  });
});

describe("open chat tab shortcuts", () => {
  const resolve = (
    overrides: Partial<ShortcutEventLike>,
    platform: string,
    context: { terminalFocus?: boolean } = {},
  ) =>
    resolveShortcutCommand(event(overrides), APP_DEFAULT_RESOLVED_KEYBINDINGS, {
      platform,
      context,
    });

  it("steps tabs with Cmd+Ctrl+Left/Right on macOS, also from the terminal", () => {
    const right = { key: "ArrowRight", metaKey: true, ctrlKey: true };
    const left = { key: "ArrowLeft", metaKey: true, ctrlKey: true };
    assert.strictEqual(resolve(right, "MacIntel"), "threadTab.next");
    assert.strictEqual(resolve(left, "MacIntel"), "threadTab.previous");
    assert.strictEqual(resolve(right, "MacIntel", { terminalFocus: true }), "threadTab.next");
    // Ctrl+PageDown is a Windows and Linux chord.
    assert.isNull(resolve({ key: "PageDown", ctrlKey: true }, "MacIntel"));
  });

  it("steps tabs with Ctrl+PageUp/PageDown elsewhere, leaving them to a focused terminal", () => {
    assert.strictEqual(resolve({ key: "PageDown", ctrlKey: true }, "Linux"), "threadTab.next");
    assert.strictEqual(resolve({ key: "PageUp", ctrlKey: true }, "Win32"), "threadTab.previous");
    assert.isNull(resolve({ key: "PageDown", ctrlKey: true }, "Linux", { terminalFocus: true }));
    // `mod+ctrl` is plain Ctrl there: word movement must stay with the text field.
    assert.isNull(resolve({ key: "ArrowRight", ctrlKey: true }, "Linux"));
  });

  it("labels the shortcut of the platform", () => {
    assert.strictEqual(
      shortcutLabelForCommand(APP_DEFAULT_RESOLVED_KEYBINDINGS, "threadTab.next", "MacIntel"),
      "⌃⌘Right",
    );
    assert.strictEqual(
      shortcutLabelForCommand(APP_DEFAULT_RESOLVED_KEYBINDINGS, "threadTab.next", "Linux"),
      "Ctrl+PageDown",
    );
  });
});

describe("send and go to the next thread", () => {
  const resolve = (
    overrides: Partial<ShortcutEventLike>,
    platform: string,
    context: { composerFocus?: boolean; modEnterSends?: boolean } = {},
  ) =>
    resolveShortcutCommand(event(overrides), APP_DEFAULT_RESOLVED_KEYBINDINGS, {
      platform,
      context: { composerFocus: true, ...context },
    });
  const modEnter = { key: "Enter", metaKey: true };
  const modShiftEnter = { key: "Enter", metaKey: true, shiftKey: true };

  it("takes Mod+Enter in the focused composer while Enter sends", () => {
    assert.strictEqual(resolve(modEnter, "MacIntel"), "composer.sendAndNextThread");
    assert.strictEqual(
      resolve({ key: "Enter", ctrlKey: true }, "Linux"),
      "composer.sendAndNextThread",
    );
    assert.isNull(resolve(modShiftEnter, "MacIntel"));
    assert.isNull(resolve({ key: "Enter" }, "MacIntel"));
    assert.isNull(resolve(modEnter, "MacIntel", { composerFocus: false }));
    assert.strictEqual(
      shortcutLabelForCommand(APP_DEFAULT_RESOLVED_KEYBINDINGS, "composer.sendAndNextThread", {
        platform: "MacIntel",
        context: { composerFocus: true },
      }),
      "⌘Enter",
    );
  });

  it("moves to Mod+Shift+Enter while Mod+Enter is the plain send", () => {
    const sends = { modEnterSends: true };
    assert.strictEqual(resolve(modShiftEnter, "MacIntel", sends), "composer.sendAndNextThread");
    assert.strictEqual(
      resolve({ key: "Enter", ctrlKey: true, shiftKey: true }, "Win32", sends),
      "composer.sendAndNextThread",
    );
    assert.isNull(resolve(modEnter, "MacIntel", sends));
    assert.strictEqual(
      shortcutLabelForCommand(APP_DEFAULT_RESOLVED_KEYBINDINGS, "composer.sendAndNextThread", {
        platform: "Linux",
        context: { composerFocus: true, modEnterSends: true },
      }),
      "Ctrl+Shift+Enter",
    );
  });

  it("keeps any other key it is bound to", () => {
    const bindings = compile([
      { shortcut: modShortcut("j"), command: "composer.sendAndNextThread" },
      { shortcut: modShortcut("enter", { shiftKey: true }), command: "terminal.toggle" },
    ]);
    const resolveCustom = (overrides: Partial<ShortcutEventLike>) =>
      resolveShortcutCommand(event(overrides), bindings, {
        platform: "MacIntel",
        context: { modEnterSends: true },
      });
    assert.strictEqual(resolveCustom({ key: "j", metaKey: true }), "composer.sendAndNextThread");
    assert.strictEqual(resolveCustom(modShiftEnter), "terminal.toggle");
  });
});
