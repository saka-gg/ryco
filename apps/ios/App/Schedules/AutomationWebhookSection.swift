import RycoDesign
import RycoPlatform
import RycoRuntime
import SwiftUI

/// How an automation's webhook is called, and the secret that calls are signed with.
struct AutomationWebhookSection: View {
  let reference: AutomationsReference

  @Environment(RycoCore.self) private var core

  var body: some View {
    TopicReader(
      AutomationsWebhookTopic(
        environmentId: reference.environmentId, projectId: reference.projectId,
        automationId: reference.automationId)
    ) { _, state in
      RycoListSection(state.title, footer: state.webhook?.note) {
        if let notice = state.notice {
          Text(notice)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.ryco.x4)
            .accessibilityIdentifier("automation.webhook.notice")
        }
        if let failure = state.failure {
          VStack(alignment: .leading, spacing: .ryco.x2) {
            Text(failure.text).rycoFont(.footnote).foregroundStyle(.ryco.dangerForeground)
            Button(failure.retry) { core.send(AutomationsReadWebhookCommand(reference: reference)) }
              .buttonStyle(.rycoRowAction)
              .accessibilityIdentifier("automation.webhook.retry")
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.ryco.x4)
        }
        if let webhook = state.webhook {
          ForEach(webhook.addresses, id: \.id) { AutomationWebhookAddress(address: $0) }
          AutomationWebhookSecret(reference: reference, words: webhook.secret)
          lastRequest(webhook.lastRequest)
        }
      }
    }
  }

  private func lastRequest(_ request: AutomationsWebhookRequest) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x0_5) {
      Text(request.label).rycoFont(.body).foregroundStyle(.ryco.foreground)
      Text(request.value)
        .rycoFont(.footnote)
        .foregroundStyle(request.isRefused ? .ryco.dangerForeground : .ryco.foregroundMuted)
    }
    .webhookRow()
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("automation.webhook.last")
  }
}

private struct AutomationWebhookAddress: View {
  let address: AutomationsWebhookAddress

  var body: some View {
    HStack(spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(address.label).rycoFont(.body).foregroundStyle(.ryco.foreground)
        if let value = address.value {
          Text(value)
            .rycoMono(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(2)
            .truncationMode(.middle)
        }
        if let note = address.note {
          Text(note).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("automation.webhook.\(address.id)")
      if let copy = address.copy {
        RycoHeaderIconButton(address.copyLabel, systemImage: "doc.on.doc") { copyText(copy) }
          .accessibilityIdentifier("automation.webhook.\(address.id).copy")
      }
    }
    .webhookRow()
  }
}

/// Dots until the person asks for more. The secret is held here alone, and only while it shows:
/// it goes when the app leaves the foreground, when the screen is shared or recorded, and with
/// this row.
private struct AutomationWebhookSecret: View {
  let reference: AutomationsReference
  let words: AutomationsWebhookSecret

  @Environment(RycoCore.self) private var core
  @Environment(\.scenePhase) private var scenePhase
  @State private var secret: String?
  @State private var isCaptured = ScreenCapture.isCaptured
  /// The tap that waits for the machine.
  @State private var asking: Task<Void, Never>?
  @State private var asksToRegenerate = false

  private var isAsking: Bool { asking != nil }
  private var mayShow: Bool { scenePhase == .active && !isCaptured && words.blocked == nil }
  private var shown: String? { mayShow ? secret : nil }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(words.label).rycoFont(.body).foregroundStyle(.ryco.foreground)
        Text(shown ?? words.masked)
          .rycoMono(.footnote)
          .foregroundStyle(.ryco.foregroundMuted)
          .privacySensitive()
          .accessibilityLabel(shown ?? words.hidden)
          .accessibilityIdentifier("automation.webhook.secret")
        if let blocked = words.blocked {
          Text(blocked)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .accessibilityIdentifier("automation.webhook.blocked")
        }
      }
      RycoFlow(spacing: .ryco.x2) {
        Button(shown == nil ? words.show : words.hide) { toggle() }
          .disabled(!mayShow || isAsking)
          .accessibilityLabel(shown == nil ? words.showLabel : words.hideLabel)
          .accessibilityIdentifier("automation.webhook.show")
        Button(words.copy, action: copy)
          .disabled(isAsking)
          .accessibilityLabel(words.copyLabel)
          .accessibilityIdentifier("automation.webhook.secret.copy")
        Button(words.regenerate) { asksToRegenerate = true }
          // Its answer would show the one this replaces.
          .disabled(words.isRegenerating || isAsking)
          .accessibilityIdentifier("automation.webhook.regenerate")
      }
      .buttonStyle(.rycoRowAction)
    }
    .webhookRow()
    .onChange(of: mayShow) { _, mayShow in if !mayShow { secret = nil } }
    .onDisappear {
      asking?.cancel()
      secret = nil
    }
    .task { for await captured in ScreenCapture.changes() { isCaptured = captured } }
    .rycoAlert(words.question.title, isPresented: $asksToRegenerate) {
      Button(words.question.keep, role: .cancel) {}
      Button(words.question.confirm, role: .destructive) {
        // The one that shows is about to be worth nothing.
        secret = nil
        core.send(AutomationsRegenerateWebhookSecretCommand(reference: reference))
      }
    } message: {
      Text(words.question.message)
    }
  }

  private func toggle() {
    guard shown == nil else {
      secret = nil
      return
    }
    ask(for: .show) { secret = $0 }
  }

  private func copy() {
    // Asked for even while it shows: it may have been made anew elsewhere.
    ask(for: .copy) { copyText($0) }
  }

  private func ask(for use: AutomationsSecretUse, then take: @escaping (String) -> Void) {
    asking = Task {
      let answer = await core.attempt(
        AutomationsWebhookSecretCommand(reference: reference, use: use))
      asking = nil
      if Task.isCancelled { return }
      // The app may have been left while the machine answered.
      if let answer, use == .copy || mayShow { take(answer.secret) }
    }
  }
}

extension View {
  fileprivate func webhookRow() -> some View {
    frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .frame(minHeight: 48)
  }
}
