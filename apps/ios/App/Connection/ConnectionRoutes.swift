import RycoRuntime
import SwiftUI

struct ConnectionsRoute: AppRoute {
  static let name = NavigationRouteName.connections
  static let title = "Machines"

  /// Opens this machine's page above the list.
  var environmentId: String?

  var screen: some View { MachinesSheet(linkedMachine: environmentId) }
}

struct ConnectionsNewRoute: AppRoute {
  static let name = NavigationRouteName.connectionsNew
  static let title = "Add a machine"

  var repairEnvironmentId: String?

  var screen: some View { AddMachineScreen(repairs: repairEnvironmentId) }
}

extension Router {
  /// Shows the screen that adds a machine, for what a link asked: the one already on top if there
  /// is one, so that nothing typed there is lost.
  func showAddMachine() {
    if !isAddingMachine { openOverSheets(ConnectionsNewRoute()) }
  }

  var isAddingMachine: Bool { top.path.last?.name == ConnectionsNewRoute.name }
}

struct MachineAccessRoute: AppRoute {
  static let name = NavigationRouteName.machineAccess
  static let title = "Machine access"

  var environmentId: String

  var screen: some View { MachineAccessScreen(environmentId: environmentId) }
}
