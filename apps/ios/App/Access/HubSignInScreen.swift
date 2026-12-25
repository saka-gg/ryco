import RycoDesign
import RycoRuntime
import SwiftUI

/// Signs in to the Hub, or adds a machine without one: the first run, and later the way back in.
struct HubSignInScreen: View {
  var body: some View {
    TopicReader(HubSessionTopic()) { _, state in HubSignInContent(state: state) }
  }
}

private struct HubSignInContent: View {
  let state: HubSessionTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  /// Why the last try did not work, where the session itself says nothing.
  @State private var problem: String?
  /// That the person gave the last try up: no failure.
  @State private var cancelled: String?

  var body: some View {
    GeometryReader { screen in
      ScrollView {
        VStack(spacing: 0) {
          RycoLogo(size: 164)
            .padding(.bottom, .ryco.x8)
          Text(state.title)
            .tracking(-0.8)
            .rycoFont(.display, .bold)
            .foregroundStyle(.ryco.foreground)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("access.title")
          Text(state.detail)
            .rycoFont(.footnote, leading: .relaxed)
            .foregroundStyle(.ryco.foregroundMuted)
            .frame(maxWidth: 330)
            .padding(.top, .ryco.x2)
            .accessibilityIdentifier("access.detail")
          VStack(spacing: .ryco.x3) {
            if let message = state.failure?.message ?? problem {
              RycoErrorBanner(message)
                .multilineTextAlignment(.leading)
                .accessibilityIdentifier("access.failure")
            } else if let cancelled {
              Text(cancelled)
                .rycoFont(.footnote)
                .foregroundStyle(.ryco.foregroundMuted)
                .accessibilityIdentifier("access.cancelled")
            }
            actions
          }
          .padding(.top, 28)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 420)
        .padding(.ryco.x6)
        .frame(maxWidth: .infinity, minHeight: screen.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .animation(.easeOut(duration: 0.2), value: state.phase)
  }

  @ViewBuilder private var actions: some View {
    switch state.phase {
    case .starting, .signingOut: ProgressView().tint(.ryco.spinner).frame(height: 54)
    case .signingIn:
      ProgressView().tint(.ryco.spinner).frame(height: 54)
      if state.canCancel {
        Button(state.words.cancel) {
          core.send(HubCancelSignInCommand(), orSay: state.words.notCancelled)
        }
        .buttonStyle(.rycoQuiet)
        .accessibilityIdentifier("access.cancel")
      }
    case .signedIn:
      Button(state.words.done) { router.close(.access) }
        .buttonStyle(.rycoPrimary(.large))
        .accessibilityIdentifier("access.done")
    case .unavailable, .unreachable, .signedOut, .firstRun, .sessionExpired:
      if state.canRetry {
        Button(state.words.retry) {
          core.send(HubRetrySessionCommand(), orSay: state.words.notReached)
        }
        .buttonStyle(.rycoPrimary(.large))
        .accessibilityIdentifier("access.retry")
      }
      ForEach(state.signInMethods, id: \.id) { method in
        let button = Button(method.label) { signIn(with: method.id) }
          .accessibilityIdentifier("access.sign-in.\(method.id.rawValue)")
        if method == state.signInMethods.first {
          button.buttonStyle(.rycoPrimary(.large))
        } else {
          button.buttonStyle(.rycoQuiet)
        }
      }
      if state.canRetry || !state.signInMethods.isEmpty {
        LabeledDivider {
          Text(state.words.or).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        }
        .padding(.vertical, .ryco.x1)
        addMachine.buttonStyle(.rycoQuiet)
      } else {
        addMachine.buttonStyle(.rycoPrimary(.large))
      }
    }
  }

  private var addMachine: some View {
    Button(state.words.addMachine) { router.open(ConnectionsNewRoute()) }
      .accessibilityIdentifier("access.add-machine")
  }

  /// Not tied to this view: the page must stay open while the app shows something else.
  private func signIn(with method: HubSignInMethodId) {
    problem = nil
    cancelled = nil
    Task {
      do throws(CommandError<HubSignInCommand.Failure>) {
        _ = try await core.run(HubSignInCommand(method: method))
        // On the first run the workspace has taken this screen's place.
        router.close(.access)
      } catch {
        if case .failed(.closed, let message) = error {
          cancelled = message
        } else {
          problem = error.message
        }
      }
    }
  }
}
