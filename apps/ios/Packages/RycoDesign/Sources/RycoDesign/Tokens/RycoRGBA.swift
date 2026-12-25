import SwiftUI

#if canImport(UIKit)
  import UIKit
  public typealias RycoPlatformColor = UIColor
#else
  import AppKit
  public typealias RycoPlatformColor = NSColor
#endif

/// An sRGB color with components from 0 to 1, read from CSS notation.
public struct RycoRGBA: Hashable, Sendable {
  public var red: Double
  public var green: Double
  public var blue: Double
  public var alpha: Double

  public init(red: Double, green: Double, blue: Double, alpha: Double = 1) {
    self.red = red
    self.green = green
    self.blue = blue
    self.alpha = alpha
  }

  /// Reads `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(…)` and `rgba(…)`; nil for anything else. Also
  /// useful for colors a node sends, such as an issue label's.
  public init?(css: String) {
    let text = css.trimmingCharacters(in: .whitespaces).lowercased()
    if text.hasPrefix("#") {
      self.init(hexDigits: text.dropFirst())
      return
    }
    guard text.hasSuffix(")"), let open = text.firstIndex(of: "("),
      ["rgb", "rgba"].contains(text[..<open])
    else { return nil }
    let parts = text[text.index(after: open)...].dropLast()
      .split(separator: ",", omittingEmptySubsequences: false)
      .map { Double($0.trimmingCharacters(in: .whitespaces)) }
    let values = parts.compactMap { $0 }
    guard values.count == parts.count, values.count == 3 || values.count == 4,
      values.prefix(3).allSatisfy({ (0...255).contains($0) }),
      values.count == 3 || (0...1).contains(values[3])
    else { return nil }
    self.init(
      red: values[0] / 255, green: values[1] / 255, blue: values[2] / 255,
      alpha: values.count == 4 ? values[3] : 1)
  }

  private init?(hexDigits: Substring) {
    guard hexDigits.allSatisfy(\.isHexDigit) else { return nil }
    let digits = hexDigits.count == 3 ? hexDigits.map { "\($0)\($0)" }.joined() : String(hexDigits)
    guard digits.count == 6 || digits.count == 8, let value = UInt32(digits, radix: 16) else {
      return nil
    }
    let rgba = digits.count == 6 ? value << 8 | 0xff : value
    func component(_ shift: UInt32) -> Double { Double(rgba >> shift & 0xff) / 255 }
    self.init(red: component(24), green: component(16), blue: component(8), alpha: component(0))
  }

  var platformColor: RycoPlatformColor {
    RycoPlatformColor(srgbRed: red, green: green, blue: blue, alpha: alpha)
  }
}

#if canImport(UIKit)
  extension UIColor {
    fileprivate convenience init(srgbRed: Double, green: Double, blue: Double, alpha: Double) {
      self.init(red: srgbRed, green: green, blue: blue, alpha: alpha)
    }
  }
#endif

extension RycoRGBA {
  static func dynamicColor(light: RycoRGBA, dark: RycoRGBA) -> RycoPlatformColor {
    let light = light.platformColor
    let dark = dark.platformColor
    #if canImport(UIKit)
      return UIColor { $0.userInterfaceStyle == .dark ? dark : light }
    #else
      return NSColor(name: nil) {
        $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
      }
    #endif
  }
}

extension Color {
  /// A color from CSS notation, or nil when it is not one.
  public init?(css: String) {
    guard let value = RycoRGBA(css: css) else { return nil }
    self.init(.sRGB, red: value.red, green: value.green, blue: value.blue, opacity: value.alpha)
  }
}

extension RycoColorToken {
  public var light: RycoRGBA { Self.value(css.light) }
  public var dark: RycoRGBA { Self.value(css.dark) }

  /// The color as UIKit (AppKit on the Mac) reads it, following the current appearance.
  public var platformColor: RycoPlatformColor {
    RycoRGBA.dynamicColor(light: light, dark: dark)
  }

  /// A new dynamic color. ``RycoPalette`` keeps one per token.
  var color: Color { Color(platformColor) }

  private static func value(_ css: String) -> RycoRGBA {
    guard let value = RycoRGBA(css: css) else {
      preconditionFailure("\(css) is not a color")
    }
    return value
  }
}

extension Color {
  /// A color of one component that no token names, for each appearance in CSS notation.
  init(light: String, dark: String) {
    guard let light = RycoRGBA(css: light), let dark = RycoRGBA(css: dark) else {
      preconditionFailure("\(light), \(dark) are not colors")
    }
    self.init(RycoRGBA.dynamicColor(light: light, dark: dark))
  }
}
