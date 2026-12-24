import RycoRuntime
import SwiftUI

struct ChatsView: View {
  var body: some View {
    NavigationStack {
      TopicReader(ChatsListTopic(filter: .all, environmentId: nil, projectKey: nil)) { chats in
        ChatsList(chats: chats)
      }
      .navigationTitle("Chats")
      .navigationDestination(for: ThreadTimelineTopic.self) { ThreadView(topic: $0) }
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
          ContentUnavailableView(empty.title, systemImage: "bubble", description: Text(empty.detail))
        } else if state.loading, chats.lists.rows.rows.isEmpty {
          ProgressView()
        }
      }
    } else {
      ProgressView()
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
    NavigationLink(
      value: ThreadTimelineTopic(environmentId: chat.environmentId, threadId: chat.threadId)
    ) {
      VStack(alignment: .leading) {
        Text(chat.title)
        Text("\(chat.statusLabel) · \(chat.context)")
          .font(.footnote)
          .foregroundStyle(.secondary)
      }
      .padding(.leading, chat.parentId == nil ? 0 : 16)
    }
    .accessibilityIdentifier("chats.row.\(chat.threadId)")
  }
}
