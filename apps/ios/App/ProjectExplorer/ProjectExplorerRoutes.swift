import RycoRuntime
import SwiftUI

struct ProjectExplorerRoute: AppRoute {
  static let name = NavigationRouteName.projectExplorer
  static let title = "Explorer"

  var environmentId: String
  var projectId: String
  var tab: String?
}

struct ProjectNewIssueRoute: AppRoute {
  static let name = NavigationRouteName.projectNewIssue
  static let title = "New issue"

  var environmentId: String
  var projectId: String
}

struct ProjectIssueRoute: AppRoute {
  static let name = NavigationRouteName.projectIssue
  static let title = "Issue"

  var environmentId: String
  var projectId: String
  var number: String
}

struct ProjectWorkflowRunRoute: AppRoute {
  static let name = NavigationRouteName.projectWorkflowRun
  static let title = "Run"

  var environmentId: String
  var projectId: String
  var runId: String
}

struct ProjectWorkItemRoute: AppRoute {
  static let name = NavigationRouteName.projectWorkItem
  static let title = "Work item"

  var environmentId: String
  var projectId: String
  var key: String
}
