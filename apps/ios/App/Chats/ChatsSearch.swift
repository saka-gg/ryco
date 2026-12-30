import RycoDesign
import RycoRuntime
import SwiftUI

/// The chats a search found, over every section and machine.
struct ChatsSearchResults: View {
  let query: String
  let words: ChatsWords

  @Environment(Router.self) private var router
  @State private var position = ScrollPosition(idType: RowID.self)
  @State private var shown = ShownRows()

  var body: some View {
    LatestTopicReader(topic: ChatsSearchTopic(query: query)) { found in
      ScrollView {
        LazyVStack(spacing: 0) {
          searchEverything
          if let found, let state = found.state {
            RycoInboxHeading(state.heading, isQuiet: true)
              .accessibilityIdentifier("chats.search.heading")
            ChatsRows(
              rows: found.lists.rows.rows, actionSets: state.actionSets, words: words,
              shown: shown)
          }
        }
        .scrollTargetLayout()
        .padding(.bottom, .ryco.x6)
      }
      .revealsRows(of: shown, position: $position)
      .scrollPosition($position)
      .scrollDismissesKeyboard(.immediately)
      .accessibilityIdentifier("chats.search.results")
      .topicFailureBanner(found)
    }
  }

  /// This search knows titles, projects and branches. The other one also reads messages.
  private var searchEverything: some View {
    Button {
      router.open(SearchRoute(text: query))
    } label: {
      HStack(spacing: .ryco.x2) {
        Text(words.searchEverything)
          .rycoFont(.footnote, .medium)
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
        RycoLineIcon(.chevronRight, size: 16)
      }
      .foregroundStyle(.ryco.accentStrong)
      .padding(.horizontal, .ryco.x5)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .accessibilityIdentifier("chats.search.everything")
  }
}
