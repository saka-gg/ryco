import RycoRuntime
import SwiftUI

/// Hub sign-in, opened from Settings; the first run shows `FirstRunScreen` instead.
struct AccessRoute: AppRoute {
  static let name = NavigationRouteName.access
  static let title = "Account"
}
