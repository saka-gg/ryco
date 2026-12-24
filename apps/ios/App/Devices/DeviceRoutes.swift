import RycoRuntime
import SwiftUI

struct ThreadDevicesRoute: AppRoute {
  static let name = NavigationRouteName.threadDevices
  static let title = "Devices"

  var environmentId: String
  var threadId: String
}

struct ThreadDeviceRoute: AppRoute {
  static let name = NavigationRouteName.threadDevice
  static let title = "Device"

  var environmentId: String
  var threadId: String
}
