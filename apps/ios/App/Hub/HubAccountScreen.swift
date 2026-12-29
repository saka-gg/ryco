import RycoDesign
import RycoPlatform
import RycoRuntime
import SwiftUI

/// The account on the Hub: how it signs in, its devices, and signing this phone out of it.
struct HubAccountScreen: View {
  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var signingOut: ConnectionConfirmation?
  @State private var choosesHub = false

  var body: some View {
    TopicReader(HubSessionTopic()) { _, state in
      // A stack, so that leaving a Hub does not close the sheet it is left in.
      ZStack {
        if state.account == nil {
          page(state, details: nil)
        } else {
          TopicReader(HubAccountTopic()) { _, details in
            page(state, details: details)
              .refreshable { _ = try? await core.run(HubRefreshAccountCommand()) }
              .sheet(item: prompt(details)) { prompt in
                NavigationStack {
                  HubAccountPromptView(prompt: prompt)
                    .navigationBarTitleDisplayMode(.inline)
                    .screenBackground()
                }
              }
          }
        }
      }
      .sheet(isPresented: $choosesHub) {
        NavigationStack {
          SettingsPageView(.hub)
            .toolbar { RycoDismissButton(.done) { choosesHub = false } }
            .navigationBarTitleDisplayMode(.inline)
            .screenBackground()
        }
      }
    }
  }

  private func prompt(_ details: HubAccountTopic.State) -> Binding<HubAccountPrompt?> {
    Binding {
      details.prompt
    } set: { next in
      guard next == nil, let prompt = details.prompt else { return }
      core.send(HubDismissAccountPromptCommand(prompt: prompt.id), orSay: prompt.title)
    }
  }

  private func page(_ state: HubSessionTopic.State, details: HubAccountTopic.State?) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x4) {
        header(state)
        if let failure = state.failure {
          RycoErrorBanner(failure.message).accessibilityIdentifier("account.failure")
        }
        if let unknown = state.deliveryUnknown {
          RycoWarningCard(unknown.message, actionTitle: unknown.label) {
            core.send(
              HubAcknowledgeDeliveryCommand(environmentId: unknown.environmentId),
              orSay: state.words.notConfirmed)
          }
          .disabled(!unknown.enabled)
        }
        if let label = state.signInLabel {
          Button(label) { router.open(AccessRoute()) }
            .buttonStyle(.rycoPrimary(.large))
            .accessibilityIdentifier("account.sign-in")
        }
        if state.canRetry {
          Button(state.words.retry) {
            core.send(HubRetrySessionCommand(), orSay: state.words.notReached)
          }
          .buttonStyle(.rycoPrimary(.large))
          .accessibilityIdentifier("account.retry")
        }
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, .ryco.x4)
      if let details { HubAccountDetails(state: details) }
      if let signOut = state.signOut {
        MachineGroup(title: DeviceLabel.current) {
          Button {
            signingOut = .init(signOut)
          } label: {
            Text(state.words.signOut)
              .rycoFont(size: 15.5)
              .foregroundStyle(.ryco.dangerForeground)
              .frame(maxWidth: .infinity, minHeight: 48)
              .contentShape(.rect)
          }
          .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
          .disabled(!state.canSignOut)
          .accessibilityIdentifier("account.sign-out")
        }
      }
      MachineGroup(title: state.words.hub) {
        MachinePageRow(title: state.words.hubDomain) { choosesHub = true }
          .accessibilityIdentifier("account.hub")
      }
      if let details, let delete = details.deleteAccount {
        HubAccountGroup(section: delete, words: details.words)
      }
    }
    .modifier(
      ConfirmationQuestion(question: $signingOut) {
        core.send(HubSignOutCommand(), orSay: state.words.notSignedOut)
      })
  }

  private func header(_ state: HubSessionTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      Text(state.accountTitle)
        .rycoFont(.largeTitle, .bold)
        .foregroundStyle(.ryco.foreground)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("account.title")
      Text(state.accountDetail)
        .rycoFont(.footnote, leading: .relaxed)
        .foregroundStyle(.ryco.foregroundMuted)
        .accessibilityIdentifier("account.detail")
      if state.status != nil || state.account?.role != nil {
        HStack(spacing: .ryco.x2) {
          if let status = state.status {
            RycoStatusPill(status).accessibilityLabel(status.text)
          }
          if let role = state.account?.role {
            Text(role).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          }
        }
        .padding(.top, .ryco.x1_5)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}
