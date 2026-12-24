import RycoDesign
import RycoRuntime
import SwiftUI

/// The Hub's machines, above the ones this phone paired with directly.
struct HubSection: View {
  var body: some View {
    TopicReader(HubMachinesTopic()) { store, state in
      HubSectionContent(store: store, state: state)
    }
  }
}

private struct HubSectionContent: View {
  let store: TopicStore<HubMachinesTopic>
  let state: HubMachinesTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: .ryco.x3) {
        Text(state.title)
          .rycoFont(.footnote, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
          .accessibilityAddTraits(.isHeader)
          .frame(maxWidth: .infinity, alignment: .leading)
        if let status = state.status {
          RycoStatusPill(status)
            .accessibilityLabel(status.text)
            .accessibilityIdentifier("hub.status")
        }
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, 26)
      .padding(.bottom, .ryco.x2)
      MachineList(rows: store.lists.rows.rows.map(\.value), id: \.id) { row in
        SettingsMachineRoute(environmentId: row.environmentId, nodeId: row.id)
      } machine: {
        ConnectionMachineRow($0)
      }
      if let empty = state.empty { emptyState(empty) }
      if state.canLeave || state.canRefresh || state.canRetry {
        HStack(spacing: .ryco.x2) {
          if state.canLeave {
            Button("All nodes") { core.send(HubLeaveMachineCommand()) }
              .accessibilityIdentifier("hub.leave")
          }
          if state.canRefresh {
            Button("Refresh") { core.send(HubRefreshMachinesCommand()) }
              .accessibilityIdentifier("hub.refresh")
          }
          if state.canRetry {
            Button("Retry") { core.send(HubRetryMachineCommand()) }
              .accessibilityIdentifier("hub.retry")
          }
        }
        .buttonStyle(HubPillStyle())
        .padding(.horizontal, .ryco.listInset)
        .padding(.top, .ryco.x3)
      }
    }
  }

  @ViewBuilder private func emptyState(_ empty: HubNotice) -> some View {
    Group {
      switch state.phase {
      case .signedOut:
        RycoEmptyState(
          empty.title, detail: empty.message, variant: .plain, actionTitle: "Continue in browser"
        ) { router.open(AccessRoute()) }
      case .unreachable:
        RycoEmptyState(
          empty.title, detail: empty.message, variant: .plain, actionTitle: "Try again"
        ) { core.send(HubRetrySessionCommand()) }
      case .starting, .unavailable, .busy, .ready:
        RycoEmptyState(empty.title, detail: empty.message, variant: .plain)
      }
    }
    .accessibilityIdentifier("hub.empty")
  }
}

private struct HubPillStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .rycoFont(.label, .bold)
      .foregroundStyle(.ryco.foreground)
      .padding(.horizontal, .ryco.x3_5)
      .frame(minHeight: 44)
      .rycoSurface(.clear, border: .ryco.border, in: .capsule)
      .contentShape(.capsule)
      .opacity(configuration.isPressed ? 0.7 : 1)
  }
}
