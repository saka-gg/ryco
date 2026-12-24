import RycoDesign
import RycoRuntime
import SwiftUI

/// Something the agent may only do with the reader's permission.
struct ApprovalCard: View {
  let approval: ThreadApproval

  @Environment(ThreadActions.self) private var actions
  @State private var showsReason = false

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      CardTitle(approval.title, color: .ryco.warning)
      Text(approval.kindLabel).rycoFont(.body).padding(.top, .ryco.x1)
      if let origin = approval.originLabel {
        Text(origin).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x1)
      }
      if let detail = approval.detail {
        Text(detail).rycoMono(.footnote).foregroundStyle(.ryco.foregroundMuted)
          .lineLimit(4)
          .padding(.top, .ryco.x1)
          .accessibilityIdentifier("thread.approval.detail")
      }
      if let reason = approval.reason {
        Button { showsReason.toggle() } label: {
          Text(approval.reasonLabel).underline().rycoFont(.label, .medium)
            .foregroundStyle(.ryco.foregroundMuted)
            .contentShape(Rectangle().inset(by: -10))
        }
        .buttonStyle(.rycoPress)
        .padding(.top, .ryco.x2)
        .accessibilityValue(showsReason ? "Expanded" : "Collapsed")
        if showsReason {
          Text(reason).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
            .padding(.top, .ryco.x1)
        }
      }
      if let note = approval.note {
        Text(note).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x2)
      }
      CardError(text: approval.error)
      answers.padding(.top, .ryco.x3)
    }
    .rycoPromptCard(.warning)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x1_5)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("thread.approval")
  }

  @ViewBuilder private var answers: some View {
    if let chosen = approval.chosenLabel {
      Text(chosen).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, minHeight: 42)
        .rycoSurface(.clear, border: .ryco.border, in: .capsule)
        .accessibilityIdentifier("thread.approval.chosen")
    } else {
      HStack(spacing: .ryco.x2) {
        Button(approval.allowLabel) { actions.answerApproval(approval.id, allow: true) }
          .buttonStyle(.rycoDecision(isPrimary: true))
          .accessibilityIdentifier("thread.approval.allow")
        Button(approval.denyLabel) { actions.answerApproval(approval.id, allow: false) }
          .buttonStyle(.rycoDecision())
          .accessibilityIdentifier("thread.approval.deny")
      }
      .disabled(!approval.canAnswer)
    }
  }
}
