import RycoRuntime
import SwiftUI

struct ProjectSourceControlRoute: AppRoute {
  static let name = NavigationRouteName.projectSourceControl
  static let title = "Source Control"

  var environmentId: String
  var projectId: String
  var worktreeId: String?
}

struct ProjectBranchesRoute: AppRoute {
  static let name = NavigationRouteName.projectBranches
  static let title = "Branches"

  var environmentId: String
  var projectId: String
  var worktreeId: String?
}

struct ProjectCommitRoute: AppRoute {
  static let name = NavigationRouteName.projectCommit
  static let title = "Commit"

  var environmentId: String
  var projectId: String
  var worktreeId: String?
}

struct ProjectChangesRoute: AppRoute {
  static let name = NavigationRouteName.projectChanges
  static let title = "Changes"

  var environmentId: String
  var projectId: String
  var worktreeId: String?
}

struct ProjectCompareRoute: AppRoute {
  static let name = NavigationRouteName.projectCompare
  static let title = "Compare"

  var environmentId: String
  var projectId: String
  var worktreeId: String?
}

struct ProjectPublishRoute: AppRoute {
  static let name = NavigationRouteName.projectPublish
  static let title = "Publish"

  var environmentId: String
  var projectId: String
  var worktreeId: String?
}

struct ProjectNotesRoute: AppRoute {
  static let name = NavigationRouteName.projectNotes
  static let title = "Notes"

  var environmentId: String
  var projectId: String
  var worktreeId: String?

  var screen: some View {
    NotesScreen(
      topic: NotesPageTopic(
        environmentId: environmentId, projectId: projectId, worktreeId: worktreeId))
  }
}
