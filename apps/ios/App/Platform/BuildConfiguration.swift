import Foundation
import RycoPlatform
import RycoRuntime

extension CoreConfiguration {
  /// What Config/*.xcconfig puts into Info.plist. The core checks the values.
  @MainActor static func thisBuild(script: CoreScript, hub: Hub?) -> CoreConfiguration {
    let hub =
      hub
      ?? value("RycoHubURL").map {
        Hub(baseURL: $0, relyingParty: value("RycoHubRelyingParty") ?? "")
      }
    return CoreConfiguration(
      script: script,
      hostedAppURL: hub.flatMap { URL(string: $0.baseUrl) },
      hub: hub,
      variant: value("RycoVariant").flatMap(Variant.init(rawValue:)) ?? .production,
      appVersion: value("CFBundleShortVersionString") ?? "",
      deviceLabel: DeviceLabel.current)
  }

  /// Nil for a setting the build leaves empty.
  private static func value(_ key: String) -> String? {
    let value = Bundle.main.object(forInfoDictionaryKey: key) as? String
    return value?.isEmpty == false ? value : nil
  }
}
