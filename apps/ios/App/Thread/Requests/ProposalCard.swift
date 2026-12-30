import RycoDesign
import RycoRuntime
import SwiftUI

/// A change to Ryco itself that an agent asks for.
struct ProposalCard: View {
  let proposal: ThreadProposal

  @Environment(ThreadActions.self) private var actions

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      CardTitle(proposal.title, color: .ryco.foregroundMuted)
      Text(proposal.heading).rycoFont(.body).padding(.top, .ryco.x1)
      if let warning = proposal.warning {
        Text(warning).rycoFont(.footnote, .bold).foregroundStyle(.ryco.dangerForeground)
          .padding(.top, .ryco.x1)
      }
      Text(proposal.origin).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        .padding(.top, .ryco.x0_5)
      if let summary = proposal.summary {
        CardFullText(text: summary) { $0.rycoFont(.footnote) }
          .padding(.top, .ryco.x1)
          .accessibilityIdentifier("thread.proposal.summary")
      }
      if !proposal.facts.isEmpty { facts.padding(.top, .ryco.x2) }
      ForEach(Array(proposal.details.enumerated()), id: \.offset) { _, section in
        details(section).padding(.top, .ryco.x2)
      }
      if let preview = proposal.copyPreview {
        CopyPreviewCard(preview: preview).padding(.top, .ryco.x2)
      }
      CardError(text: proposal.error)
      if let label = proposal.approveUnavailableLabel {
        Text(label).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x3)
      }
      HStack(spacing: .ryco.x2) {
        if proposal.approveUnavailableLabel == nil {
          Button("Approve") { actions.decide(proposal.id, approve: true) }
            .buttonStyle(.rycoDecision(isPrimary: true))
            .disabled(!proposal.canApprove)
            .accessibilityIdentifier("thread.proposal.approve")
        }
        Button("Reject") { actions.decide(proposal.id, approve: false) }
          .buttonStyle(.rycoDecision())
          .disabled(!proposal.canReject)
          .accessibilityIdentifier("thread.proposal.reject")
      }
      .disabled(proposal.sending)
      .padding(.top, .ryco.x3)
    }
    .rycoPromptCard(proposal.destructive ? .danger : .neutral)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x2)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("thread.proposal")
  }

  private var facts: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      ForEach(Array(proposal.facts.enumerated()), id: \.offset) { _, fact in
        HStack(alignment: .firstTextBaseline, spacing: .ryco.x2) {
          Text(fact.label).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          Group {
            switch fact.format {
            case .text: Text(fact.value).rycoFont(.label)
            case .code, .path: Text(fact.value).rycoMono(.label)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
      }
    }
    .textSelection(.enabled)
  }

  private func details(_ section: ThreadDetailSection) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x0_5) {
      Text(section.heading).rycoFont(.footnote, .bold)
      ForEach(Array(section.lines.enumerated()), id: \.offset) { _, line in
        Text(line).rycoMono(.label).foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .textSelection(.enabled)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.ryco.x3)
    .rycoSurface(.clear, border: .ryco.border, radius: .control)
  }
}

/// Where approving puts the project, as its machine answers before Approve.
private struct CopyPreviewCard: View {
  let preview: ThreadCopyPreview

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      Text(preview.title).rycoFont(.label, .medium).foregroundStyle(.ryco.foregroundMuted)
      if let path = preview.path { Text(path).rycoMono(.label) }
      if let tag = preview.tag { Text(tag).rycoFont(.label, .medium) }
      ForEach(preview.lines, id: \.self) { line in
        Text(line).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
      }
      if let problem = preview.problem {
        Text(problem).rycoFont(.label).foregroundStyle(.ryco.dangerForeground)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.ryco.x3)
    .rycoSurface(.clear, border: .ryco.border)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("thread.proposal.copy")
  }
}
