import RycoDesign
import RycoRuntime
import SwiftUI

/// Subscribes to a topic while it is on screen, and to the next one when the
/// parameters change. `content` is only asked for when there is something to show;
/// loading and failures, with a way to try again, look the same on every screen.
struct TopicReader<Topic: BridgeTopic, Content: View>: View {
  let topic: Topic
  /// Whether what is on screen stays until the next topic has something to show.
  let isSteady: Bool
  @ViewBuilder let content: (TopicStore<Topic>, Topic.State) -> Content

  @Environment(RycoCore.self) private var core
  @State private var store: TopicStore<Topic>?
  @State private var last: TopicStore<Topic>?

  init(
    _ topic: Topic, isSteady: Bool = false,
    @ViewBuilder content: @escaping (TopicStore<Topic>, Topic.State) -> Content
  ) {
    self.topic = topic
    self.isSteady = isSteady
    self.content = content
  }

  var body: some View {
    // A container of its own: a `Group` in a list gives `onChange` to each branch, and every new
    // branch would subscribe again, forever. `TopicReaderTests` counts.
    ZStack {
      if let store = shown {
        switch store.status {
        case .loading: ProgressView().tint(.ryco.spinner)
        case .failed(let error): TopicFailureView(error: error, store: store)
        case .showing(let state, _): content(store, state).topicFailureBanner(store)
        }
      } else {
        ProgressView().tint(.ryco.spinner)
      }
    }
    .onChange(of: topic, initial: true) {
      // It may ask again when the view returns to the screen, and a new store would start over.
      if store?.topic != topic {
        // One that never showed anything is not worth keeping.
        if isSteady, store?.state != nil { last = store }
        store = core.subscribe(to: topic)
      }
    }
    .onChange(of: store?.state != nil) { _, isShowing in
      if isShowing { last = nil }
    }
  }

  private var shown: TopicStore<Topic>? {
    let current = store?.topic == topic ? store : nil
    guard isSteady, let last else { return current }
    if let current, case .loading = current.status { return last }
    return current ?? (store?.state == nil ? last : store)
  }
}

/// In place of a topic that has nothing to show.
struct TopicFailureView<Topic: BridgeTopic>: View {
  @Environment(\.navigationTexts) private var texts
  let error: BridgeError
  let store: TopicStore<Topic>

  var body: some View {
    RycoEmptyState(
      texts.loadFailed, detail: error.message, variant: .plain,
      actionTitle: store.isRetrying ? texts.retrying : texts.retry
    ) { store.retry() }
    .disabled(store.isRetrying)
    .accessibilityIdentifier("topic.failure")
  }
}

extension View {
  /// Says above what is on screen that it is no longer up to date. Nothing while the topic has
  /// nothing on screen: `TopicFailureView` says it then.
  func topicFailureBanner<Topic: BridgeTopic>(_ store: TopicStore<Topic>?) -> some View {
    modifier(TopicFailureBanner(store: store))
  }
}

private struct TopicFailureBanner<Topic: BridgeTopic>: ViewModifier {
  @Environment(\.navigationTexts) private var texts
  let store: TopicStore<Topic>?

  func body(content: Content) -> some View {
    content.safeAreaInset(edge: .top, spacing: 0) {
      if let store, store.state != nil, let failure = store.failure {
        VStack(alignment: .leading, spacing: .ryco.x2) {
          RycoErrorBanner(failure.message)
          Button(store.isRetrying ? texts.retrying : texts.retry) { store.retry() }
            .buttonStyle(.rycoPrimary(.compact))
            .disabled(store.isRetrying)
        }
        .padding(.ryco.x4)
        .background(Color.ryco.screen)
        .accessibilityIdentifier("topic.failure-banner")
      }
    }
  }
}
