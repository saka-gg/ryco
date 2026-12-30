import RycoRuntime
import SwiftUI

struct ThreadTerminalRoute: AppRoute {
  static let name = NavigationRouteName.threadTerminal

  var environmentId: String
  var threadId: String
  var terminalId: String?

  var screen: TerminalScreen {
    TerminalScreen(environmentId: environmentId, threadId: threadId, terminalId: terminalId)
  }
}

struct ThreadScriptsRoute: AppRoute {
  static let name = NavigationRouteName.threadScripts
  static let title = "Run script"

  var environmentId: String
  var threadId: String

  var screen: some View { ScriptsScreen(environmentId: environmentId, threadId: threadId) }
}
