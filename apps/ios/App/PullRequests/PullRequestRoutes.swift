import RycoRuntime
import SwiftUI

struct ProjectPullRequestsRoute: AppRoute {
  static let name = NavigationRouteName.projectPullRequests
  static let title = "Pull requests"

  var environmentId: String
  var projectId: String

  var screen: some View {
    PullRequestListScreen(environmentId: environmentId, projectId: projectId)
  }
}

struct ProjectPullRequestRoute: AppRoute {
  static let name = NavigationRouteName.projectPullRequest

  var environmentId: String
  var projectId: String
  var number: String
  var tab: String?
  var commit: String?
  var line: String?
  var side: String?
  var reviewHead: String?
  var reviewBase: String?
  var reviewTarget: String?

  // Another layer of a stack takes this one's place, with a view and reads of its own.
  var screen: some View { PullRequestScreen(route: self).id(self) }
}

struct ProjectPullRequestFileRoute: AppRoute {
  static let name = NavigationRouteName.projectPullRequestFile

  var environmentId: String
  var projectId: String
  var number: String
  var path: String
  var review: String?
  var tab: String?
  var commit: String?
  var line: String?
  var side: String?
  var reviewHead: String?
  var reviewBase: String?
  var reviewTarget: String?

  var screen: some View { PullRequestFileScreen(route: self) }
}
