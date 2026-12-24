import RycoRuntime
import SwiftUI

struct ScheduledRoute: AppRoute {
  static let name = NavigationRouteName.scheduled
  static let title = "Scheduled"

  var environmentId: String?
  var projectId: String?
}

struct ScheduleDetailRoute: AppRoute {
  static let name = NavigationRouteName.scheduleDetail
  static let title = "Schedule"

  var environmentId: String
  var projectId: String
  var automationId: String
}

struct ScheduleEditorRoute: AppRoute {
  static let name = NavigationRouteName.scheduleEditor
  static let title = "Schedule"

  var environmentId: String
  var projectId: String
  var mode: String
  var automationId: String?
}
