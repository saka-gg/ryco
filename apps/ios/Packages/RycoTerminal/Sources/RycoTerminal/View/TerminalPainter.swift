import CoreText
import Foundation

/// Where the program types, as it looks on its line.
struct TerminalCursorMark: Equatable {
  var column: Int
  var shape: TerminalEmulator.CursorShape
  /// The keyboard types here; otherwise only an outline shows.
  var isFilled: Bool
}

/// Draws lines of a terminal: the backgrounds first, then the letters in as few calls as their
/// colors allow.
final class TerminalPainter {
  let metrics: TerminalMetrics

  private enum Drawing {
    case glyph(CGGlyph)
    /// Another font's, and how much smaller it has to be to stay in its columns.
    case line(CTLine, scale: CGFloat)
  }

  private struct DrawingKey: Hashable {
    let text: String
    let font: Int
    let width: Int
    /// Only letters of other fonts carry their color with them.
    var color: TerminalRGB?
  }

  private let fonts: [CTFont]
  /// By code point, for each font.
  private let ascii: [[CGGlyph]]
  private var drawings: [DrawingKey: Drawing] = [:]
  private var colors: [TerminalRGB: CGColor] = [:]

  /// A program that prints every character there is must not fill the memory with them.
  private static let mostKept = 2_000

  init(_ metrics: TerminalMetrics) {
    self.metrics = metrics
    fonts = TerminalMetrics.fontNames.map {
      CTFontCreateWithName($0 as CFString, metrics.fontSize, nil)
    }
    ascii = fonts.map { font in
      var characters = (0..<128).map { UniChar($0) }
      var glyphs = [CGGlyph](repeating: 0, count: 128)
      CTFontGetGlyphsForCharacters(font, &characters, &glyphs, 128)
      return glyphs
    }
  }

  func color(_ rgb: TerminalRGB) -> CGColor {
    if let color = colors[rgb] { return color }
    if colors.count > Self.mostKept { colors = [:] }
    let color = CGColor(
      srgbRed: CGFloat(rgb.red) / 255, green: CGFloat(rgb.green) / 255,
      blue: CGFloat(rgb.blue) / 255, alpha: 1)
    colors[rgb] = color
    return color
  }

  private struct Look: Equatable {
    var front: TerminalRGB
    /// Nil is the screen's own.
    var back: TerminalRGB?
    var font: Int
  }

  private func look(_ attributes: Attributes, _ palette: TerminalPalette) -> Look {
    let (front, back) = (attributes.foreground, attributes.background)
    let isBold = front & Attributes.Foreground.bold != 0
    func rgb(_ color: TerminalColor, standard: TerminalPalette.Slot, brightens: Bool) -> TerminalRGB
    {
      switch color {
      case .standard: palette[standard]
      // Bold makes the first eight colors bright ones, as it always has.
      case .indexed(let index): palette[.indexed(brightens && index < 8 ? index + 8 : index)]
      case .rgb(let red, let green, let blue): TerminalRGB(red, green, blue)
      }
    }
    var letter = rgb(Attributes.color(front), standard: .foreground, brightens: isBold)
    let surface = Attributes.color(back)
    var behind: TerminalRGB? =
      surface == .standard ? nil : rgb(surface, standard: .background, brightens: false)
    if front & Attributes.Foreground.inverse != 0 {
      (letter, behind) = (behind ?? palette[.background], letter)
    }
    if back & Attributes.Background.dim != 0 {
      letter = letter.mixed(with: behind ?? palette[.background])
    }
    let isItalic = back & Attributes.Background.italic != 0
    return Look(front: letter, back: behind, font: (isBold ? 1 : 0) + (isItalic ? 2 : 0))
  }

  /// Letters of one font and color, on their way to the screen together.
  private struct Run {
    var font = 0
    var color: TerminalRGB?
    var glyphs: [CGGlyph] = []
    var places: [CGPoint] = []
  }

  private func flush(_ run: inout Run, in context: CGContext) {
    guard let color = run.color, !run.glyphs.isEmpty else { return }
    context.setFillColor(self.color(color))
    CTFontDrawGlyphs(fonts[run.font], run.glyphs, run.places, run.glyphs.count, context)
    run.glyphs.removeAll(keepingCapacity: true)
    run.places.removeAll(keepingCapacity: true)
  }

  /// Draws a line into a context whose origin is the line's upper left corner, y down.
  func draw(
    _ line: TerminalLine, _ palette: TerminalPalette, cursor: TerminalCursorMark?,
    in context: CGContext, width: CGFloat
  ) {
    let (cell, height) = (metrics.cellWidth, metrics.lineHeight)
    context.setFillColor(color(palette[.background]))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.saveGState()
    defer { context.restoreGState() }
    context.translateBy(x: 0, y: height)
    context.scaleBy(x: 1, y: -1)
    context.textMatrix = .identity

    var attributes = Attributes()
    var style = look(attributes, palette)
    var run = Run()
    var marks: [(column: Int, width: Int, look: Look)] = []
    var area: (start: Int, end: Int, color: TerminalRGB)?

    func paintArea() {
      guard let done = area else { return }
      context.setFillColor(color(done.color))
      context.fill(
        CGRect(
          x: CGFloat(done.start) * cell, y: 0, width: CGFloat(done.end - done.start) * cell,
          height: height))
      area = nil
    }

    // Backgrounds: a letter may reach into its neighbor's column.
    for (column, value) in line.cells.enumerated() {
      if value.attributes != attributes {
        attributes = value.attributes
        style = look(attributes, palette)
      }
      if let back = style.back {
        if area?.color == back, area?.end == column {
          area?.end = column + 1
        } else {
          paintArea()
          area = (column, column + 1, back)
        }
      }
    }
    paintArea()

    let covered = cursor.flatMap { $0.shape == .block && $0.isFilled ? $0.column : nil }
    if let covered {
      let columns = max(1, line.width(at: covered))
      context.setFillColor(color(palette[.cursor]))
      context.fill(
        CGRect(x: CGFloat(covered) * cell, y: 0, width: CGFloat(columns) * cell, height: height))
    }

    let baseline = metrics.descent
    for (column, value) in line.cells.enumerated() {
      if value.attributes != attributes {
        attributes = value.attributes
        style = look(attributes, palette)
      }
      var look = style
      if column == covered { look.front = palette[.background] }
      if hasMarks(attributes) { marks.append((column, value.width, look)) }
      guard value.hasContent, attributes.foreground & Attributes.Foreground.invisible == 0 else {
        continue
      }
      let code = value.isCombined ? UInt32.max : value.content & Cell.codePoint
      if code == 0x20 { continue }
      let x = CGFloat(column) * cell
      if (0x2580...0x259F).contains(code) {
        flush(&run, in: context)
        context.setFillColor(color(look.front))
        block(code, at: x, in: context)
        continue
      }
      let glyph: CGGlyph
      if code < 128 {
        glyph = ascii[look.font][Int(code)]
      } else {
        // An emoji in one column is tiny; into an empty one beside it, it may reach.
        let isAlone =
          value.width == 1 && column + 1 < line.cells.count && isBlank(line.cells[column + 1])
        switch drawing(line.text(at: column), look, width: isAlone ? 2 : value.width) {
        case .glyph(let known): glyph = known
        case .line(let text, let scale):
          flush(&run, in: context)
          context.saveGState()
          context.translateBy(x: x, y: baseline)
          context.scaleBy(x: scale, y: scale)
          context.textPosition = .zero
          CTLineDraw(text, context)
          context.restoreGState()
          // Not part of what was just restored, and it would move every letter after this one.
          context.textPosition = .zero
          continue
        }
      }
      if run.font != look.font || run.color != look.front {
        flush(&run, in: context)
        run.font = look.font
        run.color = look.front
      }
      run.glyphs.append(glyph)
      run.places.append(CGPoint(x: x, y: baseline))
    }
    flush(&run, in: context)
    for mark in marks where mark.width > 0 {
      self.mark(
        line.cells[mark.column], from: CGFloat(mark.column) * cell,
        width: CGFloat(mark.width) * cell, mark.look, palette, in: context)
    }
    if let cursor, covered == nil {
      outline(cursor, columns: max(1, line.width(at: cursor.column)), palette, in: context)
    }
  }

  private func isBlank(_ cell: Cell) -> Bool {
    cell.width == 1 && (!cell.hasContent || cell.content & Cell.codePoint == 0x20)
  }

  private func outline(
    _ cursor: TerminalCursorMark, columns: Int, _ palette: TerminalPalette, in context: CGContext
  ) {
    let cell = CGRect(
      x: CGFloat(cursor.column) * metrics.cellWidth, y: 0,
      width: CGFloat(columns) * metrics.cellWidth, height: metrics.lineHeight)
    context.setFillColor(color(palette[.cursor]))
    let thickness = max(1, 2 * metrics.pixel)
    switch cursor.shape {
    case .block:
      context.setStrokeColor(color(palette[.cursor]))
      context.stroke(cell.insetBy(dx: metrics.pixel, dy: metrics.pixel), width: 2 * metrics.pixel)
    case .underline:
      context.fill(CGRect(x: cell.minX, y: 0, width: cell.width, height: thickness))
    case .bar: context.fill(CGRect(x: cell.minX, y: 0, width: thickness, height: cell.height))
    }
  }

  private func drawing(_ text: String, _ look: Look, width: Int) -> Drawing {
    let key = DrawingKey(text: text, font: look.font, width: width)
    var colored = key
    colored.color = look.front
    if let known = drawings[key] ?? drawings[colored] { return known }
    if text.utf16.count <= 2, text.unicodeScalars.count == 1 {
      var characters = Array(text.utf16)
      var glyphs = [CGGlyph](repeating: 0, count: characters.count)
      if CTFontGetGlyphsForCharacters(fonts[look.font], &characters, &glyphs, characters.count) {
        return keep(.glyph(glyphs[0]), as: key)
      }
    }
    let attributes: [CFString: Any] = [
      kCTFontAttributeName: fonts[look.font],
      kCTForegroundColorAttributeName: color(look.front),
    ]
    let line = CTLineCreateWithAttributedString(
      CFAttributedStringCreate(nil, text as CFString, attributes as CFDictionary))
    let natural = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
    let room = CGFloat(max(1, width)) * metrics.cellWidth
    return keep(.line(line, scale: natural > room ? room / natural : 1), as: colored)
  }

  private func keep(_ drawing: Drawing, as key: DrawingKey) -> Drawing {
    if drawings.count > Self.mostKept { drawings = [:] }
    drawings[key] = drawing
    return drawing
  }

  // MARK: Lines and blocks

  private func hasMarks(_ attributes: Attributes) -> Bool {
    let front = Attributes.Foreground.underline | Attributes.Foreground.strikethrough
    return attributes.foreground & front != 0
      || attributes.background & Attributes.Background.overline != 0
  }

  private func mark(
    _ cell: Cell, from x: CGFloat, width: CGFloat, _ look: Look, _ palette: TerminalPalette,
    in context: CGContext
  ) {
    let thickness = max(metrics.pixel, (metrics.fontSize / 14).rounded(.up) * metrics.pixel)
    let style = cell.style
    func rule(_ y: CGFloat) {
      context.fill(CGRect(x: x, y: y, width: width, height: thickness))
    }
    context.setFillColor(color(look.front))
    if style.contains(.strikethrough) { rule(metrics.descent + metrics.fontSize * 0.28) }
    if style.contains(.overline) { rule(metrics.lineHeight - thickness) }
    let own: TerminalRGB? =
      switch Attributes.color(cell.attributes.underline) {
      case .standard: nil
      case .indexed(let index): palette[.indexed(index)]
      case .rgb(let red, let green, let blue): TerminalRGB(red, green, blue)
      }
    if let own { context.setFillColor(color(own)) }
    let y = max(0, metrics.descent - 2 * thickness - metrics.pixel)
    switch cell.underline {
    case .none: break
    case .single: rule(y)
    case .double:
      rule(y)
      rule(max(0, y - 2 * thickness))
    case .dotted, .dashed:
      let length = cell.underline == .dotted ? thickness : width / 3
      for start in stride(from: x, to: x + width - length / 2, by: 2 * length) {
        context.fill(CGRect(x: start, y: y, width: length, height: thickness))
      }
    case .curly:
      context.saveGState()
      context.setStrokeColor(color(own ?? look.front))
      context.setLineWidth(thickness)
      let quarter = width / 4
      context.move(to: CGPoint(x: x, y: y))
      context.addLine(to: CGPoint(x: x + quarter, y: y + 2 * thickness))
      context.addLine(to: CGPoint(x: x + 3 * quarter, y: max(0, y - 2 * thickness)))
      context.addLine(to: CGPoint(x: x + width, y: y))
      context.strokePath()
      context.restoreGState()
    }
  }

  /// Blocks fill their column to the edge. A font leaves gaps between them, and what programs draw
  /// with blocks falls apart.
  private func block(_ code: UInt32, at x: CGFloat, in context: CGContext) {
    let (width, height) = (metrics.cellWidth, metrics.lineHeight)
    /// In eighths of the column, from its lower left corner.
    func fill(_ left: CGFloat, _ bottom: CGFloat, _ right: CGFloat, _ top: CGFloat) {
      func pixels(_ value: CGFloat) -> CGFloat {
        (value / metrics.pixel).rounded() * metrics.pixel
      }
      let start = pixels(width * left / 8)
      let low = pixels(height * bottom / 8)
      context.fill(
        CGRect(
          x: x + start, y: low, width: max(metrics.pixel, pixels(width * right / 8) - start),
          height: max(metrics.pixel, pixels(height * top / 8) - low)))
    }
    switch code {
    case 0x2580: fill(0, 4, 8, 8)
    case 0x2581...0x2588: fill(0, 0, 8, CGFloat(code - 0x2580))
    case 0x2589...0x258F: fill(0, 0, CGFloat(0x2590 - code), 8)
    case 0x2590: fill(4, 0, 8, 8)
    case 0x2591...0x2593:
      context.saveGState()
      context.setAlpha(CGFloat(code - 0x2590) / 4)
      fill(0, 0, 8, 8)
      context.restoreGState()
    case 0x2594: fill(0, 7, 8, 8)
    case 0x2595: fill(7, 0, 8, 8)
    default:
      // Upper left, upper right, lower left, lower right.
      let quarters: [UInt8] = [
        0b0010, 0b0001, 0b1000, 0b1011, 0b1001, 0b1110, 0b1101, 0b0100, 0b0110, 0b0111,
      ]
      let quarter = quarters[Int(code - 0x2596)]
      if quarter & 0b1000 != 0 { fill(0, 4, 4, 8) }
      if quarter & 0b0100 != 0 { fill(4, 4, 8, 8) }
      if quarter & 0b0010 != 0 { fill(0, 0, 4, 4) }
      if quarter & 0b0001 != 0 { fill(4, 0, 8, 4) }
    }
  }
}

extension TerminalRGB {
  fileprivate func mixed(with other: TerminalRGB) -> TerminalRGB {
    func middle(_ one: UInt8, _ two: UInt8) -> UInt8 { UInt8((Int(one) + Int(two)) / 2) }
    return TerminalRGB(
      middle(red, other.red), middle(green, other.green), middle(blue, other.blue))
  }
}
