import RycoRuntime
import SwiftUI

struct ThreadTerminalRoute: AppRoute {
  static let name = NavigationRouteName.threadTerminal
  static let title = "Terminal"

  var environmentId: String
  var threadId: String
  var terminalId: String?
}

struct ThreadScriptsRoute: AppRoute {
  static let name = NavigationRouteName.threadScripts
  static let title = "Run script"

  var environmentId: String
  var threadId: String

  var screen: some View { ScriptsScreen(environmentId: environmentId, threadId: threadId) }
}
