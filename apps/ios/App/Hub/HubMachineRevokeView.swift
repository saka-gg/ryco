import RycoDesign
import RycoRuntime
import SwiftUI

/// The machine's entry on the Hub, and the way to take it off for everybody.
struct HubMachineEnrollment: View {
  let nodeId: String
  let enrollment: HubEnrollment
  let isBusy: Bool
  let revoke: (HubRevokeQuestion) -> Void

  var body: some View {
    MachineGroup(title: enrollment.title, footer: enrollment.detail) {
      HStack(spacing: .ryco.x3) {
        VStack(alignment: .leading, spacing: 2) {
          Text(enrollment.idLabel).rycoFont(size: 15.5).foregroundStyle(.ryco.foreground)
          Text(nodeId)
            .font(.system(.footnote, design: .monospaced))
            .foregroundStyle(.ryco.foregroundMuted)
          Text(enrollment.platform).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        Button {
          copyText(nodeId)
        } label: {
          RycoSymbol("doc.on.doc", size: 16)
            .foregroundStyle(.ryco.foregroundMuted)
            .frame(width: 44, height: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.rycoPress)
        .accessibilityLabel(enrollment.copyLabel)
        .accessibilityIdentifier("machine.hub.copy")
      }
      .padding(.leading, .ryco.x4)
      .padding(.trailing, .ryco.x2)
      .padding(.vertical, .ryco.x2)
      Button {
        if let question = enrollment.question { revoke(question) }
      } label: {
        Text(enrollment.revokeLabel)
          .rycoFont(size: 15.5)
          .multilineTextAlignment(.center)
          .foregroundStyle(.ryco.dangerForeground)
          .frame(maxWidth: .infinity, minHeight: 48)
          .contentShape(.rect)
          .opacity(enrollment.question == nil || isBusy ? 0.4 : 1)
      }
      .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
      .disabled(enrollment.question == nil || isBusy)
      .accessibilityIdentifier("machine.hub.revoke")
    }
  }
}

/// The machine a person is about to revoke, as the page described it when they asked.
struct HubMachineRevocation: Identifiable {
  let nodeId: String
  let environmentId: String
  let question: HubRevokeQuestion

  var id: String { nodeId }
}

/// Asks before a machine is taken off the Hub, and says how it went. It cannot be closed while the
/// Hub is asked: that would hide the answer to something that cannot be undone.
struct HubMachineRevokeView: View {
  let revocation: HubMachineRevocation
  /// Closes the page of the machine that is gone.
  let onRevoked: () -> Void

  @Environment(RycoCore.self) private var core
  @Environment(\.dismiss) private var dismiss
  @State private var phase = Phase.asking

  private enum Phase: Equatable {
    case asking, pending
    /// Nothing was changed.
    case failed(String)
    /// Asking again cannot help.
    case settled(String)
    case revoked(String)
  }

  private var question: HubRevokeQuestion { revocation.question }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x4) {
        if case .revoked(let notice) = phase {
          Text(notice)
            .rycoFont(.body, leading: .relaxed)
            .foregroundStyle(.ryco.foreground)
            .accessibilityIdentifier("machine.revoke.notice")
          Button(question.doneLabel) { close() }
            .buttonStyle(.rycoPrimary(.large))
            .accessibilityIdentifier("machine.revoke.done")
        } else {
          asking
        }
      }
      .padding(.ryco.pageInset)
    }
    .navigationTitle(question.title)
    .toolbar {
      ToolbarItem(placement: .cancellationAction) {
        if !isSettled && !isRevoked {
          Button { dismiss() } label: { RycoBarLabel(question.cancelLabel) }
            .disabled(phase == .pending)
            .accessibilityIdentifier("machine.revoke.cancel")
        }
      }
    }
    .presentationDetents([.large])
    .interactiveDismissDisabled(phase == .pending || isRevoked)
  }

  @ViewBuilder private var asking: some View {
    Text(question.subjectPrompt)
      .rycoFont(.footnote, leading: .relaxed)
      .foregroundStyle(.ryco.foregroundMuted)
    VStack(spacing: 0) {
      ForEach(question.facts, id: \.label) { fact in
        VStack(alignment: .leading, spacing: 2) {
          Text(fact.label).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
          Text(fact.value)
            .font(.system(.subheadline, design: fact.isIdentifier ? .monospaced : .default))
            .foregroundStyle(.ryco.foreground)
            .textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .ryco.x4)
        .padding(.vertical, .ryco.x3)
        .overlay(alignment: .top) {
          if fact.label != question.facts.first?.label { MachineDivider(inset: 16) }
        }
        .accessibilityElement(children: .combine)
      }
    }
    .background(.ryco.card)
    .clipShape(.ryco(.card))
    VStack(alignment: .leading, spacing: .ryco.x2_5) {
      ForEach(question.consequences, id: \.self) { text in
        HStack(alignment: .firstTextBaseline, spacing: .ryco.x2_5) {
          Text("•").accessibilityHidden(true)
          Text(text).frame(maxWidth: .infinity, alignment: .leading)
        }
      }
    }
    .rycoFont(.footnote, leading: .relaxed)
    .foregroundStyle(.ryco.foregroundMuted)
    if let problem {
      RycoErrorBanner(problem).accessibilityIdentifier("machine.revoke.error")
    }
    if isSettled {
      Button(question.dismissLabel) { dismiss() }
        .buttonStyle(.rycoPrimary(.large))
        .accessibilityIdentifier("machine.revoke.dismiss")
    } else {
      Button(
        phase == .pending ? question.pendingLabel : question.confirmLabel, role: .destructive,
        action: revoke
      )
      .buttonStyle(.rycoPrimary(.large))
      .disabled(phase == .pending)
      .accessibilityIdentifier("machine.revoke.confirm")
    }
  }

  private var problem: String? {
    switch phase {
    case .failed(let message), .settled(let message): message
    default: nil
    }
  }

  private var isSettled: Bool { if case .settled = phase { true } else { false } }
  private var isRevoked: Bool { if case .revoked = phase { true } else { false } }

  private func close() {
    dismiss()
    onRevoked()
  }

  private func revoke() {
    guard phase != .pending else { return }
    phase = .pending
    Task {
      do throws(CommandError<HubRevokeMachineCommand.Failure>) {
        let answer = try await core.run(
          HubRevokeMachineCommand(
            nodeId: revocation.nodeId, environmentId: revocation.environmentId))
        phase = .revoked(answer.notice)
      } catch {
        phase =
          switch error {
          case .failed(.failed, let message): .failed(message)
          case .failed(_, let message): .settled(message)
          // The request may have left before the core stopped.
          case .cancelled, .notRunning, .unexpected: .settled(question.unanswered)
          }
      }
    }
  }
}
