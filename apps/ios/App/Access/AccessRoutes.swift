import RycoRuntime
import SwiftUI

/// Hub sign-in, from the first run and from Settings.
struct AccessRoute: AppRoute {
  static let name = NavigationRouteName.access
  static let title = "Account"

  var screen: some View { HubSignInScreen() }
}
