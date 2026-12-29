import RycoDesign
import RycoRuntime
import SwiftUI

/// The agents that work for a chat: its own subagents, and the chats it handed work to.
struct ThreadAgentsSheet: View {
  @Environment(ThreadActions.self) private var actions
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      TopicReader(
        ThreadAgentsTopic(environmentId: actions.environmentId, threadId: actions.threadId)
      ) { store, state in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: .ryco.x5) {
            Text(state.summary).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
              .padding(.horizontal, .ryco.x2)
              .accessibilityIdentifier("thread.agents.summary")
            ForEach(state.sections, id: \.id) { section in
              RycoListSection(section.title, footer: section.status) {
                ForEach(store.lists.agents.rows.filter { $0.value.sectionId == section.id }) {
                  AgentRow(agent: $0.value, open: open)
                }
              }
            }
          }
          .padding(.ryco.x4)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.ryco.screen)
      .navigationTitle(actions.words.agents)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.close) { dismiss() } }
    }
    .presentationDetents([.medium, .large])
  }

  private func open(_ threadId: String) {
    dismiss()
    router.open(ThreadRoute(environmentId: actions.environmentId, threadId: threadId))
  }
}

private struct AgentRow: View {
  let agent: ThreadAgent
  let open: (String) -> Void
  @Environment(ThreadActions.self) private var actions
  @State private var isOpen = false

  var body: some View {
    let canPress = agent.threadId != nil || agent.details != nil
    VStack(alignment: .leading, spacing: 0) {
      Button {
        if let threadId = agent.threadId { open(threadId) } else { isOpen.toggle() }
      } label: {
        line
      }
      .buttonStyle(.rycoPress)
      // Not `.disabled`, which would dim an agent that has nothing more to show.
      .allowsHitTesting(canPress)
      .accessibilityElement(children: .combine)
      .accessibilityRemoveTraits(canPress ? [] : .isButton)
      .accessibilityValue(
        agent.threadId == nil && canPress
          ? (isOpen ? actions.words.expanded : actions.words.collapsed) : ""
      )
      .accessibilityHint(agent.threadId == nil ? "" : actions.words.opensChat)
      .accessibilityIdentifier("thread.agent")
      if isOpen, let details = agent.details { AgentDetails(details: details) }
    }
  }

  /// One text, so that it wraps as one at large sizes.
  private var status: Text {
    let state = [agent.statusLabel, agent.role].compactMap(\.self).joined(separator: " · ")
    if let since = agent.runningSince.flatMap(ThreadDate.parse) {
      return Text(
        "\(state) · \(Text(timerInterval: since...Date.distantFuture, countsDown: false).monospacedDigit())"
      )
    }
    return Text([state, agent.elapsedLabel].compactMap(\.self).joined(separator: " · "))
  }

  private var line: some View {
    HStack(alignment: .top, spacing: .ryco.x3) {
      Circle().fill(color).frame(width: 8, height: 8).padding(.top, 7)
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(agent.label).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground).lineLimit(2)
        status
          .rycoFont(.label)
          .foregroundStyle(.ryco.foregroundMuted)
        if let activity = agent.activity {
          Text(activity).rycoFont(.label).lineLimit(2)
            .foregroundStyle(
              agent.activityFailed ? .ryco.dangerForeground : .ryco.foregroundTertiary)
        }
      }
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      if agent.threadId != nil {
        RycoRowChevron()
      } else if agent.details != nil {
        RycoSymbol(isOpen ? "chevron.up" : "chevron.down", size: 12)
          .foregroundStyle(.ryco.iconSubtle)
          .padding(.top, 5)
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .frame(minHeight: 44)
    .contentShape(.rect)
  }

  private var color: Color {
    switch agent.tone {
    case .working: .ryco.accentStrong
    case .attention: .ryco.warning
    case .done: .ryco.success
    case .failed: .ryco.dangerForeground
    case .muted: .ryco.iconSubtle
    }
  }
}

private struct AgentDetails: View {
  let details: ThreadAgentDetails

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if let title = details.title { Text(title).rycoFont(.label, .medium) }
      if !details.facts.isEmpty {
        Text(details.facts.joined(separator: " · ")).rycoFont(.caption)
          .foregroundStyle(.ryco.foregroundMuted)
      }
      ForEach(Array(details.recent.enumerated()), id: \.offset) { _, line in
        Text(line).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
      }
      if let outcome = details.outcome {
        Text(outcome).rycoFont(.label).textSelection(.enabled)
          .foregroundStyle(
            details.outcomeFailed ? .ryco.dangerForeground : .ryco.foregroundSecondary)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.leading, 36)
    .padding(.trailing, .ryco.x4)
    .padding(.bottom, .ryco.x3)
    .accessibilityIdentifier("thread.agent.details")
  }
}
