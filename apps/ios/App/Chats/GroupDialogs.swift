import RycoDesign
import RycoRuntime
import SwiftUI

/// Asks for a group's name, which every device shows. What is typed stays until it is saved: a
/// list that changes behind the dialog does not touch it, and neither does a failure.
struct GroupNameForm: View {
  let rowId: String
  let form: ChatsGroupName
  let cancelLabel: String
  let actions: ChatActions
  let onClose: () -> Void

  @Environment(RycoCore.self) private var core
  @State private var name: String
  @State private var error: String?
  @State private var isSaving = false
  @FocusState private var isFocused: Bool

  init(
    rowId: String, form: ChatsGroupName, cancelLabel: String, actions: ChatActions,
    onClose: @escaping () -> Void
  ) {
    self.rowId = rowId
    self.form = form
    self.cancelLabel = cancelLabel
    self.actions = actions
    self.onClose = onClose
    _name = State(initialValue: form.name)
  }

  var body: some View {
    // Large text over a keyboard has little room.
    RycoFittingScrollView { content }
  }

  private var content: some View {
    VStack(alignment: .leading, spacing: 0) {
      DialogText(title: form.title, message: form.detail)
      field.padding(.top, .ryco.x3)
      if let error {
        Text(error)
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.dangerForeground)
          .padding(.top, .ryco.x2)
          .accessibilityIdentifier("chats.group-name.error")
      }
      if let label = form.defaultLabel {
        Button {
          save(nil)
        } label: {
          Text(label)
            .rycoFont(size: 14, lineHeight: 19, .medium)
            .foregroundStyle(.ryco.accentStrong)
            .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.rycoPress)
        .disabled(isSaving)
        .padding(.top, 6)
        .accessibilityIdentifier("chats.group-name.default")
      }
      DialogButtons(
        cancelLabel: cancelLabel, confirmLabel: form.saveLabel, isEnabled: canSave,
        identifier: "chats.group-name", onCancel: onClose
      ) { save(name) }
      .padding(.top, form.defaultLabel == nil ? 14 : 4)
    }
  }

  private var field: some View {
    TextField("", text: $name)
      .rycoFont(size: 16, lineHeight: 20)
      .foregroundStyle(.ryco.foreground)
      .tint(.ryco.accent)
      .focused($isFocused)
      .onAppear { isFocused = true }
      .submitLabel(.done)
      .onSubmit { if canSave { save(name) } }
      .onChange(of: name) { _, typed in
        error = nil
        // The core counts as JavaScript does.
        if typed.utf16.count > form.maxLength { name = typed.cut(toUTF16: form.maxLength) }
      }
      .padding(.horizontal, .ryco.x3)
      .frame(minHeight: .ryco.touchTarget)
      .background(.ryco.subtle, in: .rect(cornerRadius: 12))
      .accessibilityLabel(form.title)
      .accessibilityIdentifier("chats.group-name.field")
  }

  private var canSave: Bool {
    !isSaving && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  /// - Parameter name: nil for the group's default title.
  private func save(_ name: String?) {
    isSaving = true
    Task {
      defer { isSaving = false }
      do throws(CommandError<NoFailure>) {
        let answer = try await core.run(ChatsRenameGroupCommand(rowId: rowId, name: name))
        if let failure = answer.failure { say(failure) } else { onClose() }
      } catch {
        say(actions.failed(error))
      }
    }
  }

  /// Under the field, or in an alert when the dialog was closed meanwhile.
  private func say(_ failure: ChatsFailure) {
    guard actions.naming?.rowId == rowId else {
      actions.failure = failure
      return
    }
    error = failure.message
    AccessibilityNotification.Announcement(failure.message).post()
  }
}

/// Names what goes to the archive and what stays, before several chats go at once.
struct GroupArchiveQuestion: View {
  let question: ChatsGroupArchive
  let cancelLabel: String
  let onAnswer: (_ confirmed: Bool) -> Void

  var body: some View {
    RycoFittingScrollView {
      VStack(alignment: .leading, spacing: 14) {
        DialogText(title: question.title, message: question.message)
        DialogButtons(
          cancelLabel: cancelLabel, confirmLabel: question.confirmLabel, isEnabled: true,
          identifier: "chats.group-archive", onCancel: { onAnswer(false) }
        ) { onAnswer(true) }
      }
    }
  }
}

private struct DialogText: View {
  let title: String
  let message: String

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title)
        .rycoFont(size: 16, lineHeight: 23, .bold)
        .foregroundStyle(.ryco.foreground)
        .accessibilityAddTraits(.isHeader)
      Text(message)
        .rycoFont(size: 14, lineHeight: 20)
        .foregroundStyle(.ryco.foregroundSecondary)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}

/// Two buttons of one width, or one above the other where their words need the room.
private struct DialogButtons: View {
  let cancelLabel: String
  let confirmLabel: String
  let isEnabled: Bool
  let identifier: String
  let onCancel: () -> Void
  let onConfirm: () -> Void

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    let layout =
      dynamicTypeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(spacing: .ryco.x2)) : AnyLayout(HStackLayout(spacing: .ryco.x2))
    layout {
      button(cancelLabel, "cancel", text: .ryco.foreground, fill: .ryco.subtle, action: onCancel)
      button(
        confirmLabel, "confirm", text: .ryco.primaryForeground, fill: .ryco.primary,
        action: onConfirm
      )
      .disabled(!isEnabled)
      .opacity(isEnabled ? 1 : 0.4)
    }
    .buttonStyle(.rycoPress)
  }

  private func button(
    _ title: String, _ name: String, text: Color, fill: Color, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Text(title)
        .rycoFont(size: 16, lineHeight: 20, .medium)
        .foregroundStyle(text)
        .multilineTextAlignment(.center)
        .padding(.horizontal, .ryco.x3)
        .frame(maxWidth: .infinity, minHeight: 48)
        .background(fill, in: .rect(cornerRadius: 24))
        .contentShape(.rect(cornerRadius: 24))
    }
    .accessibilityIdentifier("\(identifier).\(name)")
  }
}

extension String {
  /// Its start, without half a character at the end.
  fileprivate func cut(toUTF16 length: Int) -> String {
    var end = startIndex
    while end < endIndex {
      let next = index(after: end)
      if self[..<next].utf16.count > length { break }
      end = next
    }
    return String(self[..<end])
  }
}
