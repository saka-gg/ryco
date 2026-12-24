import RycoRuntime
import SwiftUI

/// A push and never a sheet, like the verification: docs/relay-e2ee-protocol.md, 13.1.1.
struct SettingsNodeSecurityRoute: AppRoute {
  static let name = NavigationRouteName.settingsNodeSecurity
  static let title = "Node security"

  var environmentId: String
  var nodeId: String

  var screen: some View { NodeSecurityScreen(nodeId: nodeId, environmentId: environmentId) }
}

struct SettingsNodeVerificationRoute: AppRoute {
  static let name = NavigationRouteName.settingsNodeVerification
  static let title = "Verify node"

  var environmentId: String
  var nodeId: String

  var screen: some View { NodeVerificationScreen(nodeId: nodeId, environmentId: environmentId) }
}
