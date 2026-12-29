import Foundation
import RycoDesign

/// A stretch of one line in one color, for code this package does not lay out itself, such as a
/// diff.
public struct RycoCodeRun: Hashable, Sendable {
  /// Where it ends, in UTF-8 bytes from the start of the line.
  public let end: Int
  /// `0xRRGGBBAA`
  public let light: UInt32
  public let dark: UInt32
}

public enum RycoCodeColors {
  /// The colors of every line, on a worker; plain lines, and every line of a language without a
  /// grammar, have no runs. Nil once the task is cancelled.
  public static func runs(of lines: [String], language: String) async -> [[RycoCodeRun]]? {
    let work = Task.detached(priority: .userInitiated) { () -> [[RycoCodeRun]]? in
      let code = Array(lines.joined(separator: "\n").utf8)
      let session = Highlighter.Session(language: language)
      while !session.update(code, until: .now + .milliseconds(30)) {
        if Task.isCancelled { return nil }
        await Task.yield()
      }
      return session.lines.map { line in
        line.map { RycoCodeRun(end: $0.end, light: $0.style.light, dark: $0.style.dark) }
      }
    }
    return await withTaskCancellationHandler {
      await work.value
    } onCancel: {
      work.cancel()
    }
  }

  /// A stretch of a whole text in one color, for a view that lays out its text itself.
  public struct Run: Sendable {
    /// In UTF-16 units of the whole text.
    public let range: NSRange
    public let color: RycoPlatformColor
  }

  /// Colors `text` off the main thread and hands out the runs as they are found, top to bottom.
  /// Nothing comes for a language without a grammar. Dropping the stream stops the work.
  public static func runs(in text: String, language: String) -> AsyncStream<[Run]> {
    AsyncStream { continuation in
      let work = Task.detached(priority: .userInitiated) {
        let bytes = Array(text.utf8)
        let session = Highlighter.Session(language: language)
        var cursor = Cursor(bytes: bytes)
        while !Task.isCancelled {
          let isComplete = session.update(bytes, until: .now + .milliseconds(40))
          let count = isComplete ? session.lines.count : session.settledCount
          let runs = cursor.runs(of: session.lines, upTo: count)
          if !runs.isEmpty { continuation.yield(runs) }
          if isComplete { break }
          await Task.yield()
        }
        continuation.finish()
      }
      continuation.onTermination = { _ in work.cancel() }
    }
  }

  /// Goes through the lines once, turning the highlighter's bytes into UTF-16 units.
  private struct Cursor {
    let bytes: [UInt8]
    private var line = 0
    private var byte = 0
    private var unit = 0
    private var colors: [CodeStyle: RycoPlatformColor] = [:]

    init(bytes: [UInt8]) { self.bytes = bytes }

    mutating func runs(of lines: [[CodeToken]], upTo count: Int) -> [Run] {
      var runs: [Run] = []
      while line < count {
        let end = bytes[byte...].firstIndex(of: UInt8(ascii: "\n")) ?? bytes.endIndex
        var position = byte
        for token in lines[line] {
          let tokenEnd = min(byte + token.end, end)
          guard tokenEnd > position else { continue }
          let length = Self.units(bytes[position..<tokenEnd])
          runs.append(
            Run(range: NSRange(location: unit, length: length), color: color(token.style)))
          unit += length
          position = tokenEnd
        }
        unit += Self.units(bytes[position..<end])
        line += 1
        guard end < bytes.endIndex else { break }
        byte = end + 1
        unit += 1
      }
      return runs
    }

    private mutating func color(_ style: CodeStyle) -> RycoPlatformColor {
      if let color = colors[style] { return color }
      let color = RycoPlatformColor.dynamic(light: style.light, dark: style.dark)
      colors[style] = color
      return color
    }

    /// Each character's first byte counts one unit, and one of four bytes takes a pair.
    private static func units(_ bytes: ArraySlice<UInt8>) -> Int {
      bytes.reduce(0) { $0 + ($1 & 0xC0 == 0x80 ? 0 : $1 >= 0xF0 ? 2 : 1) }
    }
  }
}
