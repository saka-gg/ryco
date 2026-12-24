import RycoDesign
import RycoRuntime
import SwiftUI

/// Subscribes to a topic while it is on screen, and to the next one when the
/// parameters change.
struct TopicReader<Topic: BridgeTopic, Content: View>: View {
  let topic: Topic
  @ViewBuilder let content: (TopicStore<Topic>) -> Content

  @Environment(RycoCore.self) private var core
  @State private var store: TopicStore<Topic>?

  init(_ topic: Topic, @ViewBuilder content: @escaping (TopicStore<Topic>) -> Content) {
    self.topic = topic
    self.content = content
  }

  var body: some View {
    Group {
      if let failure = store?.failure {
        RycoErrorBanner(failure.message).padding(.ryco.x4)
      } else if let store, store.topic == topic {
        content(store)
      } else {
        ProgressView().tint(.ryco.spinner)
      }
    }
    .onChange(of: topic, initial: true) { store = core.subscribe(to: topic) }
  }
}
