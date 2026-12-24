#if os(iOS)
  import UIKit
#endif

/// The home screen icon: an alternate icon set's name, or nil for the primary one.
@MainActor
public enum AppIcon {
  public enum Failure: Error, Equatable {
    case unsupported
    case refused(String)
  }

  #if os(iOS)
    public static var current: String? { current(in: UIApplication.shared) }

    /// iOS tells the person about the change itself.
    public static func set(_ name: String?) async throws {
      try await set(name, in: UIApplication.shared)
    }
  #endif

  static func current(in host: any AppIconHost) -> String? {
    host.supportsAlternateIcons ? host.alternateIconName : nil
  }

  static func set(_ name: String?, in host: any AppIconHost) async throws {
    guard host.supportsAlternateIcons else { throw Failure.unsupported }
    // Setting the icon already shown would still interrupt the person.
    if host.alternateIconName == name { return }
    do {
      try await host.setAlternateIconName(name)
    } catch {
      throw Failure.refused(error.localizedDescription)
    }
  }
}

@MainActor
protocol AppIconHost {
  var supportsAlternateIcons: Bool { get }
  var alternateIconName: String? { get }
  func setAlternateIconName(_ name: String?) async throws
}

#if os(iOS)
  extension UIApplication: AppIconHost {}
#endif
