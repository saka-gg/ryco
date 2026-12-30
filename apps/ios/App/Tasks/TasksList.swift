import RycoDesign
import RycoRuntime
import SwiftUI

/// The tasks by when they are due, or the tasks whose chats show together.
struct TasksList: View {
  let tasks: TopicStore<TasksListTopic>
  let state: TasksListTopic.State
  let isSearching: Bool
  let isInFront: Bool
  let onCapture: () -> Void

  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var position = ScrollPosition(idType: RowID.self)
  @State private var isTitleCollapsed = false

  var body: some View {
    ScrollView {
      LazyVStack(spacing: 0) {
        header
        if let scheduled = state.scheduled {
          ScheduledSection(scheduled: scheduled, isInFront: isInFront)
        }
        let menu = TaskRowMenu(
          dueChoices: state.dueChoices.map(RycoMenuAction.init), priorities: state.priorities)
        ForEach(tasks.lists.rows.rows) { TasksRowView(row: $0, menu: menu) }
        if let empty = state.empty {
          RycoEmptyState(
            empty.title, detail: empty.detail, variant: empty.isProblem ? .card : .plain,
            actionTitle: empty.action?.label
          ) {
            if let action = empty.action { run(action.kind) }
          }
          .padding(.horizontal, .ryco.listInset)
          .padding(.vertical, 48)
          .accessibilityIdentifier("tasks.empty")
        } else if state.loading {
          ProgressView().tint(.ryco.spinner).padding(.vertical, 48)
            .accessibilityLabel(words.loadingTasks)
        }
      }
      // Rows that come in above do not move what is being read.
      .scrollTargetLayout()
      // Room for the button over the last row.
      .padding(.bottom, 76)
    }
    .scrollPosition($position)
    .scrollDismissesKeyboard(.immediately)
    .modifier(Refresh(isEnabled: !state.machines.isEmpty))
    .onScrollGeometryChange(for: Bool.self) {
      $0.contentOffset.y + $0.contentInsets.top > RycoLargeTitle.collapseOffset
    } action: {
      isTitleCollapsed = $1
    }
    .navigationTitle(isTitleCollapsed ? words.tasks : "")
    .onChange(of: stage.scrollsToTop) {
      withAnimation(RycoMotion.resize.animation(reduceMotion: reduceMotion)) {
        position.scrollTo(edge: .top)
      }
    }
    .accessibilityIdentifier("tasks.list")
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      if !isSearching { RycoLargeTitle(words.tasks).padding(.bottom, -.ryco.x3) }
      if !state.modes.isEmpty {
        RycoSegmentedControl(
          state.modes.map { RycoChoice($0.label, value: $0.mode) },
          selection: Binding {
            state.mode
          } set: {
            core.send(TasksSelectModeCommand(mode: $0))
          }
        )
        .padding(.horizontal, .ryco.listInset)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tasks.mode")
      }
      if let notice = state.groupNotice { note(notice).padding(.horizontal, .ryco.x5) }
      if let notice = state.offlineNotice {
        TaskOfflineNote(text: notice)
          .padding(.horizontal, .ryco.listInset)
          .accessibilityIdentifier("tasks.offline")
      }
      if let error = state.readError {
        Text(error)
          .rycoFont(.caption)
          .foregroundStyle(.ryco.dangerForeground)
          .padding(.horizontal, .ryco.x5)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.bottom, .ryco.x1)
  }

  private func run(_ action: TasksEmptyActionKind) {
    switch action {
    case .add: onCapture()
    case .connect: router.open(ConnectionsRoute())
    case .retry: core.send(TasksRefreshCommand())
    }
  }

  private func note(_ text: String) -> some View {
    Text(text).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
  }
}

/// Pulling the list reads the machines again.
private struct Refresh: ViewModifier {
  let isEnabled: Bool

  @Environment(RycoCore.self) private var core

  func body(content: Content) -> some View {
    if isEnabled {
      content.refreshable { await core.attempt(TasksRefreshCommand()) }
    } else {
      content
    }
  }
}

/// Why something shows as it was last read, or cannot change.
struct TaskOfflineNote: View {
  let text: String

  var body: some View {
    HStack(spacing: .ryco.x2) {
      RycoSymbol("wifi.slash", size: 14).foregroundStyle(.ryco.iconMuted)
      Text(text)
        .rycoFont(.caption)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, .ryco.x3)
    .padding(.vertical, .ryco.x2_5)
    .background(.ryco.subtle, in: .ryco(.control))
    .accessibilityElement(children: .combine)
  }
}

extension RycoMenuAction {
  init(_ choice: TasksChoice) {
    self.init(id: choice.id, title: choice.title, isOn: choice.selected)
  }
}
