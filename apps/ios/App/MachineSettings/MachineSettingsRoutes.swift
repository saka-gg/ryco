import RycoRuntime
import SwiftUI

struct SettingsMachinesRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachines
  static let title = "Machines"

  var screen: some View { MachinesScreen() }
}

struct SettingsMachineRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachine
  static let title = ""

  var environmentId: String
  /// The machine as the Hub lists it, which can also be paired directly.
  var nodeId: String?

  var screen: some View {
    if let nodeId {
      HubMachineScreen(nodeId: nodeId, environmentId: environmentId)
    } else {
      MachineScreen(environmentId: environmentId)
    }
  }
}

struct SettingsMachineProvidersRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineProviders
  static let title = "Providers"

  var environmentId: String
}

struct SettingsMachineProviderRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineProvider
  static let title = "Provider"

  var environmentId: String
  var instanceId: String
}

struct SettingsMachineAgentsRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineAgents
  static let title = "Agents"

  var environmentId: String
}

struct SettingsMachineWorkRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineWork
  static let title = "Work"

  var environmentId: String
}

struct SettingsMachineUsagePricesRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineUsagePrices
  static let title = "Usage prices"

  var environmentId: String
}

struct SettingsMachineImportRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineImport
  static let title = "Import conversations"

  var environmentId: String
}

struct SettingsMachineSystemRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineSystem
  static let title = "System"

  var environmentId: String
}
