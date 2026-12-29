import RycoDesign
import RycoRuntime
import SwiftUI

/// Archived chats of every machine by project, newest first: search, restore, or open to read.
struct ArchivedChatsScreen: View {
  @Environment(RycoCore.self) private var core
  @State private var actions = ChatActions()
  @State private var query = ""
  @State private var machineId: String?
  /// What is on screen. The next search replaces it once it has an answer.
  @State private var shown: TopicStore<ChatsArchivedTopic>?
  @State private var next: TopicStore<ChatsArchivedTopic>?

  var body: some View {
    ScrollView {
      LazyVStack(spacing: 0) {
        header
        if let shown { results(shown) } else { ProgressView().tint(.ryco.spinner).padding(48) }
      }
      .padding(.bottom, .ryco.x10)
    }
    .scrollDismissesKeyboard(.immediately)
    .accessibilityIdentifier("chats.archived.list")
    .topicFailureBanner(shown)
    .chatActions(actions)
    .chatUndoToast()
    .onChange(of: ChatsArchivedTopic(query: query, machineId: machineId), initial: true) {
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

  // MARK: Search and machines

  private var header: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      RycoSearchField("Search archived tasks", text: $query)
        .accessibilityIdentifier("chats.archived.search")
      if let machines = shown?.state?.machines, !machines.isEmpty {
        ScrollView(.horizontal) {
          HStack(spacing: .ryco.x2) {
            machineChip("All machines", id: nil)
            ForEach(machines, id: \.id) { machineChip($0.label, id: $0.id, kind: $0.kind) }
          }
          .padding(.vertical, .ryco.x1)
        }
        .scrollIndicators(.hidden)
      }
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.top, .ryco.x3)
    .padding(.bottom, .ryco.x1)
  }

  private func machineChip(
    _ title: String, id: String?, kind: ChatsMachineKind? = nil
  ) -> some View {
    let isSelected = machineId == id
    return Button {
      machineId = id
    } label: {
      HStack(spacing: .ryco.x1_5) {
        if let kind { RycoMachineIcon(.init(kind), size: 12) }
        Text(title)
          .rycoFont(.label, .medium)
          .foregroundStyle(isSelected ? .ryco.primaryForeground : .ryco.foregroundMuted)
      }
      .padding(.horizontal, .ryco.x3)
      .frame(height: 32)
      .background(isSelected ? .ryco.primary : .ryco.card, in: .capsule)
      .contentShape(.capsule)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(isSelected ? .isSelected : [])
  }

  // MARK: Results

  @ViewBuilder private func results(_ archived: TopicStore<ChatsArchivedTopic>) -> some View {
    switch archived.status {
    case .loading: EmptyView()
    case .failed(let error): TopicFailureView(error: error, store: archived)
    case .showing(let state, _):
      ForEach(archived.lists.rows.rows) { row in
        switch row.value.content {
        case .section(let section): SectionHeading(section: section)
        case .chat(let chat): ArchivedRow(rowId: row.value.id, chat: chat)
        }
      }
      if let empty = state.emptyState {
        RycoEmptyState(empty.title, detail: empty.detail, variant: .plain)
          .padding(.horizontal, .ryco.x2)
          .padding(.vertical, 48)
      }
    }
  }
}

private struct SectionHeading: View {
  let section: ChatsArchivedContentSection

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: .ryco.x2) {
      Text(section.title)
        .rycoFont(.footnote, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
      Text(section.detail).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
    }
    .lineLimit(1)
    .padding(.horizontal, .ryco.x5)
    .padding(.top, .ryco.x5)
    .padding(.bottom, .ryco.x2)
  }
}

private struct ArchivedRow: View {
  let rowId: String
  let chat: ChatsArchivedContentChat

  @Environment(Router.self) private var router
  @Environment(ChatActions.self) private var runner
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var swipe = RycoSwipeRowState()

  var body: some View {
    RycoSwipeRow(swipe, primary: chat.canRestore ? restoreAction : nil) {
      Button {
        router.open(ThreadRoute(environmentId: chat.environmentId, threadId: chat.threadId))
      } label: {
        layout {
          VStack(alignment: .leading, spacing: .ryco.x1) {
            Text(chat.title)
              .rycoFont(size: 15, lineHeight: 20, .medium)
              .foregroundStyle(.ryco.foreground)
              .multilineTextAlignment(.leading)
              .lineLimit(isLarge ? 5 : 2)
            Text(chat.archived)
              .rycoFont(.caption)
              .foregroundStyle(.ryco.foregroundTertiary)
              .lineLimit(isLarge ? 3 : 1)
              .multilineTextAlignment(.leading)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          // The button over it takes the taps.
          if chat.canRestore { restoreLabel.hidden() }
        }
      }
      .buttonStyle(.rycoCard)
      .accessibilityLabel(chat.accessibilityLabel)
      .accessibilityHint(chat.accessibilityHint ?? "")
      .accessibilityIdentifier("chats.archived.row.\(chat.threadId)")
      .overlay(alignment: isLarge ? .bottomLeading : .trailing) {
        if chat.canRestore {
          Button(action: restore) { restoreLabel }
            .buttonStyle(.rycoPress(opacity: 0.7))
            .padding(.horizontal, .ryco.x3_5)
            .padding(.bottom, isLarge ? .ryco.x3 : 0)
            .accessibilityLabel("Restore \(chat.title)")
        }
      }
      .contentShape(.contextMenuPreview, .ryco(.card))
      .contextMenu {
        Button("Restore to Inbox", action: restore).disabled(!chat.canRestore)
        Button("Copy task ID") { ChatActions.copy(chat.threadId) }
      }
    }
  }

  /// The button is below the title where the text leaves no room beside it.
  private var isLarge: Bool { textSize.isAccessibilitySize }

  private var layout: AnyLayout {
    isLarge
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: .ryco.x3))
      : AnyLayout(HStackLayout(spacing: .ryco.x3))
  }

  private var restoreLabel: some View {
    Text("Restore")
      .rycoFont(.label, .medium)
      .foregroundStyle(.ryco.foreground)
      .padding(.horizontal, .ryco.x3)
      .frame(minHeight: 36)
      .background(.ryco.subtleStrong, in: .capsule)
      .contentShape(Rectangle().inset(by: -.ryco.x2))
  }

  private var restoreAction: RycoSwipeAction {
    RycoSwipeAction(
      "Restore", systemImage: "arrow.uturn.backward", tone: .primary,
      accessibilityLabel: "Restore \(chat.title)", dismissesRow: true, action: restore)
  }

  private func restore() { runner.restore(rowId: rowId, swipe: swipe) }
}
