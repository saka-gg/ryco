import RycoDesign
import RycoRuntime
import SwiftUI

/// Every automation of the chosen machines, by project, under the runs that wait for an answer.
struct ScheduledScreen: View {
  let projectId: String?
  @State private var environmentId: String?

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  init(environmentId: String?, projectId: String?) {
    self.projectId = projectId
    _environmentId = State(initialValue: environmentId)
  }

  var body: some View {
    TopicReader(AutomationsListTopic(environmentId: environmentId, projectId: projectId)) {
      list, state in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          if let notice = state.notice {
            Text(notice)
              .rycoFont(.footnote)
              .foregroundStyle(.ryco.foregroundMuted)
              .padding(.horizontal, .ryco.x2)
              .padding(.bottom, .ryco.x4)
              .accessibilityIdentifier("automations.notice")
          }
          ForEach(state.failed, id: \.id) { AutomationFailure(failure: $0) }
          ForEach(state.missed, id: \.id) { AutomationMissed(missed: $0) }
          if !state.waiting.isEmpty { waiting(state) }
          ForEach(list.lists.rows.rows) { AutomationRowView(entry: $0) }
          if let empty = state.empty {
            RycoEmptyState(
              empty.title, detail: empty.detail, variant: .plain, actionTitle: empty.actionLabel
            ) {
              switch empty.action {
              case .new: create(in: state.newIn)
              case .machines: router.open(ConnectionsRoute())
              case .refresh: core.send(AutomationsRefreshCommand())
              }
            }
            .padding(.top, .ryco.x10)
            .accessibilityIdentifier("automations.empty")
          }
          if let loading = state.loading {
            VStack(spacing: .ryco.x3) {
              ProgressView().tint(.ryco.spinner)
              Text(loading).rycoFont(.body).foregroundStyle(.ryco.foregroundMuted)
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 64)
            .accessibilityElement(children: .combine)
          }
        }
        .padding(.horizontal, .ryco.listInset)
        .padding(.vertical, .ryco.x4)
      }
      .refreshable { await core.attempt(AutomationsRefreshCommand()) }
      .navigationTitle(state.title)
      .toolbar { toolbar(state) }
      .accessibilityIdentifier("automations.screen")
    }
  }

  @ToolbarContentBuilder private func toolbar(_ state: AutomationsListTopic.State)
    -> some ToolbarContent
  {
    ToolbarItem(placement: .topBarTrailing) {
      HStack(spacing: .ryco.x1) {
        if state.machines.count > 1 {
          RycoMachinePicker(
            state.machines.map(RycoMachine.init), selection: $environmentId,
            title: state.machinesTitle,
            allStatus: state.machinesStatus, allDetail: state.machinesDetail,
            look: .icon(.trailing)
          ) {
            router.open(ConnectionsRoute())
          }
          .accessibilityIdentifier("automations.machines")
        }
        RycoHeaderIconButton(state.newLabel, systemImage: "plus") { create(in: state.newIn) }
          .disabled(state.newIn == nil)
          .accessibilityIdentifier("automations.new")
      }
    }
  }

  private func create(in place: AutomationsPlace?) {
    guard let place else { return }
    router.open(
      ScheduleEditorRoute(
        environmentId: place.environmentId, projectId: place.projectId,
        mode: AutomationsEditorMode.new.rawValue))
  }

  private func waiting(_ state: AutomationsListTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      AutomationHeading(state.waitingTitle)
      ForEach(state.waiting, id: \.id) { AutomationWaiting(run: $0) }
    }
    .padding(.bottom, .ryco.x5)
  }
}

/// A run that waits for its answer.
struct AutomationWaiting: View {
  let run: AutomationsDueRun

  @Environment(Router.self) private var router

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      Button {
        router.open(ScheduleDetailRoute(run.reference))
      } label: {
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(run.title).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground)
          if let place = run.place {
            Text(place).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          }
          Text(run.detail).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget, alignment: .leading)
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress())
      AutomationDecision(
        reference: run.reference, proposalId: run.id, approve: run.approve,
        reject: run.reject, isEnabled: run.isEnabled)
    }
    .padding(.ryco.x4)
    .background(.ryco.card, in: .ryco(.panel))
    .accessibilityIdentifier("automations.waiting.\(run.reference.automationId)")
  }
}

/// A change the person approved and the machine could not make.
private struct AutomationFailure: View {
  let failure: AutomationsFailure

  @Environment(RycoCore.self) private var core

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      HStack(alignment: .top, spacing: .ryco.x3) {
        RycoSymbol("exclamationmark.triangle", size: 18)
          .foregroundStyle(.ryco.dangerForeground)
          .frame(width: 24, height: 24)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(failure.title).rycoFont(.body, .medium).foregroundStyle(.ryco.dangerForeground)
          if !failure.text.isEmpty {
            Text(failure.text).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .accessibilityElement(children: .combine)
      Button(failure.dismiss) { core.send(AutomationsDismissCommand(proposalId: failure.id)) }
        .buttonStyle(.rycoDecision(isPrimary: false))
    }
    .padding(.ryco.x4)
    .background(.ryco.card, in: .ryco(.panel))
    .padding(.bottom, .ryco.x5)
    .accessibilityIdentifier("automations.failed")
  }
}

/// What a machine did not run while it was off.
struct AutomationMissed: View {
  let missed: AutomationsMissed

  @Environment(RycoCore.self) private var core

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      HStack(alignment: .top, spacing: .ryco.x3) {
        RycoSymbol("moon.zzz", size: 18)
          .foregroundStyle(.ryco.warning)
          .frame(width: 24, height: 24)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(missed.title).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground)
          Text(missed.text).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .accessibilityElement(children: .combine)
      ViewThatFits(in: .horizontal) {
        HStack(spacing: .ryco.x2) { buttons }
        VStack(spacing: .ryco.x2) { buttons }
      }
    }
    .padding(.ryco.x4)
    .background(.ryco.card, in: .ryco(.panel))
    .padding(.bottom, .ryco.x5)
    .accessibilityIdentifier("automations.missed")
  }

  @ViewBuilder private var buttons: some View {
    Button(missed.dismiss) {
      core.send(AutomationsDismissMissedCommand(proposalIds: missed.proposalIds))
    }
    .buttonStyle(.rycoDecision())
    .accessibilityIdentifier("automations.missed.dismiss")
    if let run = missed.run {
      Button(run.label) {
        core.send(
          AutomationsDecideCommand(
            reference: run.reference, proposalId: run.proposalId, isApproved: true))
      }
      .buttonStyle(.rycoDecision(isPrimary: true))
      .disabled(!run.isEnabled)
      .accessibilityIdentifier("automations.missed.run")
    }
  }
}

struct AutomationHeading: View {
  private let title: String

  init(_ title: String) { self.title = title }

  var body: some View {
    Text(title)
      .rycoFont(size: 13, .medium)
      .foregroundStyle(.ryco.foregroundMuted)
      .accessibilityAddTraits(.isHeader)
      .padding(.horizontal, .ryco.x2)
  }
}

/// One automation; the rows of a project make one card between them.
private struct AutomationRowView: View {
  let entry: KeyedRow<AutomationsRow>

  @Environment(Router.self) private var router
  @Environment(\.dynamicTypeSize) private var textSize

  private var row: AutomationsRow { entry.value }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if let heading = row.heading {
        AutomationHeading(heading).padding(.top, .ryco.x1)
      }
      VStack(alignment: .leading, spacing: .ryco.x3) {
        let layout =
          textSize.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: .ryco.x2))
          : AnyLayout(HStackLayout(spacing: .ryco.x3))
        layout {
          Button {
            router.open(ScheduleDetailRoute(row.reference))
          } label: {
            words
          }
          .buttonStyle(.rycoPress())
          .accessibilityIdentifier("automations.row.\(row.reference.automationId)")
          if row.hasSwitch {
            AutomationSwitch(
              reference: row.reference, label: row.switchLabel, isOn: row.isOn,
              canSwitch: row.canSwitch
            )
            .labelsHidden()
          } else if !textSize.isAccessibilitySize {
            RycoRowChevron().accessibilityHidden(true)
          }
        }
        if let decision = row.decision {
          VStack(alignment: .leading, spacing: .ryco.x2) {
            Text(decision.title)
              .rycoFont(.footnote, .medium)
              .foregroundStyle(.ryco.foreground)
            AutomationDecision(
              reference: row.reference, proposalId: decision.proposalId,
              approve: decision.approve, reject: decision.reject, isEnabled: decision.isEnabled)
          }
        }
      }
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .background(.ryco.card, in: shape)
      .overlay(alignment: .top) {
        if !row.isFirst {
          Rectangle().fill(.ryco.borderSubtle).frame(height: 1).padding(.leading, .ryco.x4)
        }
      }
    }
    .padding(.bottom, row.isLast ? .ryco.x5 : 0)
  }

  private var shape: UnevenRoundedRectangle {
    let top = row.isFirst ? RycoRadius.panel.rawValue : 0
    let bottom = row.isLast ? RycoRadius.panel.rawValue : 0
    return UnevenRoundedRectangle(
      topLeadingRadius: top, bottomLeadingRadius: bottom, bottomTrailingRadius: bottom,
      topTrailingRadius: top, style: .continuous)
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: .ryco.x0_5) {
      Text(row.title).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground)
      Text(row.cadence).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      Text(row.next).rycoFont(.footnote).foregroundStyle(row.nextTone.color)
      if let last = row.last {
        Text(last).rycoFont(.footnote).foregroundStyle(row.lastTone.color)
      }
    }
    .multilineTextAlignment(.leading)
    .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget, alignment: .leading)
    .contentShape(.rect)
  }
}

/// On or off. It moves at once; the core puts it back when the machine says no.
struct AutomationSwitch: View {
  let reference: AutomationsReference
  let label: String
  let isOn: Bool
  let canSwitch: Bool

  @Environment(RycoCore.self) private var core
  /// Where the person put it. A machine may refuse before the core's own `isOn` was ever sent
  /// here, and then nothing else would move the switch back.
  @State private var chosen: Bool?

  var body: some View {
    Toggle(
      label,
      isOn: Binding {
        chosen ?? isOn
      } set: { wanted in
        chosen = wanted
        Task {
          await core.attempt(AutomationsSetOnCommand(reference: reference, isOn: wanted))
          chosen = nil
        }
      }
    )
    .tint(.ryco.switchActive)
    .disabled(!canSwitch || chosen != nil)
    .sensoryFeedback(.selection, trigger: chosen ?? isOn)
    .accessibilityIdentifier("automations.switch.\(reference.automationId)")
  }
}

/// The two answers to a run or a change that waits.
struct AutomationDecision: View {
  let reference: AutomationsReference
  let proposalId: String
  let approve: String
  let reject: String
  let isEnabled: Bool

  @Environment(RycoCore.self) private var core

  var body: some View {
    // One under the other where both do not fit side by side.
    ViewThatFits(in: .horizontal) {
      HStack(spacing: .ryco.x2) { buttons }
      VStack(spacing: .ryco.x2) { buttons }
    }
    .disabled(!isEnabled)
  }

  @ViewBuilder private var buttons: some View {
    Button(reject) { decide(false) }
      .buttonStyle(.rycoDecision())
      .accessibilityIdentifier("automations.reject")
    Button(approve) { decide(true) }
      .buttonStyle(.rycoDecision(isPrimary: true))
      .accessibilityIdentifier("automations.approve")
  }

  private func decide(_ isApproved: Bool) {
    core.send(
      AutomationsDecideCommand(
        reference: reference, proposalId: proposalId, isApproved: isApproved))
  }
}

extension ScheduleDetailRoute {
  init(_ reference: AutomationsReference) {
    self.init(
      environmentId: reference.environmentId, projectId: reference.projectId,
      automationId: reference.automationId)
  }
}

extension AutomationsTone {
  var color: Color {
    switch self {
    case .quiet: .ryco.foregroundMuted
    case .plain: .ryco.foreground
    case .attention: .ryco.warning
    case .danger: .ryco.dangerForeground
    }
  }
}

extension RycoMachine {
  fileprivate init(_ machine: AutomationsMachine) {
    self.init(
      id: machine.id, name: machine.label,
      kind: RycoMachineKind(rawValue: machine.kind.rawValue) ?? .desktop,
      kindName: machine.detail, tone: RycoMachineTone(machine.tone), state: machine.status)
  }
}

extension RycoMachineTone {
  fileprivate init(_ tone: AutomationsMachineTone) {
    switch tone {
    case .connected: self = .connected
    case .connecting: self = .connecting
    case .offline: self = .offline
    }
  }
}
