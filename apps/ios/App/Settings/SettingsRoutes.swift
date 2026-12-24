import RycoRuntime
import SwiftUI

struct SettingsHubRoute: AppRoute {
  static let name = NavigationRouteName.settingsHub
  static let title = "Hub"

  var screen: some View { HubAccountScreen() }
}

struct SettingsWorkspaceRoute: AppRoute {
  static let name = NavigationRouteName.settingsWorkspace
  static let title = "Workspace defaults"
}

struct SettingsProviderAccountsRoute: AppRoute {
  static let name = NavigationRouteName.settingsProviderAccounts
  static let title = "Provider accounts"
}

struct SettingsInboxRoute: AppRoute {
  static let name = NavigationRouteName.settingsInbox
  static let title = "Inbox"
}

struct SettingsArchivedRoute: AppRoute {
  static let name = NavigationRouteName.settingsArchived
  static let title = "Archived tasks"

  var screen: some View { ArchivedChatsScreen() }
}

struct SettingsNotificationsRoute: AppRoute {
  static let name = NavigationRouteName.settingsNotifications
  static let title = "Notifications"

  var screen: some View { NotificationSettingsScreen() }
}

struct SettingsAccountRoute: AppRoute {
  static let name = NavigationRouteName.settingsAccount
  static let title = "Hub Account"

  var screen: some View { HubAccountScreen() }
}

struct SettingsAppearanceRoute: AppRoute {
  static let name = NavigationRouteName.settingsAppearance
  static let title = "Appearance"
}

struct SettingsClientStorageRoute: AppRoute {
  static let name = NavigationRouteName.settingsClientStorage
  static let title = "Client Storage"
}

struct SettingsAboutRoute: AppRoute {
  static let name = NavigationRouteName.settingsAbout
  static let title = "About"
}

struct SettingsDiagnosticsRoute: AppRoute {
  static let name = NavigationRouteName.settingsDiagnostics
  static let title = "Diagnostics"
}

struct SettingsOpenSourceLicensesRoute: AppRoute {
  static let name = NavigationRouteName.settingsOpenSourceLicenses
  static let title = "Open source licenses"
}

struct SettingsOpenSourceLicenseRoute: AppRoute {
  static let name = NavigationRouteName.settingsOpenSourceLicense
  static let title = "License"

  var entryKey: String
}
