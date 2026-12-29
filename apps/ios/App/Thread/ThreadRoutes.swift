import RycoRuntime
import SwiftUI

struct ThreadRoute: AppRoute {
  static let name = NavigationRouteName.thread
  static let isPlace = true

  var environmentId: String
  var threadId: String
  var messageId: String?

  var screen: some View {
    ThreadScreen(
      topic: ThreadTimelineTopic(environmentId: environmentId, threadId: threadId),
      messageId: messageId)
  }
}

struct ThreadContinueElsewhereRoute: AppRoute {
  static let name = NavigationRouteName.threadContinueElsewhere
  static let title = "Continue on Another Computer"

  var environmentId: String
  var threadId: String

  var screen: some View {
    ContinueElsewhereScreen(
      topic: ContinueElsewherePageTopic(environmentId: environmentId, threadId: threadId)
    )
    .screenBackground()
  }
}

struct ThreadPromoteChatRoute: AppRoute {
  static let name = NavigationRouteName.threadPromoteChat
  static let title = "Turn into Project"

  var environmentId: String
  var threadId: String
}
