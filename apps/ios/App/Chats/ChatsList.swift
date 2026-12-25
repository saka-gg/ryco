import RycoDesign
import RycoRuntime
import SwiftUI

/// One filter's list, under the large title and the filters.
struct ChatsList: View {
  let chats: TopicStore<ChatsListTopic>
  let state: ChatsListTopic.State
  let memory: ChatsScrollMemory

  /// The room the last row keeps for the button over the list, as in the Expo app.
  static let buttonClearance: CGFloat = 76

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var position: ScrollPosition
  @State private var isTitleCollapsed = false

  init(
    chats: TopicStore<ChatsListTopic>, state: ChatsListTopic.State, memory: ChatsScrollMemory
  ) {
    self.chats = chats
    self.state = state
    self.memory = memory
    let offset = memory.offset(of: state.filter, listKey: state.listKey)
    _position = State(
      initialValue: offset > 0
        ? ScrollPosition(idType: RowID.self, y: offset) : ScrollPosition(idType: RowID.self))
  }

  var body: some View {
    ScrollView {
      LazyVStack(spacing: 0) {
        header
        if state.filter == .byProject { projects } else { rows }
      }
      // Rows that come in above do not move what is being read.
      .scrollTargetLayout()
      .padding(.bottom, Self.buttonClearance)
    }
    .scrollPosition($position)
    .scrollDismissesKeyboard(.immediately)
    .onScrollGeometryChange(for: CGFloat.self) {
      $0.contentOffset.y + $0.contentInsets.top
    } action: { _, offset in
      memory.record(offset, of: state.filter, listKey: state.listKey)
      let collapsed = offset > RycoLargeTitle.collapseOffset
      if collapsed != isTitleCollapsed { isTitleCollapsed = collapsed }
    }
    .navigationTitle(isTitleCollapsed ? "Chats" : "")
    .onChange(of: stage.scrollsToTop) { scrollToTop() }
    .onChange(of: state.pinnedCount) { old, new in
      // A pinned chat lands above the rows in view; from the top of the list, show it.
      let offset = memory.offset(of: state.filter, listKey: state.listKey)
      if new > old, offset < 160 { scrollToTop() }
    }
    .accessibilityIdentifier("chats.list")
  }

  private func scrollToTop() {
    withAnimation(RycoMotion.resize.animation(reduceMotion: reduceMotion)) {
      position.scrollTo(edge: .top)
    }
  }

  private var header: some View {
    VStack(spacing: 0) {
      RycoLargeTitle("Chats")
      RycoChipBar(
        state.chips.map { chip in
          RycoChoice(
            chip.label, value: chip.filter, count: chip.count,
            accessibilityLabel: chip.accessibilityLabel)
        },
        selection: Binding {
          state.filter
        } set: {
          core.send(ChatsSelectFilterCommand(filter: $0))
        }
      )
      .padding(.bottom, .ryco.x2)
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Show chats")
      if let waiting = state.needsVerification { NeedsVerificationCard(waiting: waiting) }
      WaitingTasks()
      if let connection = state.connection, state.filter != .byProject || connection.canRetry {
        ConnectionNotice(notice: connection)
      }
    }
  }

  // MARK: Chats

  @ViewBuilder private var rows: some View {
    let rows = chats.lists.rows.rows
    let actionSets = Dictionary(uniqueKeysWithValues: state.actionSets.map { ($0.id, $0) })
    ForEach(rows) { ChatsRowView(row: $0, actionSets: actionSets) }
    if let empty = state.emptyState {
      EmptyChats(state: empty).padding(.vertical, 48)
    } else if rows.isEmpty {
      if state.loading { ProgressView().tint(.ryco.spinner).padding(.vertical, 48) }
    } else if state.archivedCount > 0 {
      ArchivedLink(count: state.archivedCount)
    }
  }

  // MARK: Projects

  @ViewBuilder private var projects: some View {
    let projects = chats.lists.projects.rows
    if let empty = state.emptyState {
      EmptyChats(state: empty).padding(.vertical, 56)
    } else if projects.isEmpty {
      if state.loading { ProgressView().tint(.ryco.spinner).padding(.vertical, 56) }
    } else {
      if !state.machines.isEmpty {
        AddProjectButton { router.open(AddProjectRoute()) }
      }
      ForEach(projects) { ChatsProjectCard(row: $0) }
    }
  }
}

/// The workspace is not live, and why.
private struct ConnectionNotice: View {
  let notice: ChatsConnectionNotice

  @Environment(RycoCore.self) private var core

  var body: some View {
    HStack(spacing: .ryco.x3) {
      if notice.busy { ProgressView().controlSize(.small).tint(.ryco.spinner) }
      Text(notice.label)
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("chats.connection")
      if notice.canRetry {
        Button("Try again") { core.send(ChatsRetryConnectionsCommand()) }
          .buttonStyle(.rycoRowAction)
          .accessibilityIdentifier("chats.connection.retry")
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .rycoSurface(.ryco.card, border: .ryco.border, radius: .card)
    .padding(.horizontal, .ryco.listInset)
    .padding(.vertical, .ryco.x2)
  }
}

private struct EmptyChats: View {
  let state: ChatsEmptyState

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some View {
    RycoEmptyState(
      state.title, detail: state.detail, variant: .plain, actionTitle: state.actionLabel
    ) {
      switch state.action {
      case .connectNode: router.open(ConnectionsRoute())
      case .addProject: router.open(AddProjectRoute())
      case .showProjects: core.send(ChatsSelectFilterCommand(filter: .byProject))
      case .clearFilter: core.send(ChatsClearFiltersCommand())
      }
    }
    .padding(.horizontal, .ryco.x2)
    .accessibilityIdentifier("chats.empty")
  }
}

/// The list's last line leads to the archived chats.
private struct ArchivedLink: View {
  let count: Int

  var body: some View {
    RouteLink(SettingsArchivedRoute()) {
      HStack(spacing: .ryco.x2) {
        RycoSymbol("archivebox", size: 13).foregroundStyle(.ryco.iconMuted)
        Text("Archived")
          .rycoFont(.footnote, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
        Spacer(minLength: 0)
        RycoCount(count)
      }
      .shelfRow()
    }
    .buttonStyle(.rycoPress(opacity: 0.7))
    .accessibilityLabel("Archived, \(count) tasks")
    .accessibilityIdentifier("chats.archived")
  }
}

extension View {
  /// The line of a fold, or of the archived chats.
  func shelfRow() -> some View {
    padding(.horizontal, .ryco.x5)
      .padding(.top, .ryco.x4)
      .padding(.bottom, .ryco.x2)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
  }
}
