import RycoDesign
import RycoRuntime
import SwiftUI

struct ThreadScreen: View {
  let topic: ThreadTimelineTopic

  @Environment(RycoCore.self) private var core
  @State private var shrink = ComposerShrink()
  @State private var jumps = 0

  var body: some View {
    TopicReader(
      ThreadHeaderTopic(environmentId: topic.environmentId, threadId: topic.threadId)
    ) { _, header in
      conversation
        .navigationTitle(header.title)
        .safeAreaInset(edge: .bottom, spacing: 0) {
          VStack(spacing: 0) {
            Text(header.statusLabel)
              .rycoFont(.footnote)
              .foregroundStyle(.ryco.foregroundMuted)
              .accessibilityIdentifier("thread.status")
            ComposerView(
              core: core, environmentId: topic.environmentId, threadId: topic.threadId,
              shrink: shrink
            ) { jumps += 1 }
          }
        }
    }
  }

  private var conversation: some View {
    TopicReader(topic) { thread, state in
      switch state.phase {
      case .ready: ThreadTimeline(thread: thread, state: state, shrink: shrink, jumps: jumps)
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
  let shrink: ComposerShrink
  let jumps: Int

  @State private var position = ScrollPosition(edge: .bottom)
  @State private var isMovedByReader = false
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
    .scrollPosition($position)
    .onChange(of: jumps) { withAnimation { position.scrollTo(edge: .bottom) } }
    .onScrollPhaseChange { _, phase in
      isMovedByReader = phase == .interacting || phase == .decelerating
    }
    .onScrollGeometryChange(for: CGRect.self) {
      CGRect(
        x: 0, y: $0.contentOffset.y, width: 0,
        height: $0.contentSize.height + $0.contentInsets.bottom - $0.containerSize.height)
    } action: { _, scroll in
      shrink.didScroll(
        to: scroll.minY, distanceFromEnd: scroll.height - scroll.minY, byReader: isMovedByReader)
    }
    .scrollDismissesKeyboard(.interactively)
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
