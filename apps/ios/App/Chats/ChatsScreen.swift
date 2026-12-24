import RycoDesign
import RycoRuntime
import SwiftUI

/// The Chats tab.
struct ChatsScreen: View {
  var body: some View {
    TopicReader(ChatsListTopic(filter: .all, environmentId: nil, projectKey: nil)) { chats in
      ChatsList(chats: chats)
    }
  }
}

private struct ChatsList: View {
  let chats: TopicStore<ChatsListTopic>

  var body: some View {
    if let state = chats.state {
      List {
        ForEach(sections(state)) { section in
          Section(section.title) {
            ForEach(section.rows) { ChatRow(row: $0) }
          }
        }
      }
      .accessibilityIdentifier("chats.list")
      .overlay {
        if let empty = state.emptyState {
          RycoEmptyState(empty.title, detail: empty.detail, variant: .plain)
        } else if state.loading, chats.lists.rows.rows.isEmpty {
          ProgressView().tint(.ryco.spinner)
        }
      }
    } else {
      ProgressView().tint(.ryco.spinner)
    }
  }

  private struct Run: Identifiable {
    let id: ChatsSectionKind
    let title: String
    let rows: ArraySlice<KeyedRow<ChatsRow>>
  }

  /// A section is the next `rowCount` rows.
  private func sections(_ state: ChatsListTopic.State) -> [Run] {
    var rest = chats.lists.rows.rows[...]
    return state.sections.map { section in
      defer { rest = rest.dropFirst(section.rowCount) }
      return Run(
        id: section.id, title: "\(section.title) (\(section.count))",
        rows: rest.prefix(section.rowCount))
    }
  }
}

private struct ChatRow: View {
  let row: KeyedRow<ChatsRow>

  var body: some View {
    let chat = row.value
    RouteLink(ThreadRoute(environmentId: chat.environmentId, threadId: chat.threadId)) {
      VStack(alignment: .leading) {
        Text(chat.title).rycoFont(.body, .medium)
        Text("\(chat.statusLabel) · \(chat.context)")
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.foregroundMuted)
      }
      .padding(.leading, chat.parentId == nil ? 0 : 16)
    }
    .listRowBackground(Color.ryco.card)
    .accessibilityIdentifier("chats.row.\(chat.threadId)")
  }
}
