import RycoRuntime
import SwiftUI

struct ThreadFilesRoute: AppRoute {
  static let name = NavigationRouteName.threadFiles
  static let title = "Files"

  var environmentId: String
  var threadId: String
}

struct ThreadFileRoute: AppRoute {
  static let name = NavigationRouteName.threadFile

  var environmentId: String
  var threadId: String
  var path: String
  var line: String?
}

struct ThreadFileEditRoute: AppRoute {
  static let name = NavigationRouteName.threadFileEdit

  var environmentId: String
  var threadId: String
  var path: String
}

struct ThreadFileSearchRoute: AppRoute {
  static let name = NavigationRouteName.threadFileSearch
  static let title = "Find in files"

  var environmentId: String
  var threadId: String
}
