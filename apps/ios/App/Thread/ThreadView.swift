import RycoRuntime
import SwiftUI

struct ThreadView: View {
  let topic: ThreadTimelineTopic

  var body: some View {
    TopicReader(topic) { thread in
      switch thread.state?.phase {
      case .ready: ThreadTimeline(thread: thread)
      case .missing: ContentUnavailableView("This chat no longer exists", systemImage: "bubble")
      case .loading, .none: ProgressView()
      }
    }
    .navigationBarTitleDisplayMode(.inline)
  }
}

private struct ThreadTimeline: View {
  let thread: TopicStore<ThreadTimelineTopic>

  @Environment(RycoCore.self) private var core

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 12) {
        if thread.state?.hasOlder == true { olderMessages }
        ForEach(thread.lists.rows.rows) { ThreadRowView(row: $0) }
      }
      .padding()
    }
    .defaultScrollAnchor(.bottom)
    .accessibilityIdentifier("thread.timeline")
    .navigationTitle(thread.state?.title ?? "")
    .safeAreaInset(edge: .bottom) {
      Text(thread.state?.statusLabel ?? "")
        .font(.footnote)
        .foregroundStyle(.secondary)
        .accessibilityIdentifier("thread.status")
    }
  }

  @ViewBuilder private var olderMessages: some View {
    let isLoading = thread.state?.loadingOlder == true
    Button(isLoading ? "Loading…" : "Load older messages") {
      Task {
        // What went wrong is in the topic's `olderError`, wherever it was asked for.
        try? await core.run(
          ThreadLoadOlderCommand(
            environmentId: thread.topic.environmentId, threadId: thread.topic.threadId))
      }
    }
    .disabled(isLoading)
    if let error = thread.state?.olderError {
      Text(error).font(.footnote).foregroundStyle(.red)
    }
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
        .foregroundStyle(message.failed ? .red : .primary)
        .accessibilityIdentifier("thread.\(message.kind.rawValue)")
      if let detail = message.detail {
        Text(detail)
          .font(.footnote)
          .foregroundStyle(.secondary)
      }
    }
  }
}
