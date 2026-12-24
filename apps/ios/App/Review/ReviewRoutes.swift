import RycoRuntime
import SwiftUI

struct ThreadReviewRoute: AppRoute {
  static let name = NavigationRouteName.threadReview

  var environmentId: String
  var threadId: String
}

struct ThreadReviewCommentRoute: AppRoute {
  static let name = NavigationRouteName.threadReviewComment

  var environmentId: String
  var threadId: String
}
