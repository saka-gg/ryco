import RycoDesign
import RycoRuntime
import RycoTerminal
import SwiftUI

/// The keys a phone's keyboard lacks, over it and also without it: a program can be stopped while
/// its output fills the screen.
struct TerminalKeyBar: View {
  let model: TerminalModel
  let state: TerminalScreenTopic.State

  var body: some View {
    HStack(spacing: 0) {
      ScrollView(.horizontal) {
        HStack(spacing: .ryco.x1) {
          ForEach(model.store.lists.keys.rows) { key($0.value) }
        }
        .padding(.horizontal, .ryco.x2)
      }
      .scrollIndicators(.hidden)
      Divider().overlay(Color.ryco.border).padding(.vertical, .ryco.x2)
      // The system's own button: it needs no permission to read the clipboard.
      PasteButton(payloadType: String.self) { texts in
        if let text = texts.first { model.paste(text) }
      }
      .labelStyle(.iconOnly)
      .buttonBorderShape(.capsule)
      .tint(.ryco.accentStrong)
      .frame(minWidth: .ryco.touchTarget, minHeight: .ryco.touchTarget)
      .disabled(state.pasting)
      .accessibilityLabel(state.labels.paste)
      .accessibilityIdentifier("terminal.paste")
      .padding(.leading, .ryco.x1)
      Button {
        if model.isKeyboardShown { model.screen.hideKeyboard() } else { model.screen.showKeyboard() }
      } label: {
        RycoSymbol(
          model.isKeyboardShown ? "keyboard.chevron.compact.down" : "keyboard", size: 19
        )
        .foregroundStyle(.ryco.icon)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .accessibilityLabel(
        model.isKeyboardShown ? state.labels.hideKeyboard : state.labels.showKeyboard)
      .accessibilityIdentifier("terminal.keyboard")
      .padding(.trailing, .ryco.x1)
    }
    // Keys stay the size of a keyboard's, so that the one that stops a program stays in sight.
    // Held down, each shows large.
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    // The line between the keys would take all the height there is.
    .fixedSize(horizontal: false, vertical: true)
    .padding(.vertical, .ryco.x1)
    // It takes its place also when nothing can be typed: the program's screen keeps its size.
    .disabled(!state.writable)
    .opacity(state.writable ? 1 : 0.4)
    .background(.ryco.screen)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("terminal.keys")
  }

  private func key(_ key: TerminalBarKey) -> some View {
    let isHeld =
      key.kind == .control && model.held.contains(.control)
      || key.kind == .option && model.held.contains(.option)
    return Button {
      model.press(key.kind)
    } label: {
      face(key.kind)
        .foregroundStyle(isHeld ? .ryco.primaryForeground : .ryco.foreground)
        .padding(.horizontal, .ryco.x2)
        .frame(minWidth: .ryco.touchTarget, minHeight: 36)
        .background(isHeld ? .ryco.primary : .ryco.subtleStrong, in: .ryco(.block))
        .frame(minHeight: .ryco.touchTarget)
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .buttonRepeatBehavior(key.kind.repeats ? .enabled : .disabled)
    .accessibilityLabel(key.name)
    .accessibilityShowsLargeContentViewer { Text(key.name) }
    .accessibilityAddTraits(isHeld ? .isSelected : [])
    .accessibilityIdentifier("terminal.key.\(key.kind.rawValue)")
  }

  /// What is printed on the key, the same in every language.
  @ViewBuilder private func face(_ kind: TerminalBarKeyKind) -> some View {
    switch kind {
    case .up: RycoSymbol("arrow.up", size: 15, weight: .medium)
    case .down: RycoSymbol("arrow.down", size: 15, weight: .medium)
    case .left: RycoSymbol("arrow.left", size: 15, weight: .medium)
    case .right: RycoSymbol("arrow.right", size: 15, weight: .medium)
    default: Text(kind.face).rycoMono(.label).fixedSize()
    }
  }
}

extension TerminalBarKeyKind {
  fileprivate var repeats: Bool {
    switch self {
    case .up, .down, .left, .right, .pageUp, .pageDown: true
    default: false
    }
  }

  fileprivate var face: String {
    switch self {
    case .escape: "esc"
    case .tab: "tab"
    case .control: "ctrl"
    case .option: "alt"
    case .interrupt: "^C"
    case .up: "↑"
    case .down: "↓"
    case .left: "←"
    case .right: "→"
    case .pipe: "|"
    case .slash: "/"
    case .hyphen: "-"
    case .tilde: "~"
    case .home: "home"
    case .end: "end"
    case .pageUp: "pgup"
    case .pageDown: "pgdn"
    case .search: "^R"
    case .endOfInput: "^D"
    case .suspend: "^Z"
    case .clearScreen: "^L"
    }
  }
}
