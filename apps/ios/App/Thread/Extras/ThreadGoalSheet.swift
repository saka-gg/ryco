import RycoDesign
import RycoRuntime
import SwiftUI

/// What the agent of a chat keeps working towards: where that stands, and what can be done with it.
struct ThreadGoalSheet: View {
  @Environment(ThreadActions.self) private var actions
  @Environment(\.dismiss) private var dismiss
  @State private var asksToClear = false

  var body: some View {
    NavigationStack {
      TopicReader(
        ThreadGoalTopic(environmentId: actions.environmentId, threadId: actions.threadId)
      ) { _, state in
        ScrollView {
          VStack(alignment: .leading, spacing: .ryco.x4) {
            if let goal = state.goal {
              GoalCard(goal: goal, canEdit: state.canSet) { asksToClear = true }
            } else {
              empty
            }
            if state.goal == nil || actions.goalDraft != nil {
              GoalField(canSet: state.canSet, isNew: state.goal == nil)
            }
            if let problem = state.problem {
              Text(problem).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
                .padding(.horizontal, .ryco.x2)
                .accessibilityIdentifier("goal.problem")
            }
          }
          .padding(.ryco.x4)
        }
        .scrollDismissesKeyboard(.interactively)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.ryco.screen)
      .navigationTitle(actions.words.goal)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.close) { dismiss() } }
      .rycoAlert(actions.words.goalClearTitle, isPresented: $asksToClear) {
        Button(actions.words.goalClear, role: .destructive) { actions.changeGoal(.clear) }
        Button(actions.words.goalCancel, role: .cancel) {}
      } message: {
        Text(actions.words.goalClearDetail)
      }
    }
    .presentationDetents([.medium, .large])
  }

  private var empty: some View {
    VStack(spacing: .ryco.x2) {
      RycoSymbol("scope", size: 26).foregroundStyle(.ryco.iconMuted)
      Text(actions.words.goalEmpty).rycoFont(.body, .bold)
      Text(actions.words.goalEmptyDetail).rycoFont(.footnote)
        .foregroundStyle(.ryco.foregroundMuted)
        .multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, .ryco.x2)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("goal.empty")
  }
}

private struct GoalCard: View {
  let goal: ThreadGoal
  let canEdit: Bool
  let clear: () -> Void
  @Environment(ThreadActions.self) private var actions

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        HStack(alignment: .firstTextBaseline, spacing: .ryco.x2) {
          Circle().fill(color).frame(width: 8, height: 8)
          heading.rycoFont(.footnote, .medium).foregroundStyle(.ryco.foregroundSecondary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("goal.heading")
        if !goal.facts.isEmpty {
          Text(goal.facts.joined(separator: " · ")).rycoFont(.label)
            .foregroundStyle(.ryco.foregroundMuted)
            .padding(.leading, .ryco.x4)
            .accessibilityIdentifier("goal.facts")
        }
      }
      if actions.goalDraft == nil {
        Text(goal.objective).rycoFont(.body).foregroundStyle(.ryco.foreground)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("goal.objective")
      }
      if let note = goal.note {
        Text(note).rycoFont(.label)
          .foregroundStyle(goal.failed ? .ryco.dangerForeground : .ryco.foregroundMuted)
          .accessibilityIdentifier("goal.note")
      }
      if let check = goal.lastCheck {
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(actions.words.goalLastCheck).rycoFont(.caption, .medium)
            .foregroundStyle(.ryco.foregroundMuted)
          Text(check).rycoFont(.label).foregroundStyle(.ryco.foregroundSecondary)
            .textSelection(.enabled)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("goal.check")
      }
      RycoFlow(spacing: .ryco.x2) {
        ForEach(goal.actions, id: \.id) { action in
          Button(action.label, role: action.id == .clear ? .destructive : nil) {
            if action.id == .clear { clear() } else { actions.changeGoal(action.id) }
          }
          .disabled(!action.enabled || actions.isChangingGoal)
          .accessibilityIdentifier("goal.\(action.id.rawValue)")
        }
        if actions.goalDraft == nil {
          Button(actions.words.goalEdit) { actions.goalDraft = goal.objective }
            .disabled(!canEdit || actions.isChangingGoal)
            .accessibilityIdentifier("goal.edit")
        }
      }
      .buttonStyle(.rycoRowAction)
    }
    .padding(.ryco.x4)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(.ryco.card, in: .ryco(.panel))
  }

  /// One text, so that it wraps as one at large sizes.
  private var heading: Text {
    if let since = goal.runningSince.flatMap(ThreadDate.parse) {
      return Text(
        "\(goal.heading) · \(Text(timerInterval: since...Date.distantFuture, countsDown: false).monospacedDigit())"
      )
    }
    return Text([goal.heading, goal.elapsedLabel].compactMap(\.self).joined(separator: " · "))
  }

  private var color: Color {
    switch goal.tone {
    case .working: .ryco.accentStrong
    case .attention: .ryco.warning
    case .ready: .ryco.success
    case .muted: .ryco.iconSubtle
    }
  }
}

/// Where a goal is written, new or anew.
private struct GoalField: View {
  let canSet: Bool
  let isNew: Bool
  @Environment(ThreadActions.self) private var actions
  @FocusState private var isFocused: Bool

  private var text: String { actions.goalDraft ?? "" }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      TextField(
        actions.words.goalObjective,
        text: Binding {
          text
        } set: {
          actions.goalDraft = $0
        },
        prompt: Text(actions.words.goalObjective).foregroundStyle(.ryco.foregroundMuted),
        axis: .vertical
      )
      .textFieldStyle(.plain)
      .rycoFont(.body)
      .lineLimit(3...10)
      .focused($isFocused)
      .disabled(actions.isChangingGoal)
      .padding(.ryco.x4)
      .background(.ryco.card, in: .ryco(.panel))
      .contentShape(.ryco(.panel))
      .onTapGesture { isFocused = true }
      .accessibilityIdentifier("goal.field")
      RycoFlow(spacing: .ryco.x2) {
        Button(isNew ? actions.words.goalSet : actions.words.goalSave) {
          isFocused = false
          actions.saveGoal()
        }
        .buttonStyle(.rycoPrimary)
        .disabled(
          !canSet || actions.isChangingGoal
            || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        )
        .accessibilityIdentifier("goal.save")
        if !isNew {
          Button(actions.words.goalCancel) { actions.goalDraft = nil }
            .buttonStyle(.rycoRowAction)
            .accessibilityIdentifier("goal.cancel")
        }
      }
    }
    .onAppear { if !isNew { isFocused = true } }
  }
}
