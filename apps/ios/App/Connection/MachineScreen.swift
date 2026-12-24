import RycoDesign
import RycoRuntime
import SwiftUI

/// One machine's page: what can be done with it now, how it is reached, its settings, who has
/// access, and how this phone shows it.
struct MachineScreen: View {
  let environmentId: String

  var body: some View {
    TopicReader(ConnectionMachineTopic(environmentId: environmentId)) { store in
      if let state = store.state, !state.loading {
        if let page = state.page {
          MachinePage(environmentId: environmentId, page: page, iconChoices: state.iconChoices)
        } else {
          RycoEmptyState(
            "Machine not found", detail: "This phone has no direct pairing for this machine.",
            variant: .plain
          )
          .frame(maxHeight: .infinity)
          .accessibilityIdentifier("machine.missing")
        }
      } else {
        ProgressView().tint(.ryco.spinner)
      }
    }
  }
}

private struct MachinePage: View {
  let environmentId: String
  let page: ConnectionMachinePage
  let iconChoices: [ConnectionIconChoice]

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var isBusy = false
  @State private var error: String?
  @State private var sheet: Editor?
  @State private var forgetting: ConnectionConfirmation?
  @State private var showsTitle = false

  private enum Editor: Identifiable {
    case name, icon
    var id: Self { self }
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        header
        if let error {
          RycoErrorBanner(error)
            .padding(.horizontal, .ryco.listInset)
            .padding(.top, .ryco.x3)
            .accessibilityIdentifier("machine.error")
        }
        MachineActionBar(actions: page.actions, isBusy: isBusy, run: run)
        MachineGroup(title: "Connection", footer: page.connectionFooter) {
          ForEach(page.connection, id: \.label) { fact in
            MachineFactRow(fact: fact, isBusy: isBusy, run: run)
          }
        }
        MachineGroup(title: "Settings", footer: page.settingsFooter) {
          MachinePageRow(title: "Providers", value: page.providersSummary) {
            router.open(SettingsMachineProvidersRoute(environmentId: environmentId))
          }
          MachinePageRow(title: "Agents", value: page.agentsSummary) {
            router.open(SettingsMachineAgentsRoute(environmentId: environmentId))
          }
          MachinePageRow(title: "Work") {
            router.open(SettingsMachineWorkRoute(environmentId: environmentId))
          }
          MachinePageRow(title: "System") {
            router.open(SettingsMachineSystemRoute(environmentId: environmentId))
          }
          MachinePageRow(title: "Import conversations") {
            router.open(SettingsMachineImportRoute(environmentId: environmentId))
          }
        }
        MachineGroup(title: "Access", footer: page.accessFooter) {
          MachinePageRow(title: "Pairing links & clients") { run(.access) }
            .accessibilityIdentifier("machine.access")
        }
        MachineGroup(title: "Appearance", footer: page.iconFooter) {
          MachinePageRow(title: "Name", value: page.label) { run(.rename) }
            .disabled(!page.renameEnabled || isBusy)
            .accessibilityIdentifier("machine.name")
          MachinePageRow(title: "Device icon", value: page.iconLabel) { sheet = .icon }
            .disabled(!page.iconEditable)
            .accessibilityIdentifier("machine.icon")
        }
        if let forget = page.forget {
          MachineGroup(title: "Danger zone", footer: page.forgetFooter) {
            Button {
              forgetting = forget
            } label: {
              Text("Forget machine")
                .rycoFont(size: 15.5)
                .foregroundStyle(.ryco.dangerForeground)
                .frame(maxWidth: .infinity, minHeight: 48)
                .contentShape(.rect)
                .opacity(isBusy ? 0.4 : 1)
            }
            .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
            .disabled(isBusy)
            .accessibilityIdentifier("machine.forget")
          }
        }
      }
      .padding(.bottom, 60)
    }
    .onScrollGeometryChange(for: Bool.self) {
      $0.contentOffset.y + $0.contentInsets.top > 110
    } action: { _, isPast in
      withAnimation(.easeOut(duration: 0.15)) { showsTitle = isPast }
    }
    .toolbar {
      ToolbarItem(placement: .principal) {
        Text(page.label)
          .rycoFont(size: 16, .bold)
          .lineLimit(1)
          .opacity(showsTitle ? 1 : 0)
          .accessibilityHidden(true)
      }
    }
    .sheet(item: $sheet) { sheet in
      switch sheet {
      case .name: RenameMachineSheet(environmentId: environmentId, name: page.label)
      case .icon:
        MachineIconSheet(environmentId: environmentId, page: page, choices: iconChoices)
      }
    }
    .modifier(ConfirmationQuestion(question: $forgetting, confirmed: forget))
  }

  private var header: some View {
    VStack(spacing: .ryco.x1) {
      MachineAvatar(kind: page.kind, tone: page.tone, size: 64, cutout: .ryco.screen)
        .opacity(page.dimmed ? MachineAvatar.dimmed : 1)
        .padding(.bottom, .ryco.x2_5)
      Text(page.label)
        .rycoFont(size: 22, .bold)
        .foregroundStyle(.ryco.foreground)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("machine.title")
      Text(page.statusLine).accessibilityIdentifier("machine.status")
      if let hint = page.hint { Text(hint) }
      ForEach(page.notices, id: \.self) { Text($0).foregroundStyle(.ryco.machineNotice) }
    }
    .rycoFont(size: 13)
    .foregroundStyle(.ryco.foregroundMuted)
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
    .padding(.top, .ryco.x2_5)
    .padding(.horizontal, .ryco.x6)
  }

  private func run(_ action: ConnectionMachineActionId) {
    switch action {
    case .rename: sheet = .name
    case .access: router.open(MachineAccessRoute(environmentId: environmentId))
    case .rePair: router.open(ConnectionsNewRoute(repairEnvironmentId: environmentId))
    default:
      perform(ConnectionRunMachineActionCommand(environmentId: environmentId, action: action))
    }
  }

  private func forget() {
    perform(ConnectionRemoveCommand(environmentId: environmentId)) {
      // The last machine locks the phone, which closes everything.
      if router.top.path.last == AnyRoute(SettingsMachineRoute(environmentId: environmentId)) {
        router.close()
      }
    }
  }

  private func perform<Command: BridgeCommand>(
    _ command: Command, then done: @escaping () -> Void = {}
  ) {
    guard !isBusy else { return }
    isBusy = true
    error = nil
    Task {
      defer { isBusy = false }
      do throws(CommandError<Command.Failure>) {
        _ = try await core.run(command)
        done()
      } catch {
        self.error = error.message
      }
    }
  }
}

/// Four buttons in one card, hairlines between them. An unavailable one keeps its place.
private struct MachineActionBar: View {
  let actions: [ConnectionMachineAction]
  let isBusy: Bool
  let run: (ConnectionMachineActionId) -> Void

  var body: some View {
    HStack(spacing: 0) {
      ForEach(actions, id: \.id) { action in
        Button {
          run(action.id)
        } label: {
          VStack(spacing: .ryco.x1) {
            RycoSymbol(action.symbol, size: 20)
            Text(action.label).rycoFont(size: 11.5, .bold).lineLimit(1)
          }
          .foregroundStyle(.ryco.foreground)
          .opacity(action.enabled ? 1 : 0.4)
          .frame(maxWidth: .infinity, minHeight: 58)
          .contentShape(.rect)
        }
        .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
        .disabled(!action.enabled || isBusy)
        .overlay(alignment: .leading) {
          if action.id != actions.first?.id {
            Rectangle().fill(.ryco.subtleStrong).frame(width: 1).padding(.vertical, .ryco.x3_5)
          }
        }
        .accessibilityLabel(action.accessibilityLabel)
        .accessibilityIdentifier("machine.action.\(action.id.rawValue)")
      }
    }
    .machineCard()
    .padding(.top, 18)
  }
}

private struct MachineFactRow: View {
  let fact: ConnectionMachineFact
  let isBusy: Bool
  let run: (ConnectionMachineActionId) -> Void

  var body: some View {
    if let isOn = fact.isOn {
      MachineRowLabel(title: fact.label) {
        Toggle(
          fact.label,
          isOn: Binding {
            isOn
          } set: { _ in
            if let action = fact.action { run(action) }
          }
        )
        .labelsHidden()
        .tint(.ryco.switchActive)
        .disabled(!fact.enabled || isBusy)
        .accessibilityIdentifier("machine.switch")
      }
    } else if let action = fact.action {
      Button {
        run(action)
      } label: {
        MachineRowLabel(title: fact.label) {}
          .opacity(fact.enabled ? 1 : 0.4)
      }
      .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
      .disabled(!fact.enabled || isBusy)
      .accessibilityIdentifier("machine.action.\(action.rawValue)")
    } else {
      MachineRowLabel(title: fact.label) { MachineValue(fact.value ?? "") }
        .accessibilityElement(children: .combine)
    }
  }
}
