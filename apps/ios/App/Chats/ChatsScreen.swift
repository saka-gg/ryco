import RycoDesign
import RycoRuntime
import SwiftUI

/// The Chats tab: every machine's chats by what they need, or its projects.
struct ChatsScreen: View {
  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @State private var actions = ChatActions()
  @State private var memory = ChatsScrollMemory()

  var body: some View {
    TopicReader(ChatsListTopic()) { chats, state in
      ChatsList(chats: chats, state: state, memory: memory)
        // Another filter's list is another list, with its own scroll position.
        .id(state.listKey)
        .toolbar { ChatsToolbar(state: state) }
        // Rows are gone by the time they are behind the button.
        .tabBarFade(reach: ChatsList.buttonClearance)
        .overlay(alignment: .bottomTrailing) {
          NewTaskButton(environmentId: state.selectedMachineId)
        }
        // The keyboard of the snooze form does not push up what is under it.
        .ignoresSafeArea(.keyboard)
    }
    .chatActions(actions)
    .chatUndoToast()
    .onChange(of: isInFront, initial: true) { _, isInFront in
      core.keep(ChatsSetFocusedCommand(focused: isInFront))
    }
  }

  /// Nothing covers the list.
  private var isInFront: Bool { router.top === stage && stage.path.isEmpty }
}

/// Where each filter's list was scrolled to. Not observed: it is only read when a list appears.
@MainActor final class ChatsScrollMemory {
  private var places: [ChatsFilter: (listKey: String, offset: CGFloat)] = [:]

  /// The top, unless the same list was here before: another machine or project starts anew.
  func offset(of filter: ChatsFilter, listKey: String) -> CGFloat {
    places[filter].flatMap { $0.listKey == listKey ? $0.offset : nil } ?? 0
  }

  func record(_ offset: CGFloat, of filter: ChatsFilter, listKey: String) {
    places[filter] = (listKey, max(0, offset))
  }
}

private struct NewTaskButton: View {
  let environmentId: String?

  @Environment(Router.self) private var router

  var body: some View {
    RycoFloatingActionButton("New task", systemImage: "plus", action: { open() }) {
      Button(action: { open() }) {
        Text("New task")
        Text("In a project")
        Image(systemName: "folder")
      }
      Button(action: { open(chat: "1") }) {
        Text("New chat")
        Text("No project")
        Image(systemName: "bubble.left")
      }
      Button {
        router.open(ScheduledRoute(environmentId: environmentId))
      } label: {
        Text("Automations")
        Text("Work on a schedule")
        Image(systemName: "calendar.badge.clock")
      }
    }
    .accessibilityIdentifier("chats.new")
    .padding(.trailing, .ryco.x5)
    .padding(.bottom, .ryco.x4)
  }

  private func open(chat: String? = nil) {
    router.open(NewTaskRoute(environmentId: environmentId, chat: chat))
  }
}

private struct ChatsToolbar: ToolbarContent {
  let state: ChatsListTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some ToolbarContent {
    if #available(iOS 26, *) {
      // The picker draws its own avatar and pill.
      ToolbarItem(placement: .topBarLeading) { machinePicker }
        .sharedBackgroundVisibility(.hidden)
    } else {
      ToolbarItem(placement: .topBarLeading) { machinePicker }
    }
    ToolbarItem(placement: .topBarTrailing) {
      HStack(spacing: .ryco.x1) {
        RycoHeaderIconButton("Search", systemImage: "magnifyingglass") {
          router.open(SearchRoute())
        }
        .accessibilityIdentifier("chats.search")
        projectFilter
      }
    }
  }

  private var machinePicker: some View {
    RycoMachinePicker(
      state.machines.map(RycoMachine.init),
      selection: Binding {
        state.selectedMachineId
      } set: {
        core.send(ChatsSelectMachineCommand(machineId: $0))
      },
      allStatus: state.machinesStatus, allDetail: state.machinesDetail
    ) {
      router.open(ConnectionsRoute())
    }
    .accessibilityIdentifier("chats.machines")
  }

  private var projectFilter: some View {
    let isActive = state.selectedProjectId != nil
    return Menu {
      Section("Show chats from") {
        choice("All projects", id: nil)
        ForEach(state.projectChoices, id: \.id) { choice($0.title, id: $0.id) }
      }
    } label: {
      RycoHeaderIcon(
        isActive
          ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle",
        isActive: isActive)
    }
    .accessibilityLabel(isActive ? "Filter, one project" : "Filter by project")
    .accessibilityIdentifier("chats.filter-project")
  }

  private func choice(_ title: String, id: String?) -> some View {
    Toggle(
      title,
      isOn: Binding {
        state.selectedProjectId == id
      } set: { _ in
        core.send(ChatsSelectProjectCommand(projectId: id))
      })
  }
}

extension RycoMachine where ID == String {
  init(_ machine: ChatsMachine) {
    self.init(
      id: machine.id, name: machine.label, kind: RycoMachineKind(machine.kind),
      tone: RycoMachineTone(machine.tone), status: machine.status, detail: machine.detail)
  }
}

extension RycoMachineKind {
  init(_ kind: ChatsMachineKind) {
    // Both carry the names of the contract, which `ChatsTests` checks.
    self = RycoMachineKind(rawValue: kind.rawValue) ?? .desktop
  }
}

extension RycoMachineTone {
  init(_ tone: ChatsMachineTone) {
    switch tone {
    case .connected: self = .connected
    case .connecting: self = .connecting
    case .offline: self = .offline
    }
  }
}
