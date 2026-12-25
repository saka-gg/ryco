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

  var screen: some View { SettingsPageView(.workspace) }
}

struct SettingsProviderAccountsRoute: AppRoute {
  static let name = NavigationRouteName.settingsProviderAccounts
  static let title = "Provider accounts"

  var screen: some View { SettingsPageView(.accounts) }
}

struct SettingsInboxRoute: AppRoute {
  static let name = NavigationRouteName.settingsInbox
  static let title = "Inbox"

  var screen: some View { SettingsPageView(.inbox) }
}

struct SettingsArchivedRoute: AppRoute {
  static let name = NavigationRouteName.settingsArchived
  static let title = "Archived tasks"

  var screen: some View { ArchivedChatsScreen() }
}

struct SettingsNotificationsRoute: AppRoute {
  static let name = NavigationRouteName.settingsNotifications
  static let title = "Notifications"

  var screen: some View { SettingsPageView(.notifications) }
}

struct SettingsAccountRoute: AppRoute {
  static let name = NavigationRouteName.settingsAccount
  static let title = "Hub Account"

  var screen: some View { HubAccountScreen() }
}

struct SettingsAppearanceRoute: AppRoute {
  static let name = NavigationRouteName.settingsAppearance
  static let title = "Appearance"

  var screen: some View { AppearanceScreen() }
}

struct SettingsClientStorageRoute: AppRoute {
  static let name = NavigationRouteName.settingsClientStorage
  static let title = "Client Storage"

  var screen: some View { SettingsPageView(.storage) }
}

struct SettingsAboutRoute: AppRoute {
  static let name = NavigationRouteName.settingsAbout
  static let title = "About"

  var screen: some View { SettingsPageView(.about) }
}

struct SettingsDiagnosticsRoute: AppRoute {
  static let name = NavigationRouteName.settingsDiagnostics
  static let title = "Diagnostics"

  var screen: some View { SettingsPageView(.diagnostics) }
}

struct SettingsOpenSourceLicensesRoute: AppRoute {
  static let name = NavigationRouteName.settingsOpenSourceLicenses
  static let title = "Open source licenses"

  var screen: some View { LicensesScreen() }
}

struct SettingsOpenSourceLicenseRoute: AppRoute {
  static let name = NavigationRouteName.settingsOpenSourceLicense
  static let title = "License"

  var entryKey: String

  var screen: some View { LicenseScreen(entryKey: entryKey) }
}
