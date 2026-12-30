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

extension ProjectPullRequestRoute {
  /// One of its files; of the commit on screen when it is one, pinned as such a link has to be.
  func file(_ path: String, in state: PullRequestsDetailTopic.State) -> ProjectPullRequestFileRoute {
    let revision = state.commit == nil ? nil : state.revision
    return ProjectPullRequestFileRoute(
      environmentId: environmentId, projectId: projectId, number: number, path: path,
      commit: revision == nil ? nil : commit, reviewHead: revision?.head,
      reviewBase: revision?.base, reviewTarget: revision?.target)
  }

  /// The lines a thread is about. Only a pinned link may name lines, so without a revision it is
  /// the file.
  func place(
    _ place: PullRequestsThreadPlace, in state: PullRequestsDetailTopic.State
  ) -> ProjectPullRequestFileRoute {
    let revision = place.line == nil ? nil : state.revision
    return ProjectPullRequestFileRoute(
      environmentId: environmentId, projectId: projectId, number: number, path: place.path,
      line: revision == nil ? nil : place.line,
      side: revision == nil ? nil : place.side?.rawValue,
      reviewHead: revision?.head, reviewBase: revision?.base, reviewTarget: revision?.target)
  }

  func commit(_ sha: String, in state: PullRequestsDetailTopic.State) -> ProjectPullRequestRoute? {
    state.revision.map {
      ProjectPullRequestRoute(
        environmentId: environmentId, projectId: projectId, number: number, tab: "files",
        commit: sha, reviewHead: $0.head, reviewBase: $0.base, reviewTarget: $0.target)
    }
  }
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
