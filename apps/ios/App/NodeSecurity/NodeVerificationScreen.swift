import RycoDesign
import RycoRuntime
import SwiftUI

/// Verifies one Hub machine: with the code it shows after approving this phone, or by comparing
/// the safety number. The machine stays connected for it while this is open.
struct NodeVerificationScreen: View {
  let nodeId: String
  let environmentId: String

  var body: some View {
    TopicReader(HubVerificationTopic(nodeId: nodeId, environmentId: environmentId)) { _, state in
      if state.loading {
        ProgressView().tint(.ryco.spinner)
      } else {
        VerificationContent(nodeId: nodeId, environmentId: environmentId, state: state)
      }
    }
    // A sheet pulled down by accident would end it.
    .interactiveDismissDisabled()
  }
}

private struct VerificationContent: View {
  let nodeId: String
  let environmentId: String
  let state: HubVerificationTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var runner = CommandRunner()
  @State private var isScanning = false
  /// Whether what runs is the check of a scanned code.
  @State private var isApproving = false

  private var isBusy: Bool { state.busy || runner.isBusy }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x4) {
        if let unavailable = state.unavailable {
          Text(unavailable)
            .rycoFont(.footnote, leading: .relaxed)
            .foregroundStyle(.ryco.dangerForeground)
            .accessibilityIdentifier("verification.unavailable")
        } else {
          header
          if let approval = state.approval { approvalCard(approval) }
          if !state.identities.isEmpty { identities }
          if let fingerprint = state.fingerprint {
            FingerprintField(entry: fingerprint) { text in
              // What is wrong with the text is in the topic. This fails when the step is over.
              core.send(
                HubEnterFingerprintCommand(
                  nodeId: nodeId, environmentId: environmentId, fingerprint: text),
                orSay: "The fingerprint was not taken")
            }
          }
          if let number = state.safetyNumber {
            safetyNumber(number)
            if let comparison = state.comparison {
              RycoAffirmation(comparison.affirmation, isOn: acknowledged(comparison, of: number))
                .disabled(isBusy)
                .accessibilityIdentifier("verification.affirm")
            }
          }
          if let error = state.error ?? runner.error {
            RycoErrorBanner(error).accessibilityIdentifier("verification.error")
          }
          buttons
          ForEach(state.notes, id: \.self) { note in
            Text(note)
              .rycoFont(.label, leading: .relaxed)
              .foregroundStyle(.ryco.foregroundMuted)
          }
        }
        Button("Close", action: close)
          .buttonStyle(.rycoDecision())
          .accessibilityIdentifier("verification.close")
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, .ryco.x4)
      .padding(.bottom, .ryco.x10)
    }
    .scrollDismissesKeyboard(.interactively)
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      Text(state.title)
        .rycoFont(.title, .bold)
        .foregroundStyle(.ryco.foreground)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("verification.title")
      if let label = state.machineLabel {
        Text(label).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      }
      Text(state.message)
        .rycoFont(.footnote, leading: .relaxed)
        .foregroundStyle(tone)
        .padding(.top, .ryco.x2)
        .accessibilityIdentifier("verification.message")
    }
  }

  private var tone: Color {
    switch state.messageTone {
    case .neutral: .ryco.foreground
    case .success: .ryco.success
    case .warning: .ryco.warning
    }
  }

  private func approvalCard(_ approval: HubApproval) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        Text(approval.title).rycoFont(.body, .bold).foregroundStyle(.ryco.foreground)
        Text(approval.detail)
          .rycoFont(.label, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
      }
      if let request = approval.requestLabel {
        Button(isBusy ? "Requesting…" : request) {
          runner.run(
            HubRequestApprovalCommand(nodeId: nodeId, environmentId: environmentId), on: core)
        }
        .buttonStyle(.rycoDecision())
        .disabled(isBusy)
        .accessibilityIdentifier("verification.request")
      }
      CodeScanner(
        id: "verification", isScanning: $isScanning,
        noCamera: "The camera is not available. Compare the safety number instead.",
        scanned: approve
      ) { open in
        Button(
          isBusy && isApproving && approval.canScan ? "Verifying…" : approval.scanLabel,
          action: open
        )
        .buttonStyle(.rycoDecision(isPrimary: true))
        .disabled(isBusy || !approval.canScan)
        .accessibilityIdentifier("verification.scan")
      }
    }
    .rycoCard()
  }

  private func safetyNumber(_ number: HubSafetyNumber) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      RycoCodeGroups(number.groups).accessibilityIdentifier("verification.number")
      HStack(spacing: .ryco.x2_5) {
        RycoCopyButton(
          "Copy safety number", text: number.value, appearance: .bordered,
          to: { UIPasteboard.general.putPrivately($0) })
        Text(number.caption)
          .rycoFont(.label, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
  }

  /// The one verified before beside the one presented now.
  private var identities: some View {
    HStack(alignment: .top, spacing: .ryco.x3) {
      ForEach(state.identities, id: \.title) { identity in
        VStack(alignment: .leading, spacing: .ryco.x2) {
          Text(identity.title).rycoCapsLabel()
          Text(identity.fingerprint).rycoMono(.caption).foregroundStyle(.ryco.foreground)
            .textSelection(.enabled)
          Text(identity.safetyNumber).rycoMono(.caption).foregroundStyle(.ryco.foregroundMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .rycoCard(padding: .ryco.x3)
      }
    }
  }

  @ViewBuilder private var buttons: some View {
    if let confirm = state.confirmLabel {
      Button(confirm) {
        runner.run(
          HubConfirmVerificationCommand(nodeId: nodeId, environmentId: environmentId), on: core,
          then: finish)
      }
      .buttonStyle(.rycoDecision(isPrimary: true))
      .disabled(isBusy)
      .accessibilityIdentifier("verification.confirm")
    }
    if let cancel = state.cancelRequestLabel {
      Button(cancel) {
        isApproving = false
        runner.run(
          HubCancelApprovalRequestCommand(nodeId: nodeId, environmentId: environmentId), on: core)
      }
      .buttonStyle(.rycoDecision())
      .disabled(isBusy)
      .accessibilityIdentifier("verification.cancel-request")
    }
    if let label = state.switchPathLabel {
      Button(label) {
        isScanning = false
        runner.run(
          HubChooseVerificationPathCommand(
            nodeId: nodeId, environmentId: environmentId,
            path: state.path == .approval ? .recovery : .approval), on: core)
      }
      .buttonStyle(.rycoDecision())
      .disabled(isBusy)
      .accessibilityIdentifier("verification.switch-path")
    }
  }

  /// The answer names the number drawn beside it: the core may know a newer one by now, and
  /// refuses the answer then.
  private func acknowledged(
    _ comparison: HubComparison, of number: HubSafetyNumber
  ) -> Binding<Bool> {
    Binding {
      comparison.acknowledged
    } set: { isOn in
      runner.run(
        HubAcknowledgeComparisonCommand(
          nodeId: nodeId, environmentId: environmentId, safetyNumber: number.value,
          acknowledged: isOn), on: core)
    }
  }

  private func approve(_ code: String) {
    isApproving = true
    runner.run(
      HubApproveWithCodeCommand(nodeId: nodeId, environmentId: environmentId, code: code),
      on: core, then: finish)
  }

  private func finish() {
    router.close(.settingsNodeVerification)
  }

  /// Said to the core only here: a view that merely goes away decided nothing.
  private func close() {
    core.send(
      HubDismissVerificationCommand(nodeId: nodeId, environmentId: environmentId),
      orSay: "Not closed on the machine's side")
    router.close(.settingsNodeVerification)
  }
}

/// Keeps what is typed itself: the core's answer to one letter must not undo the next.
private struct FingerprintField: View {
  let entry: HubFingerprintEntry
  let changed: (String) -> Void

  @State private var text: String
  /// The padding around the text is part of the field, also for a finger.
  @FocusState private var isFocused: Bool

  init(entry: HubFingerprintEntry, changed: @escaping (String) -> Void) {
    self.entry = entry
    self.changed = changed
    _text = State(initialValue: entry.value)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      TextField(
        "Node enrollment fingerprint", text: $text,
        prompt: Text(entry.placeholder).foregroundStyle(.ryco.placeholder), axis: .vertical
      )
      .textFieldStyle(.plain)
      .rycoMono(.footnote)
      .foregroundStyle(.ryco.foreground)
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .frame(minHeight: 44)
      .background { Color.clear.contentShape(.rect).onTapGesture { isFocused = true } }
      .rycoSurface(.ryco.card, border: .ryco.border)
      .focused($isFocused)
      .accessibilityIdentifier("verification.fingerprint")
      if let error = entry.error {
        Text(error)
          .rycoFont(.label, leading: .relaxed)
          .foregroundStyle(.ryco.dangerForeground)
          .accessibilityIdentifier("verification.fingerprint-error")
      }
    }
    .onChange(of: text) { changed(text) }
  }
}
