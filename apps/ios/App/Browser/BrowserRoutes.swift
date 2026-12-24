import RycoRuntime
import SwiftUI

struct ThreadServersRoute: AppRoute {
  static let name = NavigationRouteName.threadServers
  static let title = "Servers"

  var environmentId: String
  var threadId: String
}

struct ThreadBrowserRoute: AppRoute {
  static let name = NavigationRouteName.threadBrowser
  static let title = "Preview"

  var environmentId: String
  var threadId: String
  var url: String?
  var tabId: String?
}
