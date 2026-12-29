import RycoDesign
import RycoRuntime
import SwiftUI

/// Search over everything: the Chats tab leads here from its own search, and links do.
struct SearchRoute: AppRoute {
  static let name = NavigationRouteName.search
  static let title = "Search"

  /// What was typed already. No link has it.
  var text: String?

  var screen: some View { SearchScreen(text: text ?? "") }
}
