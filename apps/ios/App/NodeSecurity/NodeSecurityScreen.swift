import RycoDesign
import RycoRuntime
import SwiftUI

/// What protects the connection to a Hub machine, and what to do when something is wrong.
/// The order of the sections is part of it: docs/relay-e2ee-protocol.md, 13.2.1.
struct NodeSecurityScreen: View {
  let nodeId: String
  let environmentId: String

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var runner = CommandRunner()
  @State private var question: ConnectionConfirmation?
  /// Apart from the question, which is gone by the time its answer arrives.
  @State private var asked: HubSecurityDecision?

  var body: some View {
    TopicReader(HubSecurityTopic(nodeId: nodeId, environmentId: environmentId)) { store, state in
      if state.loading {
        ProgressView().tint(.ryco.spinner)
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: .ryco.x4) {
            if let unavailable = state.unavailable {
              Text(unavailable)
                .rycoFont(.footnote, leading: .relaxed)
                .foregroundStyle(.ryco.foregroundMuted)
                .accessibilityIdentifier("security.unavailable")
            } else {
              sections(state)
              diagnostics(store.lists.diagnostics.rows.map(\.value), state.diagnosticsCaption)
            }
          }
          .padding(.horizontal, .ryco.pageInset)
          .padding(.top, .ryco.x3)
          .padding(.bottom, .ryco.x10)
        }
      }
    }
    .modifier(ConfirmationQuestion(question: $question) { if let asked { send(asked) } })
  }

  @ViewBuilder private func sections(_ state: HubSecurityTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      Text("Machine").rycoFont(.label, .medium).foregroundStyle(.ryco.foregroundMuted)
      Text(state.machineLabel).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foreground)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .rycoSurface(.ryco.card, border: .ryco.border)
    .accessibilityElement(children: .combine)
    ChannelCard(channel: state.channel)
    if let situation = state.situation {
      RycoWarningCard(situation.message, title: situation.title)
        .accessibilityIdentifier("security.situation")
    }
    if let warning = state.unverifiedHub {
      let verify = state.actions.first { $0.id == .verify }
      RycoWarningCard(warning.message, title: warning.title, actionTitle: verify?.label) {
        if let verify { run(verify) }
      }
      .accessibilityIdentifier("security.unverified-hub")
    }
    if let error = runner.error {
      RycoErrorBanner(error).accessibilityIdentifier("security.error")
    }
    VStack(spacing: .ryco.x3) {
      // The warning has its own button for it.
      ForEach(state.actions.filter { state.unverifiedHub == nil || $0.id != .verify }, id: \.id) {
        action in
        Button(action.label, role: action.destructive ? .destructive : nil) { run(action) }
          .buttonStyle(.rycoDecision(isPrimary: action.id == .verify && state.situation != nil))
          .disabled(runner.isBusy)
          .accessibilityIdentifier("security.\(action.id.rawValue)")
      }
    }
  }

  @ViewBuilder
  private func diagnostics(_ rows: [HubDiagnostic], _ caption: String) -> some View {
    if !rows.isEmpty {
      VStack(alignment: .leading, spacing: .ryco.x2_5) {
        Text("On this device")
          .rycoFont(.footnote, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
          .accessibilityAddTraits(.isHeader)
        VStack(spacing: 0) {
          ForEach(rows, id: \.id) { row in
            HStack(alignment: .firstTextBaseline, spacing: .ryco.x3) {
              Text(row.label)
                .rycoFont(.footnote, leading: .relaxed)
                .foregroundStyle(.ryco.foregroundMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
              if row.count > 1 {
                Text("\(row.count) attempts")
                  .rycoFont(.label)
                  .foregroundStyle(.ryco.foregroundTertiary)
              }
            }
            .padding(.horizontal, .ryco.x4)
            .padding(.vertical, .ryco.x3)
            .overlay(alignment: .top) { if row.id != rows.first?.id { MachineDivider(inset: 0) } }
          }
        }
        .rycoSurface(.ryco.card, border: .ryco.border)
        Text(caption)
          .rycoFont(.label, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
      }
      .padding(.top, .ryco.x4)
    }
  }

  private func run(_ action: HubSecurityAction) {
    guard let decision = HubSecurityDecision(rawValue: action.id.rawValue) else {
      router.open(SettingsNodeVerificationRoute(environmentId: environmentId, nodeId: nodeId))
      return
    }
    if let confirm = action.confirm {
      asked = decision
      question = .init(confirm)
    } else {
      send(decision)
    }
  }

  private func send(_ decision: HubSecurityDecision) {
    runner.run(
      HubRunSecurityActionCommand(
        nodeId: nodeId, environmentId: environmentId, action: decision), on: core)
  }
}

/// Drawn as good only where the core says that nobody else can read the connection.
private struct ChannelCard: View {
  let channel: HubChannel

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      HStack(spacing: .ryco.x2_5) {
        RycoSymbol(channel.symbol, size: 18)
          .foregroundStyle(channel.encrypted ? .ryco.success : .ryco.iconMuted)
        Text(channel.label)
          .rycoFont(.body, .bold)
          .foregroundStyle(channel.encrypted ? .ryco.success : .ryco.foreground)
          .accessibilityIdentifier("security.channel")
      }
      Text(channel.message)
        .rycoFont(.footnote, leading: .relaxed)
        .foregroundStyle(.ryco.foregroundMuted)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .rycoCard()
  }
}
