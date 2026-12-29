import RycoDesign
import RycoRuntime
import SwiftUI

/// The Tasks tab: the person's own tasks, which their machines keep.
struct TasksScreen: View {
  var body: some View { TaskWordsReader { TasksTab() } }
}

private struct TasksTab: View {
  @Environment(RycoCore.self) private var core
  @Environment(TaskWords.self) private var words
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @Environment(\.dynamicTypeSize) private var textSize
  /// What is searched for; nil while nothing is.
  @State private var query: String?
  @State private var capture: TaskCapture?
  /// Opens once the capture is gone: two presentations cannot overlap.
  @State private var opensNext: TasksTaskTarget?

  var body: some View {
    TopicReader(TasksListTopic()) { tasks, state in
      TasksList(tasks: tasks, state: state, isSearching: query != nil, onCapture: startCapture)
        // Another filter's list is another list, which starts at its top.
        .id(state.listKey)
        .toolbar {
          TasksToolbar(
            state: state, isNewInBar: takesNew(state) && textSize.isAccessibilitySize,
            onSearch: { query = "" }, onCapture: startCapture)
        }
        .toolbarVisibility(query == nil ? .automatic : .hidden, for: .navigationBar)
        .safeAreaInset(edge: .top, spacing: 0) {
          if query != nil { TasksSearchBar(prompt: state.searchPlaceholder, query: $query) }
        }
        .overlay(alignment: .bottomTrailing) {
          // Over text this large it would always cover a word: it stands in the bar instead.
          if takesNew(state), !textSize.isAccessibilitySize {
            RycoFloatingActionButton(words.newTask, glyph: .plus, action: startCapture)
              .accessibilityIdentifier("tasks.new")
              .padding(.trailing, .ryco.x5)
              .padding(.bottom, .ryco.x4)
          }
        }
        // The keyboard of the capture does not push up what is under it.
        .ignoresSafeArea(.keyboard)
    }
    .modifier(TasksUndoToast())
    .rycoKeyboardCard(item: $capture, onDismiss: openNext) { capture in
      TaskCaptureView(topic: TasksCaptureTopic(captureId: capture.id)) {
        opensNext = $0
        self.capture = nil
      }
      .environment(words)
      .composerQuestionAlert(on: stage, isInCard: true)
    }
    .onChange(of: query) { core.send(TasksSearchCommand(query: query)) }
    .onChange(of: isInFront, initial: true) { _, isInFront in
      core.keep(TasksSetFocusedCommand(focused: isInFront))
    }
  }

  private func takesNew(_ state: TasksListTopic.State) -> Bool {
    state.canAdd && state.mode != .groups
  }

  private func startCapture() {
    stage.hasCard = true
    capture = TaskCapture()
  }

  private func openNext() {
    stage.hasCard = false
    guard let task = opensNext else { return }
    opensNext = nil
    router.open(TaskDetailRoute(environmentId: task.environmentId, taskId: task.taskId))
  }

  /// Nothing covers the list.
  private var isInFront: Bool { router.top === stage && stage.path.isEmpty }
}

/// In place of the bar while the list is searched.
private struct TasksSearchBar: View {
  let prompt: String
  @Binding var query: String?

  @Environment(TaskWords.self) private var words
  @FocusState private var isFocused: Bool

  var body: some View {
    HStack(spacing: .ryco.x2) {
      RycoSearchField(
        prompt,
        text: Binding {
          query ?? ""
        } set: { typed in
          // The field reports once more when the search has ended.
          if query != nil { query = typed }
        }
      )
      .focused($isFocused)
      .accessibilityIdentifier("tasks.search.field")
      Button(words.cancel) { query = nil }
        .rycoFont(.body, .medium)
        .foregroundStyle(.ryco.accent)
        .frame(minHeight: .ryco.touchTarget)
        .contentShape(.rect)
        .buttonStyle(.rycoPress)
        .accessibilityIdentifier("tasks.search.cancel")
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.vertical, .ryco.x2)
    .background(Color.ryco.screen.ignoresSafeArea(edges: .top))
    .onAppear { isFocused = true }
  }
}

private struct TasksToolbar: ToolbarContent {
  let state: TasksListTopic.State
  /// The button for a new task stands here instead of over the list.
  let isNewInBar: Bool
  let onSearch: () -> Void
  let onCapture: () -> Void

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(TaskWords.self) private var words

  var body: some ToolbarContent {
    if !state.machines.isEmpty {
      if #available(iOS 26, *) {
        // The control draws its own pill, the icon takes the bar's glass.
        ToolbarItem(placement: .topBarLeading) { machinePicker }
          .sharedBackgroundVisibility(isNewInBar ? .automatic : .hidden)
      } else {
        ToolbarItem(placement: .topBarLeading) { machinePicker }
      }
      ToolbarItem(placement: .topBarTrailing) {
        HStack(spacing: .ryco.x1) {
          RycoHeaderIconButton(words.searchTasks, systemImage: "magnifyingglass", action: onSearch)
            .accessibilityIdentifier("tasks.search")
          if !state.projects.isEmpty { projectFilter }
          if isNewInBar {
            RycoHeaderIconButton(words.newTask, systemImage: "plus", action: onCapture)
              .accessibilityIdentifier("tasks.new")
          }
        }
      }
    }
  }

  private var machinePicker: some View {
    RycoMachinePicker(
      state.machines.map(RycoMachine.init),
      selection: Binding {
        state.selectedMachineId
      } set: {
        core.send(TasksSelectMachineCommand(machineId: $0))
      },
      title: state.pickerTitle,
      allStatus: state.machinesStatus, allDetail: state.machinesDetail,
      // Three buttons and the name of a machine leave the title no room.
      look: isNewInBar ? .icon(.leading) : .control
    ) {
      router.open(ConnectionsRoute())
    }
    .accessibilityIdentifier("tasks.machines")
  }

  private var projectFilter: some View {
    let isActive = state.selectedProjectId != nil
    return Menu {
      Section(words.showTasksOf) {
        choice(words.allProjects, detail: nil, id: nil)
        ForEach(state.projects, id: \.id) { choice($0.title, detail: $0.machine, id: $0.id) }
      }
    } label: {
      RycoHeaderIcon(
        isActive
          ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle",
        isActive: isActive)
    }
    .accessibilityLabel(state.projectFilterLabel)
    .accessibilityIdentifier("tasks.filter-project")
  }

  private func choice(_ title: String, detail: String?, id: String?) -> some View {
    Toggle(
      isOn: Binding {
        state.selectedProjectId == id
      } set: { _ in
        core.send(TasksSelectProjectCommand(projectId: id))
      }
    ) {
      Text(title)
      if let detail { Text(detail) }
    }
  }
}

/// The newest change on the list can be taken back for a few seconds.
private struct TasksUndoToast: ViewModifier {
  @Environment(RycoCore.self) private var core
  @State private var store: TopicStore<TasksUndoTopic>?

  func body(content: Content) -> some View {
    let toast = store?.state?.notice.map {
      RycoToast(id: $0.id, message: $0.message, actionTitle: $0.undoLabel)
    }
    content
      .rycoToast(toast) {
        core.send(TasksUndoCommand(noticeId: $0.id))
      } onDismiss: {
        core.send(TasksDismissUndoCommand(noticeId: $0.id))
      }
      .onChange(of: ObjectIdentifier(core), initial: true) {
        store = store ?? core.subscribe(to: TasksUndoTopic())
      }
  }
}

extension RycoMachine {
  init(_ machine: TasksMachine) {
    self.init(
      id: machine.id, name: machine.label,
      kind: RycoMachineKind(rawValue: machine.kind.rawValue) ?? .desktop,
      kindName: machine.detail, tone: RycoMachineTone(machine.tone), state: machine.status)
  }
}

extension RycoMachineTone {
  init(_ tone: TasksMachineTone) {
    switch tone {
    case .connected: self = .connected
    case .connecting: self = .connecting
    case .offline: self = .offline
    }
  }
}
