import RycoRuntime
import SwiftUI

struct SearchRoute: AppRoute {
  static let name = NavigationRouteName.search
  static let title = "Search"

  var screen: some View { SearchScreen() }
}
