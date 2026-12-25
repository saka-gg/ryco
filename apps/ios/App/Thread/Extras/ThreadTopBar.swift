import RycoDesign
import RycoRuntime
import SwiftUI

/// What lies under the header: the search, where the chat came from, the agents that work for it,
/// and the notices about it.
struct ThreadTopBar: View {
  let header: TopicStore<ThreadHeaderTopic>

  @Environment(ThreadActions.self) private var actions
  @Environment(Router.self) private var router

  var body: some View {
    VStack(spacing: .ryco.x1) {
      if actions.isFinding { ThreadFindBar() }
      if let state = header.state, state.parent != nil || state.agents != nil {
        chips(parent: state.parent, agents: state.agents)
      }
      ThreadBanners(store: header, placement: .top)
    }
  }

  private func chips(parent: ThreadParent?, agents: ThreadAgentsEntry?) -> some View {
    HStack(spacing: .ryco.x1_5) {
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
      if let agents {
        chip("person.2", agents.label, isLive: agents.live) { actions.sheet = .agents }
          .accessibilityLabel(agents.accessibilityLabel)
          .accessibilityIdentifier("thread.agents")
      }
    }
    .padding(.horizontal, .ryco.x4)
  }

  private func chip(
    _ symbol: String, _ label: String, isLive: Bool = false, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: .ryco.x1_5) {
        RycoSymbol(symbol, size: 12)
          .foregroundStyle(isLive ? .ryco.accentStrong : .ryco.iconMuted)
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
        RycoSearchField("Find in chat", text: $query)
          .focused($isFocused)
          .submitLabel(.search)
          .onSubmit { step(.older) }
          .accessibilityIdentifier("thread.find.field")
        button("chevron.up", "Previous match") { step(.older) }
          .disabled(state?.canStep != true)
          .accessibilityIdentifier("thread.find.older")
        button("chevron.down", "Next match") { step(.newer) }
          .disabled(state?.canStep != true)
          .accessibilityIdentifier("thread.find.newer")
        button("xmark", "Close search") { actions.isFinding = false }
          .accessibilityIdentifier("thread.find.close")
      }
      if let label = state?.statusLabel, !label.isEmpty {
        Text(label).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
          .padding(.leading, .ryco.x3)
          .padding(.vertical, .ryco.x1)
          .accessibilityIdentifier("thread.find.status")
          .accessibilityAddTraits(.updatesFrequently)
      }
    }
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
      feed.foundRow = nil
      actions.find("")
    }
    .task(id: query) {
      // A search for each letter of a word would only be thrown away.
      if !query.isEmpty { try? await Task.sleep(for: .milliseconds(200)) }
      if !Task.isCancelled { actions.find(query) }
    }
    .onChange(of: state?.pattern) { _, pattern in feed.findPattern = pattern }
    .task(id: state?.messageId) {
      guard let messageId = state?.messageId else { return feed.foundRow = nil }
      guard let row = await actions.foundRow(of: messageId), !Task.isCancelled else { return }
      feed.showFound(row: row)
    }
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
