import RycoRuntime
import SwiftUI

struct ProjectSourceControlRoute: AppRoute {
  static let name = NavigationRouteName.projectSourceControl

  var environmentId: String
  var projectId: String
  var worktreeId: String?

  var screen: some View {
    SourceControlScreen(
      place: SourceControlPlace(
        environmentId: environmentId, projectId: projectId, worktreeId: worktreeId))
  }
}

struct ProjectBranchesRoute: AppRoute {
  static let name = NavigationRouteName.projectBranches

  var environmentId: String
  var projectId: String
  var worktreeId: String?

  var screen: some View {
    BranchesScreen(
      place: SourceControlPlace(
        environmentId: environmentId, projectId: projectId, worktreeId: worktreeId))
  }
}

struct ProjectCommitRoute: AppRoute {
  static let name = NavigationRouteName.projectCommit

  var environmentId: String
  var projectId: String
  var worktreeId: String?

  var screen: some View {
    CommitScreen(
      place: SourceControlPlace(
        environmentId: environmentId, projectId: projectId, worktreeId: worktreeId))
  }
}

struct ProjectChangesRoute: AppRoute {
  static let name = NavigationRouteName.projectChanges

  var environmentId: String
  var projectId: String
  var worktreeId: String?

  var screen: some View {
    ChangesScreen(
      target: ReviewTarget(
        environmentId: environmentId, projectId: projectId, worktreeId: worktreeId),
      // Whichever side has something.
      scope: "all")
  }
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
