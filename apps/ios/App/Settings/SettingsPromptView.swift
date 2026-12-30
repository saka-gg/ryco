import RycoDesign
import RycoRuntime
import SwiftUI

/// What a row asks for, as it stood when the row was tapped.
struct SettingsPrompt {
  let row: SettingsRow
  let control: SettingsControlPrompt
  let cancelLabel: String
}

/// Asks for the texts a row needs. It stays open until the core took them, and says why if not,
/// so nothing typed is lost to a mistake or a dropped connection.
struct SettingsPromptView: View {
  let page: SettingsPageTopic
  let prompt: SettingsPrompt
  let onDone: () -> Void

  @Environment(RycoCore.self) private var core
  @Environment(\.dismiss) private var dismiss
  @State private var texts: [String]
  @State private var isOn: Bool
  @State private var isBusy = false
  @State private var error: String?
  @State private var asking: SettingsChange?
  @FocusState private var focused: Int?

  private var control: SettingsControlPrompt { prompt.control }

  init(page: SettingsPageTopic, prompt: SettingsPrompt, onDone: @escaping () -> Void) {
    self.page = page
    self.prompt = prompt
    self.onDone = onDone
    _texts = State(initialValue: prompt.control.fields.map(\.text))
    _isOn = State(initialValue: prompt.control.toggle?.isOn ?? false)
  }

  /// Only removing is offered: there is nothing to enter or switch.
  private var onlyRemoves: Bool { control.fields.isEmpty && control.toggle == nil }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x5) {
        if let message = control.message {
          Text(message)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .fixedSize(horizontal: false, vertical: true)
        }
        ForEach(Array(control.fields.enumerated()), id: \.element.id) { index, field in
          self.field(field, at: index)
        }
        if let toggle = control.toggle {
          Toggle(toggle.label, isOn: $isOn)
            .rycoFont(.body)
            .foregroundStyle(.ryco.foreground)
            .tint(.ryco.switchActive)
            .frame(minHeight: 44)
            .accessibilityIdentifier("settings.prompt.toggle")
        }
        if let error {
          RycoErrorBanner(error).accessibilityIdentifier("settings.prompt.error")
        }
        if !onlyRemoves {
          Button(control.confirmLabel) { submit() }
            .buttonStyle(.rycoPrimary(.large))
            .accessibilityIdentifier("settings.prompt.confirm")
        }
        if let label = control.removeLabel {
          Button(role: control.removeIsDestructive ? .destructive : nil) {
            ask(before: .tap(.init()))
          } label: {
            Text(label)
              .rycoFont(.body, .medium)
              .foregroundStyle(
                control.removeIsDestructive ? .ryco.dangerForeground : .ryco.foreground
              )
              .frame(maxWidth: .infinity, minHeight: 48)
              .contentShape(.rect)
          }
          .buttonStyle(.rycoPress)
          .accessibilityIdentifier("settings.prompt.remove")
        }
      }
      .padding(.ryco.pageInset)
      .disabled(isBusy)
    }
    .scrollDismissesKeyboard(.interactively)
    .navigationTitle(control.title)
    // What was started goes on: leaving now would look like it did not.
    .toolbar { RycoDismissButton(.cancel, isEnabled: !isBusy) { dismiss() } }
    // One height while there is something to type: a medium sheet moves with the keyboard, and its
    // button moves away from under a tap.
    .presentationDetents(control.fields.isEmpty ? [.medium, .large] : [.large])
    .interactiveDismissDisabled(isBusy)
    .onAppear { focused = control.fields.isEmpty ? nil : 0 }
    .rycoAlert(
      prompt.row.confirm?.title ?? "",
      isPresented: Binding {
        asking != nil
      } set: {
        if !$0 { asking = nil }
      },
      presenting: prompt.row.confirm
    ) { words in
      Button(words.confirmLabel, role: .destructive) { [asking] in
        if let asking { send(asking) }
      }
      Button(prompt.cancelLabel, role: .cancel) {}
    } message: { words in
      Text(words.message)
    }
  }

  private func field(_ field: SettingsPromptField, at index: Int) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x1_5) {
      if field.label != control.title {
        Text(field.label)
          .rycoFont(.caption)
          .foregroundStyle(.ryco.foregroundMuted)
          .accessibilityHidden(true)
      }
      Group {
        if field.isSecret {
          SecureField(
            field.placeholder, text: $texts[index],
            prompt: Text(field.placeholder).foregroundStyle(.ryco.placeholder)
          )
          .textFieldStyle(.plain)
          // A machine's secret is not this person's password: iOS offers to save any other secure
          // field to their passwords.
          .textContentType(.oneTimeCode)
          .rycoInputSurface()
        } else if field.isMultiline {
          RycoTextField(field.placeholder, text: $texts[index], axis: .vertical)
            .lineLimit(5...14)
        } else {
          RycoTextField(field.placeholder, text: $texts[index])
            .keyboardType(field.isNumeric ? .numberPad : .default)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
        }
      }
      .focused($focused, equals: index)
      .submitLabel(index == control.fields.count - 1 ? .done : .next)
      .onSubmit {
        if index == control.fields.count - 1 { submit() } else { focused = index + 1 }
      }
      .accessibilityLabel(field.label)
      .accessibilityIdentifier("settings.prompt.\(field.id)")
    }
  }

  private func submit() {
    let change = SettingsChange.prompt(.init(texts: texts, isOn: isOn))
    if control.asksFirst, texts != control.fields.map(\.text) {
      ask(before: change)
    } else {
      send(change)
    }
  }

  private func ask(before change: SettingsChange) {
    if prompt.row.confirm == nil { send(change) } else { asking = change }
  }

  private func send(_ change: SettingsChange) {
    guard !isBusy else { return }
    isBusy = true
    error = nil
    Task {
      do throws(CommandError<SettingsChangeCommand.Failure>) {
        let result = try await core.run(
          SettingsChangeCommand(
            page: page.page, environmentId: page.environmentId, projectId: page.projectId,
            instanceId: page.instanceId, itemId: page.itemId, row: prompt.row.id, change: change))
        dismiss()
        if result.isDone { onDone() }
      } catch {
        self.error = error.message
      }
      isBusy = false
    }
  }
}
