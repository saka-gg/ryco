import RycoDesign
import RycoRuntime
import SwiftUI

/// The Hub's machines whose chats are missing below, and the way to verify each.
struct NeedsVerificationCard: View {
  let waiting: ChatsNeedsVerification

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  /// The machine that is being connected for its security page.
  @State private var opening: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(waiting.title)
        .rycoCapsLabel()
        .accessibilityAddTraits(.isHeader)
        .padding(.horizontal, .ryco.x4)
        .padding(.top, .ryco.x3)
        .padding(.bottom, .ryco.x2)
      ForEach(waiting.machines, id: \.nodeId) { machine in
        Button {
          open(machine)
        } label: {
          row(machine)
        }
        .buttonStyle(.rycoPress(opacity: 0.7))
        .disabled(opening != nil)
        .overlay(alignment: .top) {
          if machine != waiting.machines.first {
            Rectangle().fill(.ryco.warningBorder).frame(height: 1)
          }
        }
        .accessibilityLabel(machine.accessibilityLabel)
        .accessibilityValue([machine.detail, machine.warning ?? ""].joined(separator: " "))
        .accessibilityIdentifier("chats.verify.\(machine.environmentId)")
      }
    }
    .rycoSurface(.ryco.warningBg, border: .ryco.warningBorder)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
  }

  private func row(_ machine: ChatsUnverifiedMachine) -> some View {
    HStack(spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(machine.label)
          .rycoFont(.footnote, .bold)
          .foregroundStyle(.ryco.foreground)
          .lineLimit(1)
        Text(machine.detail)
          .rycoFont(.label)
          .foregroundStyle(.ryco.foregroundMuted)
          .lineLimit(1)
        if let warning = machine.warning {
          Text(warning)
            .rycoFont(.label)
            .foregroundStyle(.ryco.warning)
            .padding(.top, .ryco.x0_5)
        }
      }
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      if opening == machine.nodeId {
        ProgressView().controlSize(.small).tint(.ryco.spinner)
      } else {
        RycoSymbol("chevron.right", size: 14).foregroundStyle(.ryco.iconMuted)
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .frame(minHeight: 56)
    .contentShape(.rect)
  }

  /// Its security page describes the connection to it, so that comes first. Where there can be
  /// none, the machine's own page says why.
  private func open(_ machine: ChatsUnverifiedMachine) {
    let (nodeId, environmentId) = (machine.nodeId, machine.environmentId)
    let stage = router.top
    opening = nodeId
    Task {
      defer { opening = nil }
      let isConnecting =
        await core.attempt(
          HubPrepareSecurityCommand(nodeId: nodeId, environmentId: environmentId),
          orSay: waiting.failureTitle, failureIsShown: true) != nil
      // The person may have gone elsewhere meanwhile.
      guard router.top === stage, stage.path.isEmpty else { return }
      if isConnecting {
        router.open(SettingsNodeSecurityRoute(environmentId: environmentId, nodeId: nodeId))
      } else {
        router.open(SettingsMachineRoute(environmentId: environmentId, nodeId: nodeId))
      }
    }
  }
}
