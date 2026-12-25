import RycoDesign
import RycoRuntime
import SwiftUI

/// The chats a search found, over every section and machine.
struct ChatsSearchResults: View {
  let query: String
  let words: ChatsWords

  var body: some View {
    LatestTopicReader(topic: ChatsSearchTopic(query: query)) { found in
      ScrollView {
        LazyVStack(spacing: 0) {
          if let found, let state = found.state {
            RycoInboxHeading(state.heading, isQuiet: true)
              .accessibilityIdentifier("chats.search.heading")
            ChatsRows(rows: found.lists.rows.rows, actionSets: state.actionSets, words: words)
          }
        }
        .padding(.bottom, .ryco.x6)
      }
      .scrollDismissesKeyboard(.immediately)
      .accessibilityIdentifier("chats.search.results")
      .topicFailureBanner(found)
    }
  }
}
