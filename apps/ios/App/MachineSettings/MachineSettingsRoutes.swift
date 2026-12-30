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

  var screen: some View { SettingsPageView(.machineProviders, of: environmentId) }
}

struct SettingsMachineProviderRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineProvider
  static let title = "Provider"

  var environmentId: String
  var instanceId: String

  var screen: some View { MachineProviderScreen(environmentId: environmentId, instanceId: instanceId) }
}

struct SettingsMachineAgentsRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineAgents
  static let title = "Agents"

  var environmentId: String

  var screen: some View { SettingsPageView(.machineAgents, of: environmentId) }
}

struct SettingsMachineWorkRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineWork
  static let title = "Work"

  var environmentId: String

  var screen: some View { SettingsPageView(.machineWork, of: environmentId) }
}

struct SettingsMachineUsagePricesRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineUsagePrices
  static let title = "Usage prices"

  var environmentId: String

  var screen: some View { SettingsPageView(.machineUsagePrices, of: environmentId) }
}

struct SettingsMachineImportRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineImport
  static let title = "Import conversations"

  var environmentId: String

  var screen: some View { SettingsPageView(.machineImport, of: environmentId) }
}

struct SettingsMachineSystemRoute: AppRoute {
  static let name = NavigationRouteName.settingsMachineSystem
  static let title = "System"

  var environmentId: String

  var screen: some View { SettingsPageView(.machineSystem, of: environmentId) }
}

/// One of a machine's providers. It closes once the provider is removed.
private struct MachineProviderScreen: View {
  let environmentId: String
  let instanceId: String

  @Environment(Router.self) private var router

  var body: some View {
    SettingsPageView(.machineProvider, of: environmentId, instanceId: instanceId) {
      router.close(.settingsMachineProvider)
    }
  }
}
