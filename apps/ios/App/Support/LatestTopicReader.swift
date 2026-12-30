import RycoRuntime
import SwiftUI

/// Shows a topic whose parameters change while someone types. What is on screen stays until the
/// next topic has an answer, so that results do not flash away between two letters.
struct LatestTopicReader<Topic: BridgeTopic, Content: View>: View {
  let topic: Topic
  /// Nil until the first one has an answer.
  @ViewBuilder let content: (TopicStore<Topic>?) -> Content

  @Environment(RycoCore.self) private var core
  @State private var latest = LatestTopic<Topic>()

  var body: some View {
    // Not in an `onChange`: SwiftUI drops its action when the value changes several times within
    // one frame, and the results of an earlier letter would stay. `LatestTopicReaderTests` types
    // that fast.
    content(latest.store(for: topic, in: core))
  }
}

/// The subscription to the last topic, and the one last answered for as long as that has no answer.
@MainActor private final class LatestTopic<Topic: BridgeTopic> {
  private var current: TopicStore<Topic>?
  private var last: TopicStore<Topic>?

  /// What to show. The same topic asks nothing new, however often the view is read.
  func store(for topic: Topic, in core: RycoCore) -> TopicStore<Topic>? {
    if current?.topic != topic {
      if hasAnswer { last = current }
      current = core.subscribe(to: topic)
    }
    if hasAnswer { last = nil }
    return last ?? (hasAnswer ? current : nil)
  }

  private var hasAnswer: Bool {
    guard let current else { return false }
    if case .loading = current.status { return false }
    return true
  }
}
