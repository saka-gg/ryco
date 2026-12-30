import CoreText
import Foundation

/// The size of a character, to whole pixels so that every line is as sharp as the next.
public struct TerminalMetrics: Equatable, Sendable {
  public let fontSize: CGFloat
  public let cellWidth: CGFloat
  public let lineHeight: CGFloat
  /// From the lower edge of a line up to where its letters stand.
  let descent: CGFloat
  let pixel: CGFloat

  /// It has the lines and blocks that programs draw their screens with, in every style.
  static let fontNames = ["Menlo-Regular", "Menlo-Bold", "Menlo-Italic", "Menlo-BoldItalic"]

  public init(fontSize: CGFloat, scale: CGFloat) {
    let font = CTFontCreateWithName(Self.fontNames[0] as CFString, fontSize, nil)
    var glyph = CGGlyph(0)
    var character = UniChar(UInt8(ascii: "M"))
    CTFontGetGlyphsForCharacters(font, &character, &glyph, 1)
    var advance = CGSize.zero
    CTFontGetAdvancesForGlyphs(font, .horizontal, &glyph, &advance, 1)
    pixel = 1 / max(1, scale)
    self.fontSize = fontSize
    cellWidth = max(1, (advance.width * scale).rounded()) / max(1, scale)
    descent = (CTFontGetDescent(font) * scale).rounded() / max(1, scale)
    // No more: the lines of a frame have to meet.
    lineHeight =
      ((CTFontGetAscent(font) + CTFontGetDescent(font)) * scale).rounded() / max(1, scale)
  }

  /// How many characters fit.
  public func grid(in size: CGSize) -> (columns: Int, rows: Int) {
    // The machine takes no more than this either.
    (
      min(max(2, Int(size.width / cellWidth)), 400), min(max(1, Int(size.height / lineHeight)), 200)
    )
  }
}
