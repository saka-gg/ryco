import RycoDesign
import RycoRuntime
import SwiftUI

/// What lies under the header: the search, where the chat came from, its goal, the agents that
/// work for it, a pull request being fixed, and the notices about it.
struct ThreadTopBar: View {
  let header: TopicStore<ThreadHeaderTopic>

  @Environment(ThreadActions.self) private var actions
  @Environment(Router.self) private var router

  var body: some View {
    VStack(spacing: .ryco.x1) {
      if actions.isFinding { ThreadFindBar() }
      if let state = header.state {
        let watch = state.watch.flatMap { $0.prominent ? $0 : nil }
        if state.parent != nil || state.goal != nil || state.agents != nil || watch != nil {
          chips(parent: state.parent, goal: state.goal, agents: state.agents, watch: watch)
        }
      }
      ThreadBanners(store: header, placement: .top)
    }
  }

  private func chips(
    parent: ThreadParent?, goal: ThreadGoalEntry?, agents: ThreadAgentsEntry?,
    watch: ThreadWatchEntry?
  ) -> some View {
    RycoFlow(spacing: .ryco.x1_5, lineSpacing: 0) {
      if let parent {
        chip("arrow.turn.up.left", parent.label) {
          router.open(
            ThreadRoute(
              environmentId: actions.environmentId, threadId: parent.threadId,
              messageId: parent.messageId))
        }
        .accessibilityLabel(parent.accessibilityLabel)
        .accessibilityIdentifier("thread.parent")
      }
      if let goal {
        chip("scope", goal.label, tint: goal.live ? .ryco.accentStrong : nil) { actions.sheet = .goal }
          .accessibilityLabel(goal.accessibilityLabel)
          .accessibilityIdentifier("thread.goal")
      }
      if let agents {
        chip("person.2", agents.label, tint: agents.live ? .ryco.accentStrong : nil) { actions.sheet = .agents }
          .accessibilityLabel(agents.accessibilityLabel)
          .accessibilityIdentifier("thread.agents")
      }
      if let watch {
        chip(
          watch.tone == .attention ? "exclamationmark.triangle" : "wrench.and.screwdriver",
          watch.label, tint: watch.tone == .attention ? .ryco.warning : .ryco.accentStrong
        ) { actions.sheet = .pullRequestWatch }
        .accessibilityLabel(watch.accessibilityLabel)
        .accessibilityIdentifier("thread.watch")
      }
    }
    .padding(.horizontal, .ryco.x4)
  }

  private func chip(
    _ symbol: String, _ label: String, tint: Color? = nil, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: .ryco.x1_5) {
        RycoSymbol(symbol, size: 12)
          .foregroundStyle(tint ?? .ryco.iconMuted)
        Text(label).rycoFont(.label, .medium).foregroundStyle(.ryco.foregroundSecondary)
          .lineLimit(1)
      }
      .padding(.horizontal, .ryco.x3)
      .frame(minHeight: 32)
      .rycoGlass(in: .capsule)
      .padding(.vertical, 6)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
  }
}

/// Finds a text in the whole chat. The core searches and names the message to show.
private struct ThreadFindBar: View {
  @Environment(RycoCore.self) private var core
  @Environment(ThreadActions.self) private var actions
  @Environment(ThreadFeedModel.self) private var feed
  @State private var store: TopicStore<ThreadFindTopic>?
  @State private var query = ""
  @FocusState private var isFocused: Bool

  var body: some View {
    let state = store?.state
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 0) {
        RycoSearchField(actions.words.findInChat, text: $query)
          .focused($isFocused)
          .submitLabel(.search)
          .onSubmit { step(.older) }
          .accessibilityIdentifier("thread.find.field")
        button("chevron.up", actions.words.previousMatch) { step(.older) }
          .disabled(state?.canStep != true)
          .accessibilityIdentifier("thread.find.older")
        button("chevron.down", actions.words.nextMatch) { step(.newer) }
          .disabled(state?.canStep != true)
          .accessibilityIdentifier("thread.find.newer")
        button("xmark", actions.words.closeSearch) { actions.isFinding = false }
          .accessibilityIdentifier("thread.find.close")
      }
      if let label = state?.statusLabel, !label.isEmpty {
        Text(label).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
          .padding(.leading, .ryco.x3)
          .padding(.vertical, .ryco.x1)
          .accessibilityIdentifier("thread.find.status")
      }
    }
    // One line high, over the chat it searches: larger, the word would not fit into it.
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .padding(.ryco.x1_5)
    .rycoGlass()
    .padding(.horizontal, .ryco.x3)
    .onAppear {
      isFocused = true
      store =
        store
        ?? core.subscribe(
          to: ThreadFindTopic(environmentId: actions.environmentId, threadId: actions.threadId))
    }
    .onDisappear {
      feed.findPattern = nil
      feed.found = nil
      actions.find("")
    }
    .task(id: query) {
      // A search for each letter of a word would only be thrown away.
      if !query.isEmpty { try? await Task.sleep(for: .milliseconds(200)) }
      if !Task.isCancelled { actions.find(query) }
    }
    .onChange(of: state?.statusLabel) { _, label in
      if let label, !label.isEmpty { AccessibilityNotification.Announcement(label).post() }
    }
    .onChange(of: state?.pattern) { _, pattern in feed.findPattern = pattern }
    .task(
      id: Match(
        messageId: state?.messageId, occurrence: state?.occurrence ?? 0, step: state?.step ?? 0)
    ) {
      guard let state, let messageId = state.messageId else {
        feed.found = nil
        return
      }
      let row = await actions.foundRow(of: messageId)
      guard !Task.isCancelled else { return }
      guard let row else {
        feed.found = nil
        return
      }
      feed.showFound(.init(row: row, occurrence: state.occurrence, isShown: state.isShown))
    }
  }

  private struct Match: Equatable {
    var messageId: String?
    var occurrence: Int
    var step: Int
  }

  private func step(_ direction: ThreadFindDirection) {
    actions.findStep(direction)
  }

  private func button(
    _ symbol: String, _ label: String, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      RycoSymbol(symbol, size: 15, weight: .medium).foregroundStyle(.ryco.icon)
        .frame(width: 44, height: 44)
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(label)
  }
}
