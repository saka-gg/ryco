import Foundation
import RycoPlatform
import RycoPush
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
      buildNumber: value("CFBundleVersion"),
      deviceLabel: DeviceLabel.current,
      push: push)
  }

  /// Nil for a build that is not signed for push, or has no extension to open the alerts.
  private static var push: Push? {
    guard PushKeyStore.fromMainBundle() != nil, let topic = Bundle.main.bundleIdentifier,
      let extensions = Bundle.main.builtInPlugInsURL,
      FileManager.default.fileExists(
        atPath: extensions.appending(path: "RycoNotificationService.appex").path),
      let environment = PushEnvironment.ofMainBundle()
    else { return nil }
    return Push(topic: topic, environment: environment == .sandbox ? .sandbox : .production)
  }

  /// Nil for a setting the build leaves empty.
  private static func value(_ key: String) -> String? {
    let value = Bundle.main.object(forInfoDictionaryKey: key) as? String
    return value?.isEmpty == false ? value : nil
  }
}
