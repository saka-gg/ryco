import RycoRuntime
import SwiftUI

struct ThreadDevicesRoute: AppRoute {
  static let name = NavigationRouteName.threadDevices

  var environmentId: String
  var threadId: String

  var screen: some View { DevicesScreen(environmentId: environmentId, threadId: threadId) }
}

struct ThreadDeviceRoute: AppRoute {
  static let name = NavigationRouteName.threadDevice

  var environmentId: String
  var threadId: String

  var screen: some View { DeviceViewerScreen(environmentId: environmentId, threadId: threadId) }
}
