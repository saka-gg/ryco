import Foundation

/// Which of Apple's push services gives this build its tokens. A token only works with its own.
public enum PushEnvironment: Sendable {
  case sandbox, production

  /// Nil when the build is not signed for push.
  public static func ofMainBundle() -> PushEnvironment? {
    #if targetEnvironment(simulator)
      return .sandbox
    #else
      let profile = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision")
        .map { try? Data(contentsOf: $0) }
      return of(provisioningProfile: profile)
    #endif
  }

  /// - Parameter profile: nil for an app from TestFlight or the App Store, which carries none;
  ///   `.some(nil)` for one that cannot be read.
  static func of(provisioningProfile profile: Data??) -> PushEnvironment? {
    guard let profile else { return .production }
    // A signed message around a property list.
    guard let profile, let start = profile.range(of: Data("<?xml".utf8)),
      let end = profile.range(of: Data("</plist>".utf8), in: start.lowerBound..<profile.endIndex),
      let list = try? PropertyListSerialization.propertyList(
        from: profile[start.lowerBound..<end.upperBound], format: nil) as? [String: Any],
      let entitlements = list["Entitlements"] as? [String: Any]
    else { return nil }
    return switch entitlements["aps-environment"] as? String {
    case "development": .sandbox
    case "production": .production
    default: nil
    }
  }
}
