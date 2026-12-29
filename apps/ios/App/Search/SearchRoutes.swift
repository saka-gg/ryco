import RycoDesign
import RycoRuntime
import SwiftUI

/// The search of the Chats tab on a page of its own, for a link that leads to it.
struct SearchRoute: AppRoute {
  static let name = NavigationRouteName.search
  static let title = "Search"

  var screen: some View { SearchScreen() }
}

private struct SearchScreen: View {
  @State private var query = ""
  @State private var actions = ChatActions()
  @FocusState private var isTyping: Bool

  var body: some View {
    TopicReader(ChatsListTopic()) { _, state in
      VStack(spacing: 0) {
        RycoSearchField(
          state.words.searchPrompt, text: $query, look: .header,
          clearLabel: state.words.clearSearch
        )
          .focused($isTyping)
          .padding(.horizontal, .ryco.x4)
          .onAppear { isTyping = true }
          .accessibilityIdentifier("chats.search.field")
        ChatsSearchResults(query: query, words: state.words)
      }
    }
    // The toast tells the actions their words, so it stands inside them.
    .chatUndoToast(bottomInset: .ryco.x4)
    .chatActions(actions)
  }
}
