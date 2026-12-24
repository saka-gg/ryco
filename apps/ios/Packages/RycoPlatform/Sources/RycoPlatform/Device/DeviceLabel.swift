import Foundation

#if os(iOS)
  import UIKit
#endif

/// The name machines and the Hub show for this phone (`readMobileDeviceLabel`).
public enum DeviceLabel {
  #if os(iOS)
    @MainActor public static var current: String { bounded(UIDevice.current.name) }
  #endif

  /// Trimmed, at most 64 code points, never empty.
  static func bounded(_ name: String) -> String {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    var label = String.UnicodeScalarView()
    label.append(contentsOf: (trimmed.isEmpty ? "Ryco mobile" : trimmed).unicodeScalars.prefix(64))
    return String(label)
  }
}
