import RycoDesign
import RycoRuntime
import SwiftUI

/// The project, or that there is none, and the way to another one.
struct NewTaskProjectPicker: View {
  let formId: String
  let form: NewTaskFormTopic.State
  let projects: [KeyedRow<NewTaskProject>]
  /// After the list has left: the new project's folder is what is written next.
  let onNewProject: () -> Void

  @Environment(RycoCore.self) private var core
  @State private var isOpen = false
  @State private var choseNewProject = false

  /// Entries that are no project; a project's id has a colon in it.
  private static let noProject = "no-project"
  private static let newProject = "new-project"

  var body: some View {
    Button {
      isOpen = true
    } label: {
      HStack(spacing: .ryco.x2) {
        switch form.project.kind {
        case .chat: RycoSymbol("bubble.left", size: 24).foregroundStyle(.ryco.icon)
        case .project:
          if let icon = form.project.icon { ProjectIconView(icon: .init(icon), size: 30) }
        case .new, .noneValue: RycoSymbol("folder", size: 24).foregroundStyle(.ryco.icon)
        }
        Text(form.project.title)
          .rycoFont(.title, .medium)
          .foregroundStyle(.ryco.foreground)
          .lineLimit(2)
          .multilineTextAlignment(.leading)
        RycoSymbol("chevron.down", size: 13).foregroundStyle(.ryco.iconSubtle)
      }
      .padding(.horizontal, .ryco.x3)
      .padding(.vertical, .ryco.x1)
      .frame(minHeight: 48)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .ryco(.card)))
    .accessibilityLabel("Project: \(form.project.title)")
    .accessibilityIdentifier("newtask.project")
    .rycoPopover(isPresented: $isOpen, width: 330) {
      RycoMenuPanel(
        actions, title: "Projects", searchPrompt: "Search projects",
        emptyMessage: "No projects match that search.", onSelect: select
      ) { action in
        Group {
          switch action.id {
          case Self.noProject: RycoSymbol("bubble.left", size: 20)
          case Self.newProject: RycoSymbol("folder.badge.plus", size: 20)
          default:
            if let project = project(action.id) {
              ProjectIconView(icon: .init(project.icon), size: 26)
            }
          }
        }
        .foregroundStyle(.ryco.icon)
        .frame(width: 26)
      }
      .onDisappear {
        if choseNewProject { onNewProject() }
        choseNewProject = false
      }
    }
  }

  private func project(_ id: String) -> NewTaskProject? {
    projects.first { $0.value.id == id }?.value
  }

  private var actions: [RycoMenuAction] {
    var actions: [RycoMenuAction] = []
    if form.offersChat {
      actions.append(
        RycoMenuAction(
          id: Self.noProject, title: "No project", subtitle: "A chat in its own folder",
          isOn: form.project.kind == .chat))
    }
    actions.append(
      RycoMenuAction(id: Self.newProject, title: "New project", isOn: form.project.kind == .new))
    for (index, row) in projects.enumerated() {
      let project = row.value
      actions.append(
        RycoMenuAction(
          id: project.id, title: project.title, subtitle: project.machine,
          isOn: project.selected, isDisabled: !project.selectable, startsGroup: index == 0))
    }
    return actions
  }

  private func select(_ id: String) {
    switch id {
    case Self.noProject: core.send(NewTaskSelectChatCommand(formId: formId))
    case Self.newProject:
      choseNewProject = true
      core.send(NewTaskSelectProjectCommand(formId: formId, project: nil))
    default:
      guard let icon = project(id)?.icon else { return }
      core.send(
        NewTaskSelectProjectCommand(
          formId: formId,
          project: .init(environmentId: icon.environmentId, projectId: icon.projectId)))
    }
  }
}

/// The machine the task runs on.
struct NewTaskMachinePicker: View {
  let formId: String
  let selected: NewTaskMachine?
  let machines: [KeyedRow<NewTaskMachine>]

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var isOpen = false
  @State private var opensManage = false
  @Environment(\.dynamicTypeSize) private var textSize

  private static let manage = "manage-machines"

  var body: some View {
    let name = selected?.label ?? "Choose a machine"
    let lines = textSize.isAccessibilitySize ? 3 : 1
    // Side by side both would be cut at the largest sizes.
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: .ryco.x1_5))
    Button {
      // Over the keyboard the list has room for hardly two machines.
      UIApplication.shared.endEditing()
      isOpen = true
    } label: {
      HStack(spacing: .ryco.x1_5) {
        if let selected {
          RycoSymbol(RycoMachineKind(selected.kind).systemImage, size: 14)
            .foregroundStyle(.ryco.icon)
        }
        layout {
          Text(name)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(lines)
          if let selected, selected.tone != .connected {
            Text(selected.status)
              .foregroundStyle(RycoMachineTone(selected.tone).color)
              .lineLimit(1)
          }
        }
        .rycoFont(.footnote)
        .multilineTextAlignment(.leading)
        RycoSymbol("chevron.down", size: 10).foregroundStyle(.ryco.iconSubtle)
      }
      .padding(.horizontal, .ryco.x3)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.capsule)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .capsule))
    .accessibilityLabel("Machine: \(name)")
    .accessibilityValue(selected?.status ?? "")
    .accessibilityIdentifier("newtask.machine")
    .rycoPopover(isPresented: $isOpen, width: 300) {
      RycoMenuPanel(actions, title: "Run on", onSelect: select) { action in
        if let machine = machines.first(where: { $0.value.id == action.id })?.value {
          RycoMachineAvatar(
            RycoMachineKind(machine.kind), tone: RycoMachineTone(machine.tone), size: 30,
            iconSize: 16)
        } else {
          RycoSymbol("gearshape", size: 16).foregroundStyle(.ryco.icon).frame(width: 30)
        }
      }
      // Nothing opens before the popover has left.
      .onDisappear {
        if opensManage { router.open(ConnectionsRoute()) }
        opensManage = false
      }
    }
  }

  private var actions: [RycoMenuAction] {
    machines.map {
      RycoMenuAction(
        id: $0.value.id, title: $0.value.label, subtitle: $0.value.detail,
        isOn: $0.value.id == selected?.id, isDisabled: !$0.value.selectable)
    } + [RycoMenuAction(id: Self.manage, title: "Manage machines…", startsGroup: true)]
  }

  private func select(_ id: String) {
    if id == Self.manage {
      opensManage = true
    } else {
      core.send(NewTaskSelectMachineCommand(formId: formId, environmentId: id))
    }
  }
}

extension ChatsProjectIcon {
  init(_ icon: NewTaskProjectIcon) {
    self.init(
      environmentId: icon.environmentId, projectId: icon.projectId, revision: icon.revision,
      readable: icon.readable)
  }
}

extension RycoMachineKind {
  init(_ kind: NewTaskMachineKind) {
    // Both carry the names of the contract, which `ChatsMachineTests` checks.
    self = RycoMachineKind(rawValue: kind.rawValue) ?? .desktop
  }
}

extension RycoMachineTone {
  init(_ tone: NewTaskMachineTone) {
    switch tone {
    case .connected: self = .connected
    case .connecting: self = .connecting
    case .offline: self = .offline
    }
  }
}
