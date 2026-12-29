import RycoDesign
import SwiftUI

// The app is an iPhone app; the Mac side exists so the package's tests and previews run there.
#if canImport(UIKit)
  import UIKit
  typealias PlatformFont = UIFont
  typealias PlatformImage = UIImage
  public typealias PlatformView = UIView
  typealias PlatformTextView = UITextView
  typealias PlatformScrollView = UIScrollView
#else
  import AppKit
  typealias PlatformFont = NSFont
  typealias PlatformImage = NSImage
  public typealias PlatformView = NSView
  typealias PlatformTextView = NSTextView
  typealias PlatformScrollView = NSScrollView
#endif

extension PlatformFont {
  /// The font's italic face, or the font itself slanted when it has none: DM Sans ships upright
  /// faces only.
  var italic: PlatformFont {
    let font = self as CTFont
    if let face = CTFontCreateCopyWithSymbolicTraits(
      font, pointSize, nil, .traitItalic, .traitItalic),
      CTFontGetSymbolicTraits(face).contains(.traitItalic)
    {
      return face as PlatformFont
    }
    var slant = CGAffineTransform(a: 1, b: 0, c: 0.21, d: 1, tx: 0, ty: 0)
    return CTFontCreateCopyWithAttributes(font, pointSize, &slant, nil) as PlatformFont
  }
}

extension RycoColorToken {
  /// One object per color. `platformColor` makes a new one each time, and two dynamic colors are
  /// only equal when they are the same object, which comparing texts relies on.
  var sharedColor: RycoPlatformColor { Self.sharedColors[self]! }

  private static let sharedColors = Dictionary(
    uniqueKeysWithValues: allCases.map { ($0, $0.platformColor) })
}

extension RycoPlatformColor {
  static func dynamic(light: UInt32, dark: UInt32) -> RycoPlatformColor {
    func color(_ rgba: UInt32) -> RycoPlatformColor {
      func component(_ shift: UInt32) -> CGFloat { CGFloat(rgba >> shift & 0xff) / 255 }
      return RycoPlatformColor(
        red: component(24), green: component(16), blue: component(8), alpha: component(0))
    }
    let light = color(light)
    let dark = color(dark)
    #if canImport(UIKit)
      return RycoPlatformColor { $0.userInterfaceStyle == .dark ? dark : light }
    #else
      return RycoPlatformColor(name: nil) {
        $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light
      }
    #endif
  }
}
