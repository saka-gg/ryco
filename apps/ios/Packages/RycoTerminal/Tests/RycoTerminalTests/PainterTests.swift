import CoreGraphics
import Foundation
import ImageIO
import Testing

@testable import RycoTerminal

/// Lines painted one under the other, as the screen puts them.
private struct Painting {
  let metrics: TerminalMetrics
  let scale: Int
  let width: Int
  private let pixels: [UInt8]
  let image: CGImage

  init(_ terminal: TerminalEmulator, fontSize: CGFloat, scale: Int = 3, shows cursor: Bool = false)
    throws
  {
    self.scale = scale
    metrics = TerminalMetrics(fontSize: fontSize, scale: CGFloat(scale))
    let painter = TerminalPainter(metrics)
    let row = Int((metrics.lineHeight * CGFloat(scale)).rounded())
    width = Int((metrics.cellWidth * CGFloat(scale)).rounded()) * terminal.columns
    let height = row * terminal.lineCount
    let context = try #require(
      CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.translateBy(x: 0, y: CGFloat(height))
    context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
    for line in 0..<terminal.lineCount {
      let mark =
        cursor && line == terminal.cursorLine
        ? TerminalCursorMark(column: terminal.cursorColumn, shape: .block, isFilled: true) : nil
      context.saveGState()
      context.translateBy(x: 0, y: CGFloat(line) * metrics.lineHeight)
      context.clip(
        to: CGRect(
          x: 0, y: 0, width: CGFloat(width) / CGFloat(scale), height: metrics.lineHeight))
      painter.draw(
        terminal.line(line), terminal.palette, cursor: mark, in: context,
        width: CGFloat(width) / CGFloat(scale))
      context.restoreGState()
    }
    image = try #require(context.makeImage())
    let data = try #require(context.data)
    pixels = Array(
      UnsafeRawBufferPointer(start: data, count: width * height * 4).bindMemory(to: UInt8.self))
  }

  var height: Int { pixels.count / 4 / width }
  func pixel(_ x: Int, _ y: Int) -> TerminalRGB {
    let at = (y * width + x) * 4
    return TerminalRGB(pixels[at], pixels[at + 1], pixels[at + 2])
  }
}

/// Every size a pinch can set.
private let sizes = Array(stride(from: 6.0, through: 14, by: 0.5))

struct PainterTests {
  private func terminal(_ output: String, columns: Int, rows: Int) -> TerminalEmulator {
    var terminal = TerminalEmulator(columns: columns, rows: rows, palette: .forTests)
    terminal.write(output)
    return terminal
  }

  /// Bars and pictures of blocks have no seams.
  @Test(arguments: sizes) func blocksMeet(size: Double) throws {
    let screen = terminal("▄▄▄▄\r\n████\r\n▀▀▀▀", columns: 4, rows: 3)
    let painting = try Painting(screen, fontSize: size)
    let front = screen.palette[.foreground]
    for y in (painting.height / 6 + 1)..<(painting.height * 5 / 6 - 1) {
      for x in 0..<painting.width { try #require(painting.pixel(x, y) == front) }
    }
  }

  /// The lines of a frame go on from character to character and from line to line.
  @Test(arguments: sizes) func framesMeet(size: Double) throws {
    let screen = terminal("─────\r\n  │  \r\n  │  \r\n  │  ", columns: 5, rows: 4)
    let painting = try Painting(screen, fontSize: size)
    let back = screen.palette[.background]
    let row = painting.height / 4
    for x in 0..<painting.width {
      #expect((0..<row).contains { painting.pixel(x, $0) != back }, "column \(x)")
    }
    for y in row..<painting.height {
      #expect((0..<painting.width).contains { painting.pixel($0, y) != back }, "row \(y)")
    }
  }

  @Test func colorsFillTheirCells() throws {
    let screen = terminal(
      "\u{1B}[48;2;10;20;30m \u{1B}[7;38;2;200;100;50m \u{1B}[0m ", columns: 3, rows: 1)
    let painting = try Painting(screen, fontSize: 10, shows: true)
    let (cell, middle) = (painting.width / 3, painting.height / 2)
    #expect(painting.pixel(cell / 2, middle) == TerminalRGB(10, 20, 30))
    #expect(painting.pixel(cell + cell / 2, middle) == TerminalRGB(200, 100, 50))
    // The caret waits at the last column.
    #expect(painting.pixel(2 * cell + cell / 2, middle) == screen.palette[.cursor])
  }

  /// A letter of another font, and an emoji, leave the ones after them where they belong.
  @Test func columnsHoldAfterOtherFonts() throws {
    let plain = try Painting(terminal("      |", columns: 8, rows: 1), fontSize: 10)
    let mixed = try Painting(terminal("日👍 \u{1B}[7G|", columns: 8, rows: 1), fontSize: 10)
    let cell = plain.width / 8
    for y in 0..<plain.height {
      for x in (6 * cell)..<plain.width {
        try #require(plain.pixel(x, y) == mixed.pixel(x, y))
      }
    }
  }

  @Test func hiddenTextIsNotPainted() throws {
    let screen = terminal("\u{1B}[8msecret", columns: 6, rows: 1)
    let painting = try Painting(screen, fontSize: 10)
    let back = screen.palette[.background]
    for y in 0..<painting.height {
      for x in 0..<painting.width { try #require(painting.pixel(x, y) == back) }
    }
  }

  /// A picture to look at, when asked for one.
  @Test(.enabled(if: ProcessInfo.processInfo.environment["RYCO_TERMINAL_PICTURE"] != nil))
  func picture() throws {
    let environment = ProcessInfo.processInfo.environment
    let output = try String(
      contentsOfFile: try #require(environment["RYCO_TERMINAL_OUTPUT"]), encoding: .utf8)
    let screen = terminal(
      output.replacingOccurrences(of: "\n", with: "\r\n"), columns: 60, rows: 30)
    let url = URL(filePath: try #require(environment["RYCO_TERMINAL_PICTURE"]))
    let file = try #require(
      CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil))
    CGImageDestinationAddImage(file, try Painting(screen, fontSize: 10).image, nil)
    #expect(CGImageDestinationFinalize(file))
  }
}
