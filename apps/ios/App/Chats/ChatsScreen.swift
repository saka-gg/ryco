import RycoDesign
import RycoRuntime
import SwiftUI

/// The Chats tab: what needs the person first, then what works, then the rest.
struct ChatsScreen: View {
  @Environment(AppModel.self) private var model
  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage
  @State private var actions = ChatActions()

  var body: some View {
    TopicReader(ChatsListTopic(), opened: model.chats) { ChatsHome(chats: $0, state: $1) }
      .chatActions(actions)
      // The header is the screen's own.
      .toolbarVisibility(.hidden, for: .navigationBar)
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

/// What opens over the list.
private enum ChatsPanel: Identifiable {
  case machines
  case projects
  /// The ways to start, over the floating button.
  case create

  var id: Self { self }
}

private struct ChatsHome: View {
  /// Above the tab bar, and as far from the edge.
  private static let buttonInset: CGFloat = 16

  let chats: TopicStore<ChatsListTopic>
  let state: ChatsListTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(ChatActions.self) private var actions
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.accessibilityVoiceOverEnabled) private var speaks
  @State private var memory = ChatsScrollMemory()
  @State private var reveal = ChipsReveal()
  @State private var chipsHeight: CGFloat = 44
  @State private var panel: ChatsPanel?
  /// The button's upper edge on the screen.
  @State private var buttonTop: CGFloat = 0
  /// Nil while nobody searches.
  @State private var query: String?

  private var words: ChatsWords { state.words }
  /// Over text this large the button would always cover a word: it stands in the header instead.
  private var isButtonInHeader: Bool { dynamicTypeSize.isAccessibilitySize }

  var body: some View {
    // Read here, so that the panel over the button opens where the button is now.
    let buttonTop = buttonTop
    ZStack(alignment: .top) {
      if let query {
        ChatsSearchResults(query: query, words: words)
      } else {
        ChatsList(
          chats: chats, state: state, memory: memory, reveal: reveal,
          chipsHeight: state.chips.isEmpty ? 0 : chipsHeight
        )
        // Another filter's list is another list, with its own scroll position.
        .id(state.listKey)
        if !state.chips.isEmpty { chips }
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      ChatsHeader(
        state: state, query: $query, open: { panel = $0 == .machines ? .machines : .projects }
      ) {
        if isButtonInHeader { button(size: 44) }
      }
    }
    .overlay(alignment: .bottomTrailing) {
      if query == nil, !isButtonInHeader {
        button(size: 56)
          .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: {
            self.buttonTop = $0
          }
          .padding(.trailing, .ryco.x5)
          .padding(.bottom, Self.buttonInset)
      }
    }
    // The keyboard of the snooze form does not push up what is under it.
    .ignoresSafeArea(query == nil ? .keyboard : [])
    .chatUndoToast(bottomInset: Self.buttonInset, trailingInset: isButtonInHeader ? 21 : 88)
    .rycoPanel(item: $panel, place: { place($0, buttonTop: buttonTop) }) { panel in
      switch panel {
      case .machines: machinePanel
      case .projects: projectPanel
      case .create: createPanel
      }
    }
    .onChange(of: state.listKey) { reveal.reset() }
  }

  // MARK: Chips

  private var chips: some View {
    // Whoever listens to the screen always finds them.
    let isHidden = reveal.isHidden && !speaks
    return RycoChipBar(
      state.chips.map { chip in
        RycoChoice(
          chip.label, value: chip.filter, count: chip.count,
          accessibilityLabel: chip.accessibilityLabel, isUrgent: chip.filter == .needsYou,
          startsGroup: chip.filter == .byProject)
      },
      selection: Binding {
        state.filter
      } set: {
        core.send(ChatsSelectFilterCommand(filter: $0))
      }, look: .quiet,
      removal: state.projectChip.map { chip in
        .init(chip.label, accessibilityLabel: chip.accessibilityLabel) {
          core.send(ChatsSelectProjectCommand(projectId: nil))
        }
      }
    )
    .background {
      LinearGradient(
        stops: [
          .init(color: .ryco.screen, location: 0.82),
          .init(color: .ryco.screen.opacity(0), location: 1),
        ], startPoint: .top, endPoint: .bottom)
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(words.filters)
    .accessibilityIdentifier("chats.chips")
    .onGeometryChange(for: CGFloat.self, of: \.size.height) { chipsHeight = $0 }
    .allowsHitTesting(!isHidden)
    .accessibilityHidden(isHidden)
    .offset(y: isHidden ? -chipsHeight : 0)
    .animation(
      reduceMotion ? nil : .timingCurve(0.22, 0.85, 0.25, 1, duration: 0.26), value: isHidden)
  }

  // MARK: The button

  private func button(size: CGFloat) -> some View {
    RycoFloatingActionButton(
      words.newTask, glyph: .plus, size: size, action: { create() }, onHold: { panel = .create }
    )
    .accessibilityAction(named: words.newChat) { create(chat: true) }
    .accessibilityAction(named: words.automations) {
      router.open(ScheduledRoute(environmentId: state.selectedMachineId))
    }
    .accessibilityIdentifier("chats.new")
  }

  private func create(chat: Bool = false) {
    router.open(NewTaskRoute(environmentId: state.selectedMachineId, chat: chat ? "1" : nil))
  }

  // MARK: Panels

  private func place(_ panel: ChatsPanel, buttonTop: CGFloat) -> RycoPanelPlace {
    switch panel {
    case .machines: .header(.leading, width: 316)
    case .projects: .header(.trailing, width: 268)
    case .create: isButtonInHeader ? .header(.trailing, width: 268) : .above(buttonTop)
    }
  }

  private var machinePanel: some View {
    let picker = state.machinePicker
    return RycoMachinePanel(
      all: picker.all.map { ($0.label, $0.detail) }, machines: picker.machines.map(RycoMachine.init),
      selection: state.selectedMachineId, retryTitle: picker.retryLabel,
      manageTitle: picker.manageLabel
    ) { id in
      panel = nil
      // With one machine there is nothing to choose.
      if picker.all != nil { core.send(ChatsSelectMachineCommand(machineId: id)) }
    } onRetry: {
      panel = nil
      actions.retryConnections()
    } onManage: {
      panel = nil
      router.open(ConnectionsRoute())
    }
  }

  private var projectPanel: some View {
    let menu = state.projectMenu
    let entries = menu.choices.map { choice in
      RycoPanelEntry(
        id: choice.id ?? "all", title: choice.title, glyph: choice.isChat ? .chat : .folder,
        count: choice.count, isSelected: choice.id == state.selectedProjectId)
    }
    return RycoPanelMenu(entries, title: menu.title) { id in
      panel = nil
      guard let choice = menu.choices.first(where: { ($0.id ?? "all") == id }) else { return }
      core.send(ChatsSelectProjectCommand(projectId: choice.id))
    }
  }

  private var createPanel: some View {
    RycoPanelMenu([
      RycoPanelEntry(
        id: "new-task", title: words.newTask, detail: words.newTaskDetail, glyph: .folder),
      RycoPanelEntry(
        id: "new-chat", title: words.newChat, detail: words.newChatDetail, glyph: .chat),
      RycoPanelEntry(
        id: "automations", title: words.automations, detail: words.automationsDetail, glyph: .clock),
    ]) { id in
      panel = nil
      if id == "automations" {
        router.open(ScheduledRoute(environmentId: state.selectedMachineId))
      } else {
        create(chat: id == "new-chat")
      }
    }
  }
}
