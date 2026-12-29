import RycoRuntime
import SwiftUI

struct ThreadServersRoute: AppRoute {
  static let name = NavigationRouteName.threadServers

  var environmentId: String
  var threadId: String

  var screen: some View { ServersScreen(environmentId: environmentId, threadId: threadId) }
}

struct ThreadBrowserRoute: AppRoute {
  static let name = NavigationRouteName.threadBrowser

  var environmentId: String
  var threadId: String
  var url: String?
  var tabId: String?

  var screen: some View {
    BrowserPageScreen(environmentId: environmentId, threadId: threadId, url: url, tabId: tabId)
  }
}
