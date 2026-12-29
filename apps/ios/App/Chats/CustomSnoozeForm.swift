import RycoDesign
import RycoRuntime
import SwiftUI

/// Asks when a snoozed chat comes back: a day and a time, or a duration. The core moves the
/// draft and reads it.
struct CustomSnoozeForm: View {
  let words: ChatsActionWords
  let onCancel: () -> Void
  let onSnooze: (_ until: String) -> Void

  @Environment(RycoCore.self) private var core
  @State private var form: ChatsEditSnoozeCommand.Result?
  @State private var error: String?
  @State private var stepping: Task<Void, Never>?
  @State private var submitting: Task<Void, Never>?

  var body: some View {
    Group {
      Text(words.snoozeTitle)
        .rycoFont(.headline, .medium)
        .foregroundStyle(.ryco.foreground)
        .accessibilityAddTraits(.isHeader)
        // On one view: the group would hand it to each of its children.
        .task { if form == nil { await edit(nil, nil) } }
        .onDisappear { submitting?.cancel() }
      Text(words.snoozeDetail)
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
        RycoChoice(words.date, value: ChatsSnoozeMode.date),
        RycoChoice(words.duration, value: .duration),
      ], selection: draft(form, \.mode))
    switch form.draft.mode {
    case .date:
      VStack(spacing: .ryco.x2) {
        RycoStepperRow(words.day, value: form.dayLabel, canStepBack: form.canStepDayBack) {
          step($0 ? .laterDay : .earlierDay)
        }
        RycoStepperRow(words.time, value: form.draft.time) { step($0 ? .laterTime : .earlierTime) }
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
          .accessibilityLabel(words.snoozeFor)
          .accessibilityIdentifier("chats.snooze.amount")
        RycoChoiceRow(
          [
            RycoChoice(words.minutes, value: ChatsSnoozeUnit.minutes),
            RycoChoice(words.hours, value: .hours), RycoChoice(words.days, value: .days),
          ], selection: draft(form, \.unit))
      }
    }
  }

  private var buttons: some View {
    HStack(spacing: .ryco.x1) {
      Spacer(minLength: 0)
      Button(action: onCancel) {
        Text(words.cancel)
          .rycoFont(.body, .medium)
          .foregroundStyle(.ryco.foreground)
          .padding(.horizontal, .ryco.x4)
          .frame(minHeight: 40)
          .contentShape(.rect)
      }
      Button(action: submit) {
        Text(words.snooze)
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
