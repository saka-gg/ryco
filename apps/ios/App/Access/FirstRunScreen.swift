import RycoDesign
import SwiftUI

/// What a phone without a machine or an account shows: the ways in. Hub sign-in puts its form
/// where Continue is.
struct FirstRunScreen: View {
  @Environment(Router.self) private var router

  var body: some View {
    GeometryReader { screen in
      ScrollView {
        VStack(spacing: 0) {
          RycoLogo(size: 164)
            .padding(.bottom, .ryco.x8)
          Text("Log in or sign up")
            .tracking(-0.8)
            .rycoFont(.display, .bold)
            .foregroundStyle(.ryco.foreground)
            .accessibilityAddTraits(.isHeader)
          Text("Native account access on Ryco Hub")
            .rycoFont(.footnote, leading: .relaxed)
            .foregroundStyle(.ryco.foregroundMuted)
            .frame(maxWidth: 330)
            .padding(.top, .ryco.x2)
          VStack(spacing: .ryco.x3) {
            Button("Continue") { router.open(AccessRoute()) }
              .buttonStyle(.rycoPrimary(.large))
              .accessibilityIdentifier("access.sign-in")
            LabeledDivider {
              Text("or").rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
            }
            .padding(.vertical, .ryco.x1)
            Button("Add a machine") { router.open(ConnectionsNewRoute()) }
              .buttonStyle(.rycoQuiet)
              .accessibilityIdentifier("access.add-machine")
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
    .screenBackground()
    .toolbarVisibility(.hidden, for: .navigationBar)
  }
}

/// Stands where Hub sign-in will be.
struct HubSignInScreen: View {
  @Environment(Router.self) private var router

  var body: some View {
    RycoEmptyState(
      "Hub sign-in is not in this app yet",
      detail: "Until it is, pair this phone directly with a machine. That needs no account.",
      variant: .plain, actionTitle: "Add a machine"
    ) { router.open(ConnectionsNewRoute()) }
    .frame(maxHeight: .infinity)
    .accessibilityIdentifier("access.sign-in-missing")
  }
}

/// A line with a word in it.
struct LabeledDivider<Label: View>: View {
  @ViewBuilder let label: Label

  var body: some View {
    HStack(spacing: .ryco.x3) {
      line
      label.fixedSize()
      line
    }
  }

  private var line: some View { Rectangle().fill(.ryco.border).frame(height: 1) }
}
