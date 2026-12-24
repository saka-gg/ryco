import RycoRuntime
import SwiftUI

struct ConnectionsRoute: AppRoute {
  static let name = NavigationRouteName.connections
  static let title = "Machines"

  var environmentId: String?
}

struct ConnectionsNewRoute: AppRoute {
  static let name = NavigationRouteName.connectionsNew
  static let title = "Add a machine"

  var repairEnvironmentId: String?

  var screen: some View { AddMachineScreen() }
}

struct MachineAccessRoute: AppRoute {
  static let name = NavigationRouteName.machineAccess
  static let title = "Machine access"

  var environmentId: String
}
