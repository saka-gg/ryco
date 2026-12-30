import RycoDesign
import RycoRuntime
import SwiftUI

/// One row with its control. What it shows is always what the core last said.
struct SettingsRowView: View {
  let row: SettingsRow
  let open: (SettingsTarget) -> Void
  let prompt: (SettingsControlPrompt) -> Void
  let change: (SettingsChange) -> Void

  var body: some View {
    content.disabled(!row.isEnabled)
  }

  @ViewBuilder private var content: some View {
    switch row.control {
    case .noneValue: label {}.accessibilityElement(children: .combine)
    case .note(let note): NoteRow(text: row.label, note: note)
    case .open(let control):
      button {
        open(control.target)
      } accessory: {
        if row.isEnabled { RycoRowChevron() }
      }
    case .switch(let control):
      // The switch reads the row out.
      SwitchRow(row: row, isOn: control.isOn) { change(.switch(.init(isOn: $0))) }
    case .choice(let control):
      button { change(.tap(.init())) } accessory: {}
        .accessibilityAddTraits(control.isSelected ? .isSelected : [])
    case .step(let control):
      RycoListRow(row.label, detail: row.detail, symbol: row.symbol, stacksAccessory: true) {
        RycoValueStepper(
          row.value ?? "", decreaseLabel: control.decreaseLabel,
          increaseLabel: control.increaseLabel, canDecrease: control.canDecrease,
          canIncrease: control.canIncrease
        ) { change(.step(.init(direction: $0 ? .increase : .decrease))) }
      }
      .accessibilityElement(children: .contain)
    case .button: button { change(.tap(.init())) } accessory: {}
    case .menu(let control):
      RycoMenu(
        control.choices.map { RycoMenuAction(id: $0.id, title: $0.label, isOn: $0.isSelected) },
        title: control.message
      ) {
        change(.choose(.init(choice: $0)))
      } label: {
        label {
          if row.isEnabled {
            RycoSymbol("chevron.up.chevron.down", size: 14, weight: .semibold)
              .foregroundStyle(.ryco.iconSubtle)
          }
        }
      }
    case .chips(let control):
      // The choice shows once the core has taken it.
      RycoChipBar(
        control.choices.map { RycoChoice($0.label, value: $0.id) },
        selection: Binding {
          control.choices.first(where: \.isSelected)?.id ?? ""
        } set: {
          change(.choose(.init(choice: $0)))
        }
      )
      .padding(.vertical, .ryco.x3)
      .opacity(row.isEnabled ? 1 : 0.4)
      // Else every chip would be called what the row is.
      .accessibilityElement(children: .contain)
      .accessibilityLabel(row.label)
    case .text(let control):
      TextRow(row: row, control: control) { change(.text(.init(text: $0))) }
    case .prompt(let control):
      button {
        prompt(control)
      } accessory: {
        if row.isEnabled, row.symbol == nil { RycoRowChevron() }
      }
    case .copy(let control):
      button {
        copyText(control.text)
      } accessory: {
        RycoSymbol("doc.on.doc", size: 16).foregroundStyle(.ryco.iconSubtle)
      }
    case .appIcons(let control): AppIconPicker(control: control)
    }
  }

  private func label(@ViewBuilder accessory: () -> some View) -> some View {
    RycoListRow(
      row.label, detail: row.detail, value: row.value, symbol: row.symbol,
      isDestructive: row.isDestructive, accessory: accessory)
  }

  private func button(
    action: @escaping () -> Void, @ViewBuilder accessory: () -> some View
  ) -> some View {
    let label = label(accessory: accessory)
    return Button(action: action) { label }
      .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
  }
}

private struct NoteRow: View {
  let text: String
  let note: SettingsControlNote

  var body: some View {
    HStack(spacing: .ryco.x2) {
      if note.isBusy { ProgressView().controlSize(.small).tint(.ryco.spinner) }
      Text(text)
        .rycoFont(size: 14, lineHeight: 19)
        .foregroundStyle(color)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .accessibilityElement(children: .combine)
  }

  private var color: Color {
    switch note.tone {
    case .muted: .ryco.foregroundMuted
    case .plain: .ryco.foreground
    case .danger: .ryco.dangerForeground
    }
  }
}

private struct SwitchRow: View {
  let row: SettingsRow
  let isOn: Bool
  let set: (Bool) -> Void

  /// What was tapped, until the core has said what holds.
  @State private var chosen: Bool?

  var body: some View {
    RycoListRow(row.label, detail: row.detail, symbol: row.symbol, stacksAccessory: true) {
      Toggle(
        row.label,
        isOn: Binding {
          chosen ?? isOn
        } set: {
          // A question may come first: until it is answered the switch stays.
          if row.confirm == nil { chosen = $0 }
          set($0)
        }
      )
      .labelsHidden()
      .tint(.ryco.switchActive)
      .accessibilityHint(row.detail ?? "")
      .accessibilityIdentifier("settings.\(row.id)")
    }
    .onChange(of: isOn) { chosen = nil }
    .task(id: chosen) {
      // Refused, or it already was so: the core has nothing new to say.
      guard chosen != nil, (try? await Task.sleep(for: .seconds(2))) != nil else { return }
      chosen = nil
    }
  }
}

/// Sent when the person is done with it, or, as part of a form, at every letter.
private struct TextRow: View {
  let row: SettingsRow
  let control: SettingsControlText
  let submit: (String) -> Void

  @State private var text = ""
  @FocusState private var isFocused: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      Text(row.label).rycoFont(size: 17, lineHeight: 23).foregroundStyle(.ryco.foreground)
      RycoTextField(
        control.placeholder, text: typed, axis: control.isMultiline ? .vertical : .horizontal,
        isCode: control.isCode
      )
        .lineLimit(control.isMultiline ? 2...10 : 1...1)
        .keyboardType(keyboard)
        .focused($isFocused)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .submitLabel(.done)
        .accessibilityLabel(control.accessibilityLabel)
      if let detail = row.detail {
        Text(detail).rycoFont(size: 12, lineHeight: 16).foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3_5)
    .opacity(row.isEnabled ? 1 : 0.4)
    // Also while the field is open, unless it holds something new: else leaving it would put the
    // old value back.
    .onChange(of: control.text, initial: true) { old, new in
      if !isFocused || !control.isLive && text == old { text = new }
    }
    .onChange(of: isFocused) { if !isFocused { send() } }
    // The page may close while the keyboard is up.
    .onDisappear { if isFocused { send() } }
  }

  private var typed: Binding<String> {
    Binding {
      text
    } set: {
      guard $0 != text else { return }
      text = $0
      if control.isLive { submit($0) }
    }
  }

  private var keyboard: UIKeyboardType {
    switch control.keyboard {
    case .text: .default
    case .url: .URL
    case .decimal: .decimalPad
    }
  }

  private func send() {
    if !control.isLive, text != control.text { submit(text) }
  }
}
