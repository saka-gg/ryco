import RycoDesign
import RycoRuntime
import SwiftUI

extension View {
  /// The floating title pill, the menu and what they open.
  /// Until the chat of a new task exists, the task's title stands in.
  func threadHeader(_ header: ThreadHeaderTopic.State, of launch: NewTaskLaunchCard?) -> some View {
    var header = header
    if header.title.isEmpty, let launch {
      header.title = launch.title
      header.accessibilityLabel = launch.title
    }
    return modifier(ThreadHeader(header: header))
  }
}

private struct ThreadHeader: ViewModifier {
  let header: ThreadHeaderTopic.State

  @Environment(ThreadActions.self) private var actions
  @Environment(Router.self) private var router
  @Environment(ReplyReader.self) private var reader
  @State private var showsDetails = false
  @State private var renames = false
  @State private var deletes = false
  @State private var copies = 0
  @State private var capture: TaskCapture?
  @Environment(Stage.self) private var stage

  func body(content: Content) -> some View {
    content
      // The back button's menu and VoiceOver name the screen by it; the pill stands in its place.
      .navigationTitle(header.title)
      .toolbarBackgroundVisibility(.hidden, for: .navigationBar)
      .toolbar {
        if #available(iOS 26, *) {
          ToolbarItem(placement: .principal) { pill }.sharedBackgroundVisibility(.hidden)
        } else {
          ToolbarItem(placement: .principal) { pill }
        }
        if !header.menu.isEmpty { ToolbarItem(placement: .primaryAction) { menu } }
      }
      .sensoryFeedback(.success, trigger: copies)
      .rycoSheet(isPresented: $renames, label: "Rename chat") {
        RenameForm(title: header.title) { title in
          renames = false
          actions.rename(title)
        }
      }
      .rycoAlert(header.deleteConfirmation.title, isPresented: $deletes) {
        Button("Delete", role: .destructive) { leave { await actions.delete() } }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text(header.deleteConfirmation.message)
      }
      .taskCapture($capture)
  }

  /// None for a chat that is gone or not known yet: a pill without a title says nothing.
  @ViewBuilder private var pill: some View {
    if !header.title.isEmpty { titlePill }
  }

  private var titlePill: some View {
    Button { showsDetails = true } label: {
      RycoTitlePill(
        header.title, subtitle: header.subtitle, projectName: header.projectLabel,
        projectID: header.projectId)
    }
    .buttonStyle(.rycoPress)
    // A task on its way has no details yet.
    .allowsHitTesting(!header.menu.isEmpty)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(header.accessibilityLabel)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("thread.title")
    .rycoPopover(isPresented: $showsDetails, width: 360) {
      ThreadDetailsCard(header: header) { route in
        showsDetails = false
        router.open(route)
      } show: { sheet in
        showsDetails = false
        actions.sheet = sheet
      }
    }
  }

  private var menu: some View {
    RycoMenu(menuActions) { id in
      if let item = ThreadMenuItemKind(rawValue: id) { choose(item) }
    } label: {
      RycoSymbol("ellipsis", size: 17, weight: .medium).foregroundStyle(.ryco.icon)
        .frame(width: 36, height: 36)
        .contentShape(.circle)
    }
    // Else its icons are blue.
    .tint(.ryco.icon)
    .accessibilityLabel("More chat actions")
    .accessibilityIdentifier("thread.menu")
  }

  private var menuActions: [RycoMenuAction] {
    header.menu.flatMap { section in
      var actions = section.items.map(action)
      if !section.more.isEmpty {
        actions.append(
          .init(
            id: "\(section.id.rawValue).more", title: "More", systemImage: "ellipsis",
            children: section.more.map(action)))
      }
      if !actions.isEmpty { actions[0].startsGroup = true }
      return actions
    }
  }

  private func action(_ item: ThreadMenuItem) -> RycoMenuAction {
    RycoMenuAction(
      id: item.id.rawValue, title: item.title, subtitle: item.subtitle, systemImage: item.icon,
      role: item.destructive ? .destructive : nil, isDisabled: !item.enabled)
  }

  private func choose(_ item: ThreadMenuItemKind) {
    switch item {
    case .rename: renames = true
    case .find: actions.isFinding = true
    case .artifacts: actions.sheet = .artifacts
    case .sideChat: actions.openSideChat()
    case .fork:
      if let messageId = header.forkMessageId { actions.sheet = .fork(messageId: messageId) }
    case .addTask:
      capture = TaskCapture(
        on: stage,
        from: TasksCaptureOrigin(
          environmentId: actions.environmentId, projectId: header.projectId,
          link: .thread(.init(threadId: actions.threadId, title: header.title))))
    case .copyReference: copy(header.copyReference)
    case .copyTaskId: copy(header.taskId)
    case .compact: actions.compact()
    case .stopSession: actions.stopSession()
    case .settle: actions.setSettled(true)
    case .unsettle: actions.setSettled(false)
    case .archive: leave { await actions.setArchived(true) }
    case .unarchive: Task { _ = await actions.setArchived(false) }
    case .delete: deletes = true
    case .keepTemporary: actions.run(.keep, of: .temporary)
    case .readAloud: reader.toggle(environmentId: actions.environmentId, threadId: actions.threadId)
    case .device:
      router.open(ThreadDeviceRoute(environmentId: actions.environmentId, threadId: actions.threadId))
    case .devices:
      router.open(ThreadDevicesRoute(environmentId: actions.environmentId, threadId: actions.threadId))
    case .servers:
      router.open(ThreadServersRoute(environmentId: actions.environmentId, threadId: actions.threadId))
    case .scripts, .notes, .continueElsewhere, .copyProject:
      if let route = header.route(for: item, in: actions) { router.open(route) }
    }
  }

  private func copy(_ text: String) {
    UIPasteboard.general.string = text
    copies += 1
  }

  /// Back to the list, if the chat is still what is on screen once it worked.
  private func leave(_ work: @escaping () async -> Bool) {
    let stage = router.top
    let shown = stage.path.last
    Task {
      if await work(), router.top === stage, stage.path.last == shown { router.close() }
    }
  }
}

private struct RenameForm: View {
  let title: String
  let save: (String) -> Void

  @State private var text: String
  @FocusState private var isFocused: Bool

  init(title: String, save: @escaping (String) -> Void) {
    self.title = title
    self.save = save
    _text = State(initialValue: title)
  }

  var body: some View {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let canSave = !trimmed.isEmpty && trimmed != title
    VStack(alignment: .leading, spacing: .ryco.x3) {
      Text("Rename chat").rycoFont(.headline, .bold)
      RycoTextField("Chat title", text: $text)
        .focused($isFocused)
        .submitLabel(.done)
        .onSubmit { if canSave { save(trimmed) } }
        .accessibilityIdentifier("thread.rename.field")
      Button("Save") { save(trimmed) }
        .buttonStyle(.rycoDecision(isPrimary: true))
        .disabled(!canSave)
        .accessibilityIdentifier("thread.rename.save")
    }
    .onAppear { isFocused = true }
  }
}
