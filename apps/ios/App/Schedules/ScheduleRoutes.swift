import RycoRuntime
import SwiftUI

struct ScheduledRoute: AppRoute {
  static let name = NavigationRouteName.scheduled
  /// The screen's own title, in the person's language, takes over.
  static let title = "Automations"

  var environmentId: String?
  var projectId: String?

  var screen: some View { ScheduledScreen(environmentId: environmentId, projectId: projectId) }
}

struct ScheduleDetailRoute: AppRoute {
  static let name = NavigationRouteName.scheduleDetail
  static let title = "Automation"

  var environmentId: String
  var projectId: String
  var automationId: String

  var screen: some View {
    ScheduleDetailScreen(
      reference: AutomationsReference(
        environmentId: environmentId, projectId: projectId, automationId: automationId))
  }
}

struct ScheduleEditorRoute: AppRoute {
  static let name = NavigationRouteName.scheduleEditor
  static let title = "Automation"

  var environmentId: String
  var projectId: String
  var mode: String
  var automationId: String?

  var screen: some View { ScheduleEditorScreen(route: self) }
}
