import RycoDesign
import RycoRuntime
import SwiftUI

/// The Usage tab: subscription limits, what the providers recorded, and work in Ryco.
struct UsageScreen: View {
  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(Stage.self) private var stage

  var body: some View {
    TopicReader(UsageScreenTopic()) { usage, state in
      UsagePage(usage: usage, state: state)
        .toolbar { UsageToolbar(state: state) }
    }
    .onChange(of: isInFront, initial: true) { _, isInFront in
      core.keep(UsageSetFocusedCommand(focused: isInFront))
    }
    .onChange(of: stage.linksOpened, initial: true) {
      guard let link = stage.takeLink() else { return }
      core.send(UsageOpenLinkCommand(tab: link["tab"]))
    }
  }

  private var isInFront: Bool { router.top === stage && stage.path.isEmpty }
}

private struct UsageToolbar: ToolbarContent {
  let state: UsageScreenTopic.State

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
  }

  private var machinePicker: some View {
    RycoMachinePicker(
      state.machines.map(RycoMachine.init),
      selection: Binding {
        state.selectedMachineId
      } set: {
        core.send(UsageSelectMachineCommand(machineId: $0))
      }, title: state.machinesTitle, allowsAll: state.allowsAllMachines,
      allStatus: state.machinesStatus, allDetail: state.machinesDetail
    ) {
      router.open(ConnectionsRoute())
    }
    .accessibilityIdentifier("usage.machines")
  }
}

private struct UsagePage: View {
  let usage: TopicStore<UsageScreenTopic>
  let state: UsageScreenTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(Stage.self) private var stage
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var position = ScrollPosition(edge: .top)
  @State private var isTitleCollapsed = false

  var body: some View {
    ScrollView {
      VStack(spacing: 0) {
        RycoLargeTitle("Usage")
        updating
        VStack(spacing: .ryco.x5) {
          RycoSegmentedControl(
            state.views.map { RycoChoice($0.label, value: $0.id) },
            selection: Binding {
              state.view
            } set: {
              core.send(UsageSelectViewCommand(view: $0))
            }
          )
          .accessibilityIdentifier("usage.views")
          VStack(spacing: .ryco.x5) {
            if !state.ranges.isEmpty { ranges }
            content
          }
          .rycoReveal()
          .id(state.view)
        }
        .padding(.horizontal, .ryco.listInset)
      }
      .padding(.bottom, .ryco.x10)
    }
    .scrollPosition($position)
    .onScrollGeometryChange(for: Bool.self) {
      $0.contentOffset.y + $0.contentInsets.top > RycoLargeTitle.collapseOffset
    } action: { _, isCollapsed in
      isTitleCollapsed = isCollapsed
    }
    .navigationTitle(isTitleCollapsed ? "Usage" : "")
    .refreshable { await core.attempt(UsageRefreshCommand()) }
    .onChange(of: stage.scrollsToTop) {
      withAnimation(RycoMotion.resize.animation(reduceMotion: reduceMotion)) {
        position.scrollTo(edge: .top)
      }
    }
    // A link's view starts at its top, wherever the last one was left.
    .onChange(of: stage.linksOpened) { position.scrollTo(edge: .top) }
    .accessibilityIdentifier("usage.screen")
  }

  /// Its room stays, so that nothing moves when it comes and goes.
  private var updating: some View {
    HStack(spacing: .ryco.x1_5) {
      if let label = state.updating {
        ProgressView().controlSize(.small).tint(.ryco.spinner)
        Text(label)
          .rycoFont(.caption)
          .foregroundStyle(.ryco.foregroundMuted)
      }
    }
    .opacity(state.updating == nil ? 0 : 1)
    .animation(Self.fade(delayed: state.updating != nil), value: state.updating)
    .frame(maxWidth: .infinity, minHeight: 20, alignment: .leading)
    .padding(.horizontal, .ryco.listInset)
  }

  /// A quick refresh never flashes: what says so waits this long.
  private static func fade(delayed: Bool) -> Animation {
    .easeInOut(duration: 0.15).delay(delayed ? 0.15 : 0)
  }

  private var ranges: some View {
    UsageSwitch(
      state.rangesLabel,
      choices: state.ranges.map {
        RycoChoice($0.label, value: $0.id, accessibilityLabel: $0.accessibilityLabel)
      },
      selection: Binding {
        state.range
      } set: {
        core.send(UsageSelectRangeCommand(range: $0))
      }, fills: true
    )
    .accessibilityIdentifier("usage.ranges")
  }

  @ViewBuilder private var content: some View {
    switch state.content {
    case .loading(let loading):
      VStack(spacing: .ryco.x3) {
        ProgressView().tint(.ryco.spinner)
        Text(loading.label)
          .rycoFont(.body)
          .foregroundStyle(.ryco.foregroundMuted)
          .multilineTextAlignment(.center)
      }
      .padding(.vertical, 64)
      .accessibilityElement(children: .combine)
    case .message(let message):
      RycoEmptyState(
        message.title, detail: message.detail, variant: .plain, actionTitle: message.retryLabel
      ) {
        core.send(UsageRefreshCommand())
      }
      .accessibilityIdentifier("usage.message")
    case .limits(let limits): answered { UsageLimitsView(limits: limits) }
    case .usage(let recorded):
      answered { UsageRecordedView(usage: recorded, days: usage.lists.usageDays.rows.map(\.value)) }
    case .activity(let work):
      answered { UsageWorkView(work: work, days: usage.lists.workDays.rows.map(\.value)) }
    }
  }

  /// The last numbers stay while machines answer again, dimmed.
  private func answered(@ViewBuilder _ content: () -> some View) -> some View {
    VStack(spacing: .ryco.x5) {
      ForEach(state.notices, id: \.id) { UsageMachineNotice(notice: $0) }
      content()
    }
    .opacity(state.isRefreshing ? 0.5 : 1)
    .animation(Self.fade(delayed: state.isRefreshing), value: state.isRefreshing)
  }
}

/// A machine that could not answer, beside what the others did.
private struct UsageMachineNotice: View {
  let notice: UsageNotice

  var body: some View {
    HStack(alignment: .top, spacing: .ryco.x3) {
      RycoSymbol("exclamationmark.triangle", size: 15)
        .foregroundStyle(.ryco.iconMuted)
        .padding(.top, .ryco.x0_5)
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(notice.title)
          .rycoFont(.footnote, .medium)
          .foregroundStyle(.ryco.foreground)
        UsageNote(notice.text)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .rycoSurface(.ryco.card, border: .ryco.border)
    .accessibilityElement(children: .combine)
  }
}

extension RycoMachine where ID == String {
  fileprivate init(_ machine: UsageMachine) {
    self.init(
      id: machine.id, name: machine.label,
      // Both carry the names of the contract, which `ChatsTests` checks.
      kind: RycoMachineKind(rawValue: machine.kind.rawValue) ?? .desktop,
      tone: RycoMachineTone(machine.tone), status: machine.status, detail: machine.detail)
  }
}

extension RycoMachineTone {
  fileprivate init(_ tone: UsageMachineTone) {
    switch tone {
    case .connected: self = .connected
    case .connecting: self = .connecting
    case .offline: self = .offline
    }
  }
}
