import RycoRuntime
import SwiftUI

struct NewTaskRoute: AppRoute {
  static let name = NavigationRouteName.newTask
  static let title = "New Task"

  var environmentId: String?
  var projectId: String?
  var worktreeId: String?
  var editLaunchKey: String?
  var prompt: String?
  var repo: String?
  var pr: String?
  var provider: String?
  var model: String?
  var share: String?
  var localTaskId: String?
  var chat: String?
  /// A pull request of the project to start from.
  var sourcePullRequest: String?
  var sourceTitle: String?
  /// A form whose draft is there already. A link gains nothing by it: it cannot know one.
  var formId: String?

  var screen: some View { NewTaskScreen(self) }
}

struct TaskDetailRoute: AppRoute {
  static let name = NavigationRouteName.taskDetail
  static let title = "Task"

  var environmentId: String
  var taskId: String

  var screen: some View { TaskDetailScreen(self) }
}
