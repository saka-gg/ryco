import RycoDesign
import RycoRuntime
import SwiftUI

struct ThreadScreen: View {
  let topic: ThreadTimelineTopic

  var body: some View {
    TopicReader(
      ThreadHeaderTopic(environmentId: topic.environmentId, threadId: topic.threadId)
    ) { _, header in
      conversation
        .navigationTitle(header.title)
        .safeAreaInset(edge: .bottom) {
          Text(header.statusLabel)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .accessibilityIdentifier("thread.status")
        }
    }
  }

  private var conversation: some View {
    TopicReader(topic) { thread, state in
      switch state.phase {
      case .ready: ThreadTimeline(thread: thread, state: state)
      case .missing:
        RycoEmptyState(
          "This chat no longer exists", detail: "It was deleted on its machine.", variant: .plain)
      case .loading: ProgressView().tint(.ryco.spinner)
      }
    }
  }
}

private struct ThreadTimeline: View {
  let thread: TopicStore<ThreadTimelineTopic>
  let state: ThreadTimelineTopic.State

  @Environment(RycoCore.self) private var core

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: .ryco.x3) {
        if state.older.available { olderMessages }
        ForEach(thread.lists.rows.rows) { ThreadRowView(row: $0) }
      }
      .padding()
    }
    .defaultScrollAnchor(.bottom)
    .accessibilityIdentifier("thread.timeline")
  }

  private var olderMessages: some View {
    Button(state.older.label) {
      Task {
        // The topic says that it failed, wherever it was asked for.
        try? await core.run(
          ThreadLoadOlderCommand(
            environmentId: thread.topic.environmentId, threadId: thread.topic.threadId,
            trigger: .tap, readerDragged: true))
      }
    }
    .disabled(state.older.loading)
  }
}

private struct ThreadRowView: View {
  let row: KeyedRow<ThreadRow>

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(row.value.kind.rawValue).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
      Text(row.value.text)
        .rycoFont(.body)
        .accessibilityIdentifier("thread.\(row.value.kind.rawValue)")
    }
  }
}
