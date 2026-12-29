import RycoRuntime
import SwiftUI

struct ThreadReviewRoute: AppRoute {
  static let name = NavigationRouteName.threadReview

  var environmentId: String
  var threadId: String
  /// `all` or a turn's number; nil shows the whole chat.
  var scope: String?

  var screen: some View {
    ChangesScreen(
      target: ReviewTarget(environmentId: environmentId, threadId: threadId), scope: scope ?? "all")
  }
}

/// One file of a review. Never linked to: it goes on top of the list that names the file.
struct ReviewFileRoute: AppRoute {
  static let name = NavigationRouteName.threadReview

  var target: ReviewTarget
  var scope: String
  var file: String

  var screen: some View { DiffScreen(target: target, scope: scope, file: file) }
}

struct ThreadReviewCommentRoute: AppRoute {
  static let name = NavigationRouteName.threadReviewComment

  var environmentId: String
  var threadId: String
}

/// Whose changes a review shows: a chat's, or a workspace's uncommitted ones.
struct ReviewTarget: Hashable, Codable, Sendable {
  var environmentId: String
  var threadId: String?
  var projectId: String?
  var worktreeId: String?

  func changes(_ scope: String) -> ReviewChangesTopic {
    ReviewChangesTopic(
      environmentId: environmentId, threadId: threadId, projectId: projectId,
      worktreeId: worktreeId, scope: scope)
  }

  func file(_ file: String, in scope: String) -> ReviewFileTopic {
    ReviewFileTopic(
      environmentId: environmentId, threadId: threadId, projectId: projectId,
      worktreeId: worktreeId, scope: scope, file: file)
  }
}
