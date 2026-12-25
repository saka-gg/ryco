import RycoRuntime
import SwiftUI

struct AddProjectRoute: AppRoute {
  static let name = NavigationRouteName.addProject
  static let title = "Add Project"

  var screen: some View { AddProjectScreen() }
}

struct CopyProjectRoute: AppRoute {
  static let name = NavigationRouteName.copyProject
  static let title = "Copy project"

  var environmentId: String
  var projectId: String
  var targetEnvironmentId: String?
  var copyId: String?
  var resumeCopyId: String?
}

struct ProjectRoute: AppRoute {
  static let name = NavigationRouteName.project
  static let title = "Project"
  static let isPlace = true

  var environmentId: String
  var projectId: String

  var screen: some View { ProjectScreen(environmentId: environmentId, projectId: projectId) }
}

struct ProjectSettingsRoute: AppRoute {
  static let name = NavigationRouteName.projectSettings
  static let title = "Project settings"

  var environmentId: String
  var projectId: String
}
