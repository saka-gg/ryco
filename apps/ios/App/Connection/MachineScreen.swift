import RycoDesign
import RycoRuntime
import SwiftUI

/// One machine's page: what can be done with it now, how it is reached, its settings, who has
/// access, and how this phone shows it.
struct MachineScreen: View {
  let environmentId: String

  var body: some View {
    TopicReader(ConnectionMachineTopic(environmentId: environmentId)) { _, state in
      if !state.loading {
        if let page = state.page {
          MachinePage(environmentId: environmentId, page: page, iconChoices: state.iconChoices)
        } else {
          HubMachineLookup(environmentId: environmentId)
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
  @State private var runner = CommandRunner()
  @State private var forgetting: ConnectionConfirmation?

  var body: some View {
    MachinePageView(
      environmentId: environmentId, page: page, iconChoices: iconChoices, runner: runner,
      renaming:
        "Choose the name shown on this device. The machine and its credentials do not change.",
      run: run,
      rename: {
        await core.problem(
          running: ConnectionRenameCommand(environmentId: environmentId, label: $0))
      },
      setIcon: {
        await core.problem(
          running: ConnectionSetMachineIconCommand(environmentId: environmentId, kind: $0))
      }
    ) {
      MachineGroup(title: "Access", footer: page.accessFooter) {
        MachinePageRow(title: "Pairing links & clients") { run(.access) }
          .accessibilityIdentifier("machine.access")
      }
    } end: {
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
              .opacity(runner.isBusy ? 0.4 : 1)
          }
          .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
          .disabled(runner.isBusy)
          .accessibilityIdentifier("machine.forget")
        }
      }
    }
    .modifier(ConfirmationQuestion(question: $forgetting, confirmed: forget))
  }

  private func run(_ action: ConnectionMachineActionId) {
    switch action {
    case .access: router.open(MachineAccessRoute(environmentId: environmentId))
    case .rePair: router.open(ConnectionsNewRoute(repairEnvironmentId: environmentId))
    default:
      runner.run(
        ConnectionRunMachineActionCommand(environmentId: environmentId, action: action), on: core)
    }
  }

  private func forget() {
    // The last machine locks the phone, which closes everything.
    runner.run(ConnectionRemoveCommand(environmentId: environmentId), on: core) {
      router.close(.settingsMachine)
    }
  }
}

/// The page of any machine; who may use it and how it goes away depend on where it is listed.
struct MachinePageView<Access: View, End: View>: View {
  let environmentId: String
  let page: ConnectionMachinePage
  let iconChoices: [ConnectionIconChoice]
  let runner: CommandRunner
  /// Why the machine cannot be used.
  var blocker: String?
  /// What a new name changes, for the sheet that asks for one.
  let renaming: String
  /// Runs an action other than renaming.
  let run: (ConnectionMachineActionId) -> Void
  let rename: (String) async -> String?
  let setIcon: (ConnectionMachineKind?) async -> String?
  @ViewBuilder let access: Access
  @ViewBuilder let end: End

  @Environment(Router.self) private var router
  @State private var sheet: Editor?
  @State private var showsTitle = false

  private enum Editor: Identifiable {
    case name, icon
    var id: Self { self }
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        header
        if let error = runner.error {
          RycoErrorBanner(error)
            .padding(.horizontal, .ryco.listInset)
            .padding(.top, .ryco.x3)
            .accessibilityIdentifier("machine.error")
        }
        MachineActionBar(actions: page.actions, isBusy: runner.isBusy, run: act)
        MachineGroup(title: "Connection", footer: page.connectionFooter) {
          ForEach(page.connection, id: \.label) { fact in
            MachineFactRow(fact: fact, isBusy: runner.isBusy, run: act)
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
          MachinePageRow(title: "System", value: page.systemSummary) {
            router.open(SettingsMachineSystemRoute(environmentId: environmentId))
          }
          MachinePageRow(title: page.importLabel) {
            router.open(SettingsMachineImportRoute(environmentId: environmentId))
          }
          .accessibilityIdentifier("machine.import")
        }
        access
        MachineGroup(title: "Appearance", footer: page.iconFooter) {
          MachinePageRow(title: "Name", value: page.label) { act(.rename) }
            .disabled(!page.renameEnabled || runner.isBusy)
            .accessibilityIdentifier("machine.name")
          MachinePageRow(title: "Device icon", value: page.iconLabel) { sheet = .icon }
            .disabled(!page.iconEditable)
            .accessibilityIdentifier("machine.icon")
        }
        end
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
        RycoBarLabel(page.label)
          .fontWeight(.heavy)
          .lineLimit(1)
          .opacity(showsTitle ? 1 : 0)
          .accessibilityHidden(true)
      }
    }
    .sheet(item: $sheet) { sheet in
      switch sheet {
      case .name: RenameMachineSheet(explanation: renaming, name: page.label, save: rename)
      case .icon:
        MachineIconSheet(
          machine: page.label, current: page.icon, choices: iconChoices, save: setIcon)
      }
    }
  }

  private var header: some View {
    VStack(spacing: .ryco.x1) {
      MachineAvatar(kind: page.kind, tone: page.tone, size: 64, cutout: .ryco.screen)
        .opacity(page.dimmed ? MachineAvatar.dimmed : 1)
        .padding(.bottom, .ryco.x2_5)
      RycoWholeWords(page.label) { $0.rycoFont(size: 22, .bold) }
        .foregroundStyle(.ryco.foreground)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("machine.title")
      Text(page.statusLine).accessibilityIdentifier("machine.status")
      if let hint = page.hint { Text(hint) }
      ForEach(page.notices, id: \.self) { Text($0).foregroundStyle(.ryco.machineNotice) }
      if let blocker {
        Text(blocker)
          .foregroundStyle(.ryco.machineNotice)
          .accessibilityIdentifier("machine.blocker")
      }
    }
    .rycoFont(size: 13)
    .foregroundStyle(.ryco.foregroundMuted)
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
    .padding(.top, .ryco.x2_5)
    .padding(.horizontal, .ryco.x6)
  }

  private func act(_ action: ConnectionMachineActionId) {
    if action == .rename { sheet = .name } else { run(action) }
  }
}

extension MachinePageView where End == EmptyView {
  init(
    environmentId: String, page: ConnectionMachinePage, iconChoices: [ConnectionIconChoice],
    runner: CommandRunner, blocker: String? = nil, renaming: String,
    run: @escaping (ConnectionMachineActionId) -> Void,
    rename: @escaping (String) async -> String?,
    setIcon: @escaping (ConnectionMachineKind?) async -> String?, @ViewBuilder access: () -> Access
  ) {
    self.init(
      environmentId: environmentId, page: page, iconChoices: iconChoices, runner: runner,
      blocker: blocker, renaming: renaming, run: run, rename: rename, setIcon: setIcon,
      access: access, end: { EmptyView() })
  }
}

/// Four buttons in one card, hairlines between them. An unavailable one keeps its place.
private struct MachineActionBar: View {
  let actions: [ConnectionMachineAction]
  let isBusy: Bool
  let run: (ConnectionMachineActionId) -> Void

  @Environment(\.dynamicTypeSize) private var textSize

  /// Below each other, as four words of the largest text do not fit side by side.
  private var isStacked: Bool { textSize.isAccessibilitySize }

  var body: some View {
    let layout =
      isStacked ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 0))
    layout {
      ForEach(actions, id: \.id) { action in
        Button {
          run(action.id)
        } label: {
          VStack(spacing: .ryco.x1) {
            RycoSymbol(action.symbol, size: 20)
            Text(action.label).rycoFont(size: 11.5, .bold).lineLimit(1)
          }
          .padding(.vertical, isStacked ? .ryco.x3 : 0)
          .foregroundStyle(.ryco.foreground)
          .opacity(action.enabled ? 1 : 0.4)
          .frame(maxWidth: .infinity, minHeight: 58)
          .contentShape(.rect)
        }
        .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
        .disabled(!action.enabled || isBusy)
        .overlay(alignment: isStacked ? .top : .leading) {
          if action.id != actions.first?.id {
            Rectangle().fill(.ryco.subtleStrong)
              .frame(width: isStacked ? nil : 1, height: isStacked ? 1 : nil)
              .padding(isStacked ? .horizontal : .vertical, .ryco.x3_5)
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
