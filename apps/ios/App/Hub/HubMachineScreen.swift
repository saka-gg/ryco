import RycoDesign
import RycoRuntime
import SwiftUI

/// The page of a machine on the Hub.
struct HubMachineScreen: View {
  let nodeId: String
  let environmentId: String

  @Environment(Router.self) private var router
  /// Kept here, not on the page: a revoked machine loses its page before the Hub's answer is read.
  @State private var revoking: HubMachineRevocation?

  var body: some View {
    TopicReader(HubMachineTopic(nodeId: nodeId, environmentId: environmentId)) { _, state in
      ZStack {
        if let page = state.page {
          HubMachinePageView(
            nodeId: nodeId, environmentId: environmentId, page: page,
            iconChoices: state.iconChoices.map { .init($0) },
            revoke: {
              revoking = .init(nodeId: nodeId, environmentId: environmentId, question: $0)
            })
        } else if state.loading {
          ProgressView().tint(.ryco.spinner)
        } else {
          MachineMissing(detail: "Your Hub does not list this machine.")
        }
      }
      .sheet(item: $revoking) { revocation in
        NavigationStack {
          HubMachineRevokeView(revocation: revocation) { router.close(.settingsMachine) }
            .navigationBarTitleDisplayMode(.inline)
            .screenBackground()
        }
      }
    }
  }
}

/// The page of the Hub machine a link names by its environment alone.
struct HubMachineLookup: View {
  let environmentId: String

  /// The machine shown last: its screen stays when the Hub stops listing it, to say so.
  @State private var shown: String?

  var body: some View {
    TopicReader(HubMachinesTopic()) { machines, state in
      let row = machines.lists.rows.rows.first { $0.value.environmentId == environmentId }
      if let nodeId = row?.value.id ?? shown {
        HubMachineScreen(nodeId: nodeId, environmentId: environmentId)
          .onChange(of: nodeId, initial: true) { shown = nodeId }
      } else if state.loading {
        ProgressView().tint(.ryco.spinner)
      } else {
        MachineMissing(
          detail: "This phone is not paired with this machine, and your Hub does not list it.")
      }
    }
  }
}

struct MachineMissing: View {
  let detail: String

  var body: some View {
    RycoEmptyState("Machine not found", detail: detail, variant: .plain)
      .frame(maxHeight: .infinity)
      .accessibilityIdentifier("machine.missing")
  }
}

private struct HubMachinePageView: View {
  let nodeId: String
  let environmentId: String
  let page: HubMachinePage
  let iconChoices: [ConnectionIconChoice]
  let revoke: (HubRevokeQuestion) -> Void

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var runner = CommandRunner()

  var body: some View {
    MachinePageView(
      environmentId: environmentId, page: .init(page), iconChoices: iconChoices, runner: runner,
      blocker: page.blocker?.message,
      renaming: "The new name shows for everyone who can reach this machine.",
      run: run,
      rename: { name in
        await core.problem(
          running: HubRenameMachineCommand(
            nodeId: nodeId, environmentId: environmentId, label: name))
      },
      setIcon: { kind in
        await core.problem(
          running: HubSetMachineIconCommand(
            nodeId: nodeId, environmentId: environmentId, kind: kind.map { .init($0) }))
      }
    ) {
      MachineGroup(title: "Access") {
        MachinePageRow(title: "Node security", action: openSecurity)
          .disabled(!page.securityEnabled)
          .accessibilityIdentifier("machine.security")
      }
    } end: {
      HubMachineEnrollment(
        nodeId: nodeId, enrollment: page.enrollment, isBusy: runner.isBusy, revoke: revoke)
    }
  }

  private func run(_ action: ConnectionMachineActionId) {
    let action = HubMachineActionId(action)
    runner.run(
      HubRunMachineActionCommand(nodeId: nodeId, environmentId: environmentId, action: action),
      on: core
    ) {
      // It connected the machine for the page that verifies it.
      if action == .verify, router.top.path.last?.name == .settingsMachine { openSecurity() }
    }
  }

  private func openSecurity() {
    router.open(SettingsNodeSecurityRoute(environmentId: environmentId, nodeId: nodeId))
  }
}
