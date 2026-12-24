import RycoDesign
import RycoRuntime
import SwiftUI

/// Asks when a snoozed chat comes back: a day and a time, or a duration. The core moves the
/// draft and reads it.
struct CustomSnoozeForm: View {
  let onCancel: () -> Void
  let onSnooze: (_ until: String) -> Void

  @Environment(RycoCore.self) private var core
  @State private var form: ChatsEditSnoozeCommand.Result?
  @State private var error: String?
  @State private var stepping: Task<Void, Never>?
  @State private var submitting: Task<Void, Never>?

  var body: some View {
    Group {
      Text("Custom snooze")
        .rycoFont(.headline, .medium)
        .foregroundStyle(.ryco.foreground)
        .accessibilityAddTraits(.isHeader)
        // On one view: the group would hand it to each of its children.
        .task { if form == nil { await edit(nil, nil) } }
        .onDisappear { submitting?.cancel() }
      Text("Choose when snoozed threads return to your inbox.")
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.foregroundSecondary)
      if let form { fields(form) }
      if let error {
        Text(error)
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.dangerForeground)
          .accessibilityIdentifier("chats.snooze.error")
      }
      buttons
    }
  }

  @ViewBuilder private func fields(_ form: ChatsEditSnoozeCommand.Result) -> some View {
    RycoChoiceRow(
      [
        RycoChoice("Date and time", value: ChatsSnoozeMode.date),
        RycoChoice("Duration", value: .duration),
      ], selection: draft(form, \.mode))
    switch form.draft.mode {
    case .date:
      VStack(spacing: .ryco.x2) {
        RycoStepperRow("Day", value: form.dayLabel, canStepBack: form.canStepDayBack) {
          step($0 ? .laterDay : .earlierDay)
        }
        RycoStepperRow("Time", value: form.draft.time) { step($0 ? .laterTime : .earlierTime) }
      }
    case .duration:
      VStack(spacing: .ryco.x2) {
        TextField("", text: draft(form, \.amount))
          .rycoFont(.body)
          .foregroundStyle(.ryco.foreground)
          .keyboardType(.decimalPad)
          .padding(.horizontal, .ryco.x3)
          .frame(minHeight: 48)
          .background(.ryco.subtle, in: .ryco(.control))
          .accessibilityLabel("Snooze for")
          .accessibilityIdentifier("chats.snooze.amount")
        RycoChoiceRow(
          [
            RycoChoice("Minutes", value: ChatsSnoozeUnit.minutes),
            RycoChoice("Hours", value: .hours), RycoChoice("Days", value: .days),
          ], selection: draft(form, \.unit))
      }
    }
  }

  private var buttons: some View {
    HStack(spacing: .ryco.x1) {
      Spacer(minLength: 0)
      Button(action: onCancel) {
        Text("Cancel")
          .rycoFont(.body, .medium)
          .foregroundStyle(.ryco.foreground)
          .padding(.horizontal, .ryco.x4)
          .frame(minHeight: 40)
          .contentShape(.rect)
      }
      Button(action: submit) {
        Text("Snooze")
          .rycoFont(.body, .medium)
          .foregroundStyle(.ryco.primaryForeground)
          .padding(.horizontal, .ryco.x5)
          .frame(minHeight: 40)
          .background(.ryco.primary, in: .capsule)
          .contentShape(.capsule)
      }
      .accessibilityIdentifier("chats.snooze.submit")
    }
    .buttonStyle(.rycoPress)
  }

  /// A field of the draft. Fixing it clears what was wrong.
  private func draft<Value>(
    _ form: ChatsEditSnoozeCommand.Result, _ field: WritableKeyPath<ChatsSnoozeDraft, Value>
  ) -> Binding<Value> {
    Binding {
      form.draft[keyPath: field]
    } set: { value in
      self.form?.draft[keyPath: field] = value
      error = nil
    }
  }

  private func step(_ edit: ChatsSnoozeEdit) {
    // One after the other, so that quick taps all count.
    stepping = Task { [stepping] in
      await stepping?.value
      await self.edit(form?.draft, edit)
    }
  }

  private func edit(_ draft: ChatsSnoozeDraft?, _ edit: ChatsSnoozeEdit?) async {
    error = nil
    do {
      form = try await core.run(ChatsEditSnoozeCommand(draft: draft, edit: edit))
    } catch {
      self.error = error.message
    }
  }

  private func submit() {
    guard submitting == nil else { return }
    submitting = Task { [stepping] in
      defer { submitting = nil }
      await stepping?.value
      guard let draft = form?.draft else { return }
      do throws(CommandError<NoFailure>) {
        let answer = try await core.run(ChatsResolveSnoozeCommand(draft: draft))
        // Cancelled in the meantime.
        if Task.isCancelled { return }
        if let until = answer.until { onSnooze(until) } else { error = answer.error }
      } catch {
        self.error = error.message
      }
    }
  }
}
