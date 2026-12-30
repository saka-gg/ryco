import QuickLook
import RycoDesign
import RycoMarkdown
import RycoRuntime
import SwiftUI

/// One chat: its conversation, what waits on the reader over the composer, and a header that floats
/// over both.
struct ThreadScreen: View {
  let topic: ThreadTimelineTopic
  /// A link's message, shown once its history is there.
  var messageId: String?

  @Environment(RycoCore.self) private var core

  var body: some View {
    // Around the conversation, which must not show up for a moment before it is hidden.
    TopicReader(
      SettingsChatPrivacyTopic(environmentId: topic.environmentId, threadId: topic.threadId)
    ) { _, privacy in
      if let hidden = privacy.hidden {
        RycoEmptyState(
          hidden.title, detail: hidden.detail, variant: .plain, actionTitle: hidden.showLabel
        ) {
          core.send(
            SettingsShowHiddenChatCommand(
              environmentId: topic.environmentId, threadId: topic.threadId))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("thread.hidden")
      } else {
        ThreadConversation(core: core, topic: topic, messageId: messageId)
          // Another chat in the same place starts afresh.
          .id(topic)
      }
    }
  }
}

private struct ThreadConversation: View {
  let core: RycoCore
  let topic: ThreadTimelineTopic
  let messageId: String?

  @State private var actions: ThreadActions
  @State private var feed = ThreadFeedModel()
  @State private var requests: TopicStore<ThreadRequestsTopic>?
  /// A task that is still on its way to this chat, or never got there.
  @State private var launch: TopicStore<NewTaskLaunchTopic>?
  @State private var screenHeight: CGFloat = 0
  @State private var bannersHeight: CGFloat = 0
  @State private var shownMessageId: String?

  init(core: RycoCore, topic: ThreadTimelineTopic, messageId: String?) {
    self.core = core
    self.topic = topic
    self.messageId = messageId
    _actions = State(
      initialValue: ThreadActions(
        core: core, environmentId: topic.environmentId, threadId: topic.threadId))
  }

  var body: some View {
    // Read here and not in the closures below: only a body's own reads bring it up to date.
    let (requests, screenHeight, bannersHeight) = (requests, screenHeight, bannersHeight)
    let card = launch?.state?.card
    let isFinding = actions.isFinding
    TopicReader(
      ThreadHeaderTopic(environmentId: topic.environmentId, threadId: topic.threadId)
    ) { headerStore, header in
      Group {
        if let card {
          TaskLaunchCard(environmentId: topic.environmentId, threadId: topic.threadId, card: card)
        } else {
          conversation(headerStore, requests: requests, bannersHeight: bannersHeight)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .safeAreaInset(edge: .bottom, spacing: 0) {
              VStack(spacing: 0) {
                ThreadBanners(store: headerStore, placement: .composer)
                if let requests { RequestCards(store: requests, screenHeight: screenHeight) }
                ReplyReaderBar(environmentId: topic.environmentId, threadId: topic.threadId)
                // The room is for the matches; what was being written stays as it is.
                ThreadComposerSlot(core: core)
                  .frame(height: isFinding ? 0 : nil, alignment: .top)
                  .opacity(isFinding ? 0 : 1)
                  .allowsHitTesting(!isFinding)
                  .accessibilityHidden(isFinding)
              }
            }
        }
      }
      .threadHeader(header, of: card)
      .onChange(of: header.online, initial: true) { actions.isOnline = $1 }
    }
    .background {
      Color.clear.ignoresSafeArea()
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { self.screenHeight = $0 }
    }
    .threadDialogs(actions)
    .modifier(
      StreamHaptics(core: core, environmentId: topic.environmentId, threadId: topic.threadId))
    .environment(actions)
    .environment(feed)
    .onAppear {
      // Once: this also runs on the way back from another screen, and new cards would forget what
      // was typed into them.
      actions.wordStore = actions.wordStore ?? core.subscribe(to: ThreadWordsTopic())
      self.requests =
        self.requests
        ?? core.subscribe(
          to: ThreadRequestsTopic(environmentId: topic.environmentId, threadId: topic.threadId))
      self.launch =
        self.launch
        ?? core.subscribe(
          to: NewTaskLaunchTopic(environmentId: topic.environmentId, threadId: topic.threadId))
    }
  }

  private func conversation(
    _ headerStore: TopicStore<ThreadHeaderTopic>, requests: TopicStore<ThreadRequestsTopic>?,
    bannersHeight: CGFloat
  ) -> some View {
    TopicReader(topic) { store, state in
      switch state.phase {
      case .ready:
        timeline(
          store, state, headerStore, status: status(state.live, requests),
          bannersHeight: bannersHeight)
      case .missing:
        if let missing = state.emptyState {
          RycoEmptyState(missing.title, detail: missing.detail, variant: .plain)
            .padding(.horizontal, .ryco.x4)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("thread.missing")
        }
      case .loading: ProgressView().tint(.ryco.spinner)
      }
    }
  }

  private func timeline(
    _ store: TopicStore<ThreadTimelineTopic>, _ state: ThreadTimelineTopic.State,
    _ headerStore: TopicStore<ThreadHeaderTopic>, status: RycoFloatingStatus.Status?,
    bannersHeight: CGFloat
  ) -> some View {
    GeometryReader { proxy in
      let safeArea = proxy.safeAreaInsets
      ZStack {
        ThreadFeed(
          store: store, state: state, model: feed, actions: actions,
          insets: EdgeInsets(
            top: safeArea.top + 6 + (bannersHeight > 0 ? bannersHeight + .ryco.x1 : 0),
            leading: 0,
            bottom: safeArea.bottom + 10 + (status == nil ? 0 : RycoFloatingStatus.clearance),
            trailing: 0)
        )
        .ignoresSafeArea()
        if let empty = state.emptyState, store.lists.rows.rows.isEmpty {
          RycoEmptyState(empty.title, detail: empty.detail, variant: .plain)
            .padding(.horizontal, .ryco.x4)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .overlay(alignment: .top) {
        RycoHeaderFade().frame(height: safeArea.top + RycoHeaderFade.tail)
          .frame(height: 0, alignment: .top)
          .offset(y: -safeArea.top)
      }
      .overlay(alignment: .top) {
        ThreadTopBar(header: headerStore)
          .onGeometryChange(for: CGFloat.self, of: \.size.height) { self.bannersHeight = $0 }
          .padding(.top, .ryco.x1)
      }
      .overlay(alignment: .bottom) {
        RycoFloatingStatus(status, showsJump: !feed.isFollowing) { feed.jumpToLatest() }
          .padding(.bottom, .ryco.x2)
      }
    }
    .task(id: messageId) {
      // Coming back to this screen is no new request for it.
      guard let messageId, messageId != shownMessageId else { return }
      let row = await actions.row(showing: messageId)
      if Task.isCancelled { return }
      shownMessageId = messageId
      guard let row else { return }
      feed.show(row: row)
    }
  }

  /// What waits on the reader comes before what the agent does.
  private func status(
    _ live: ThreadLive, _ requests: TopicStore<ThreadRequestsTopic>?
  ) -> RycoFloatingStatus.Status? {
    if let label = requests?.state?.attentionLabel { return .attention(label) }
    return live.working ? .working(since: live.runningSince.flatMap(ThreadDate.parse)) : nil
  }
}
