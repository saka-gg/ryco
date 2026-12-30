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
                  AgentRow(agent: $0.value, texts: state, open: open)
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
  let texts: ThreadAgentsTopic.State
  let open: (String) -> Void
  @Environment(ThreadActions.self) private var actions
  @State private var isOpen = false

  var body: some View {
    let canPress = agent.threadId != nil || agent.details != nil
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 0) {
        opener(canPress: canPress)
        if let label = agent.stopLabel { StopAgent(agent: agent, label: label) }
      }
      if let note = agent.note {
        Text(note).rycoFont(.label).foregroundStyle(.ryco.dangerForeground)
          .padding(.leading, 36)
          .padding(.trailing, .ryco.x4)
          .padding(.bottom, .ryco.x3)
          .accessibilityIdentifier("thread.agent.note")
      }
      if isOpen, let details = agent.details { AgentDetails(details: details) }
      if isOpen, agent.takesMessages {
        AgentMessage(agent: agent, hint: texts.messageHint)
      }
    }
  }

  private func opener(canPress: Bool) -> some View {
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
  }

  /// One text, so that it wraps as one at large sizes.
  private var status: Text {
    let state = [agent.stopping ? texts.stoppingLabel : agent.statusLabel, agent.role].compactMap(
      \.self
    ).joined(separator: " · ")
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
        // Open, its result says the same below, whole.
        if let activity = agent.activity, !isOpen || activity != agent.details?.outcome {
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

/// Stops this agent alone: its chat goes on.
private struct StopAgent: View {
  let agent: ThreadAgent
  let label: String
  @Environment(ThreadActions.self) private var actions

  var body: some View {
    Button {
      actions.stopAgent(agent.id)
    } label: {
      ZStack {
        if agent.stopping {
          ProgressView().controlSize(.small)
        } else {
          RoundedRectangle(cornerRadius: 2).fill(.ryco.foregroundSecondary)
            .frame(width: 10, height: 10)
            .frame(width: 30, height: 30)
            .background(.ryco.subtle, in: .circle)
        }
      }
      .frame(width: 44, height: 44)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .disabled(agent.stopping)
    .padding(.top, .ryco.x1)
    .padding(.trailing, .ryco.x2)
    .accessibilityLabel(label)
    .accessibilityIdentifier("thread.agent.stop")
  }
}

/// A message the agent reads at its next step.
private struct AgentMessage: View {
  let agent: ThreadAgent
  let hint: String
  @Environment(ThreadActions.self) private var actions
  @State private var sent: String?
  @FocusState private var isFocused: Bool

  private var text: String { actions.agentMessages[agent.id] ?? "" }
  private var isSending: Bool { actions.messagedAgents.contains(agent.id) }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x1_5) {
      HStack(alignment: .bottom, spacing: .ryco.x2) {
        TextField(
          actions.words.agentMessage,
          text: Binding {
            text
          } set: {
            actions.agentMessages[agent.id] = $0
          }, axis: .vertical
        )
        .lineLimit(1...5)
        .rycoFont(.body)
        .focused($isFocused)
        .disabled(isSending)
        .padding(.vertical, .ryco.x1_5)
        .accessibilityIdentifier("thread.agent.message")
        ComposerRoundButton(isStop: false, label: actions.words.agentSend, action: send)
          .disabled(
            isSending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          )
          .accessibilityIdentifier("thread.agent.send")
      }
      .padding(.leading, .ryco.x3)
      .padding(.trailing, 6)
      .padding(.vertical, 6)
      .background(.ryco.subtle, in: .rect(cornerRadius: 22))
      Text(sent ?? hint).rycoFont(.caption)
        .foregroundStyle(sent == nil ? .ryco.foregroundTertiary : .ryco.foregroundSecondary)
        .accessibilityIdentifier("thread.agent.messageNote")
    }
    .padding(.leading, 36)
    .padding(.trailing, .ryco.x4)
    .padding(.bottom, .ryco.x3)
    .task(id: sent) {
      guard sent != nil, (try? await Task.sleep(for: .seconds(6))) != nil else { return }
      sent = nil
    }
  }

  private func send() {
    Task {
      if let note = await actions.messageAgent(agent.id) {
        sent = note
        isFocused = false
        AccessibilityNotification.Announcement(note).post()
      }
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
