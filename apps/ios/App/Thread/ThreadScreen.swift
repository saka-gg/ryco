import RycoDesign
import RycoRuntime
import SwiftUI

struct ThreadScreen: View {
  let topic: ThreadTimelineTopic

  var body: some View {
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
        if state.hasOlder { olderMessages }
        ForEach(thread.lists.rows.rows) { ThreadRowView(row: $0) }
      }
      .padding()
    }
    .defaultScrollAnchor(.bottom)
    .accessibilityIdentifier("thread.timeline")
    .navigationTitle(state.title)
    .safeAreaInset(edge: .bottom) {
      Text(state.statusLabel)
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.foregroundMuted)
        .accessibilityIdentifier("thread.status")
    }
  }

  @ViewBuilder private var olderMessages: some View {
    let isLoading = state.loadingOlder
    Button(isLoading ? "Loading…" : "Load older messages") {
      Task {
        // What went wrong is in the topic's `olderError`, wherever it was asked for.
        try? await core.run(
          ThreadLoadOlderCommand(
            environmentId: thread.topic.environmentId, threadId: thread.topic.threadId))
      }
    }
    .disabled(isLoading)
    if let error = state.olderError {
      Text(error).rycoFont(.footnote).foregroundStyle(.ryco.dangerForeground)
    }
  }
}

private struct ThreadRowView: View {
  let row: KeyedRow<ThreadRow>

  var body: some View {
    let message = row.value
    VStack(alignment: .leading, spacing: 2) {
      Text(message.kind.rawValue)
        .rycoFont(.caption)
        .foregroundStyle(.ryco.foregroundMuted)
      Text(message.text)
        .rycoFont(.body)
        .foregroundStyle(message.failed ? .ryco.dangerForeground : .ryco.foreground)
        .accessibilityIdentifier("thread.\(message.kind.rawValue)")
      if let detail = message.detail {
        Text(detail)
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.foregroundMuted)
      }
    }
  }
}
