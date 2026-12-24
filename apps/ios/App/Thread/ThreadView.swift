import RycoRuntime
import SwiftUI

struct ThreadView: View {
  let topic: ThreadTimelineTopic

  var body: some View {
    TopicReader(
      ThreadHeaderTopic(environmentId: topic.environmentId, threadId: topic.threadId)
    ) { header in
      conversation
        .navigationTitle(header.state?.title ?? "")
        .safeAreaInset(edge: .bottom) {
          Text(header.state?.statusLabel ?? "")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .accessibilityIdentifier("thread.status")
        }
    }
    .navigationBarTitleDisplayMode(.inline)
  }

  private var conversation: some View {
    TopicReader(topic) { thread in
      switch thread.state?.phase {
      case .ready: ThreadTimeline(thread: thread)
      case .missing: ContentUnavailableView("This chat no longer exists", systemImage: "bubble")
      case .loading, .none: ProgressView()
      }
    }
  }
}

private struct ThreadTimeline: View {
  let thread: TopicStore<ThreadTimelineTopic>

  @Environment(RycoCore.self) private var core

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 12) {
        if thread.state?.older.available == true { olderMessages }
        ForEach(thread.lists.rows.rows) { ThreadRowView(row: $0) }
      }
      .padding()
    }
    .defaultScrollAnchor(.bottom)
    .accessibilityIdentifier("thread.timeline")
  }

  @ViewBuilder private var olderMessages: some View {
    Button(thread.state?.older.label ?? "") {
      Task {
        // The topic says that it failed, wherever it was asked for.
        try? await core.run(
          ThreadLoadOlderCommand(
            environmentId: thread.topic.environmentId, threadId: thread.topic.threadId,
            trigger: .tap, readerDragged: true))
      }
    }
    .disabled(thread.state?.older.loading == true)
  }
}

private struct ThreadRowView: View {
  let row: KeyedRow<ThreadRow>

  var body: some View {
    let message = row.value
    VStack(alignment: .leading, spacing: 2) {
      Text(message.kind.rawValue)
        .font(.caption)
        .foregroundStyle(.secondary)
      Text(message.text)
        .accessibilityIdentifier("thread.\(message.kind.rawValue)")
    }
  }
}
