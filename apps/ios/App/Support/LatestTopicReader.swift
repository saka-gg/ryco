import RycoRuntime
import SwiftUI

/// Shows a topic whose parameters change while someone types. What is on screen stays until the
/// next topic has an answer, so that results do not flash away between two letters.
struct LatestTopicReader<Topic: BridgeTopic, Content: View>: View {
  let topic: Topic
  /// Nil until the first one has an answer.
  @ViewBuilder let content: (TopicStore<Topic>?) -> Content

  @Environment(RycoCore.self) private var core
  @State private var shown: TopicStore<Topic>?
  @State private var next: TopicStore<Topic>?

  var body: some View {
    // One view, not a `Group`, which would give the changes below to each branch.
    ZStack { content(shown) }
      .onChange(of: topic, initial: true) {
        // Coming back to this screen asks nothing new.
        if (next ?? shown)?.topic != $1 { next = core.subscribe(to: $1) }
      }
      .onChange(of: hasAnswer) {
        guard hasAnswer, let next else { return }
        shown = next
        self.next = nil
      }
  }

  private var hasAnswer: Bool {
    guard let next else { return false }
    if case .loading = next.status { return false }
    return true
  }
}
