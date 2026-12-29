import RycoRuntime
import SwiftUI

struct ThreadFilesRoute: AppRoute {
  static let name = NavigationRouteName.threadFiles
  static let title = "Files"

  var environmentId: String
  var threadId: String

  var screen: some View {
    FileBrowserScreen(place: FilePlace(environmentId: environmentId, threadId: threadId))
  }
}

struct ThreadFileRoute: AppRoute {
  static let name = NavigationRouteName.threadFile

  var environmentId: String
  var threadId: String
  var path: String
  var line: String?

  var screen: some View {
    FileScreen(
      place: FilePlace(environmentId: environmentId, threadId: threadId), path: path, line: line)
  }
}

/// A file of a project's folder. No link leads here, so the route table does not know it; it
/// comes up as a chat's file does.
struct ProjectFileRoute: AppRoute {
  static let name = NavigationRouteName.threadFile

  var environmentId: String
  var projectId: String
  var path: String
  var line: String?

  var screen: some View {
    FileScreen(
      place: FilePlace(environmentId: environmentId, projectId: projectId), path: path, line: line)
  }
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
