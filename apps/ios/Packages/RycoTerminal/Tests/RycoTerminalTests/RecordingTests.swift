import Foundation
import Testing

@testable import RycoTerminal

/// The engine against screens xterm.js recorded; `apps/ios/scripts/terminalFixtures.ts` writes
/// them.
struct RecordingTests {
  struct Recording: Decodable, CustomTestStringConvertible {
    struct Step: Decodable {
      let write: String?
      let columns: Int?
      let rows: Int?
    }
    struct Screen: Decodable, Equatable {
      struct Line: Decodable, Equatable {
        let characters: String
        let isWrapped: Bool
        let styles: String
      }
      let lines: [Line]
      let base: Int
      let x: Int
      let y: Int
      let isAlternate: Bool
      let replies: String
      let title: String
    }
    let name: String
    let columns: Int
    let rows: Int
    let scrollback: Int
    let steps: [Step]
    let expected: Screen
    var testDescription: String { name }
  }

  static let recorded: [Recording] = {
    let url = Bundle.module.url(forResource: "xterm", withExtension: "json", subdirectory: "Fixtures")
    return url.flatMap { try? load($0) } ?? []
  }()

  static func load(_ url: URL) throws -> [Recording] {
    try JSONDecoder().decode([Recording].self, from: Data(contentsOf: url))
  }

  @Test func hasRecordings() { #expect(Self.recorded.count > 80) }

  @Test(arguments: recorded)
  func sameScreen(_ recording: Recording) throws {
    if let difference = Self.difference(recording) { Issue.record("\(difference)") }
  }

  /// A few of a thousand differ through faults of xterm.js: with a screen of one row it writes to
  /// the row it just gave away, and joining rows it mixes up characters of several code points.
  @Test(.enabled(if: ProcessInfo.processInfo.environment["RYCO_TERMINAL_FIXTURES"] != nil))
  func sameScreenForGeneratedStreams() throws {
    let path = try #require(ProcessInfo.processInfo.environment["RYCO_TERMINAL_FIXTURES"])
    let recordings = try Self.load(URL(filePath: path))
    let differences = recordings.compactMap { recording in
      Self.difference(recording).map { "\(recording.name): \($0)" }
    }
    let summary = differences.prefix(12).joined(separator: "\n")
    #expect(differences.isEmpty, "\(differences.count) of \(recordings.count)\n\(summary)")
  }

  static func difference(_ recording: Recording) -> String? {
    var terminal = TerminalEmulator(
      columns: recording.columns, rows: recording.rows, scrollback: recording.scrollback,
      palette: .forTests)
    for step in recording.steps {
      if let output = step.write {
        terminal.write(output)
      } else if let columns = step.columns, let rows = step.rows {
        terminal.resize(columns: columns, rows: rows)
      }
    }
    let (expected, screen) = (recording.expected, terminal.recorded)
    if expected == screen { return nil }
    if expected.lines.count != screen.lines.count {
      return "\(screen.lines.count) rows instead of \(expected.lines.count)"
    }
    for (index, (want, got)) in zip(expected.lines, screen.lines).enumerated() where want != got {
      return "row \(index)\n  want \(want)\n  got  \(got)"
    }
    return "want \(expected.x),\(expected.y) \(expected.base) \(expected.replies.debugDescription)"
      + " got \(screen.x),\(screen.y) \(screen.base) \(screen.replies.debugDescription)"
  }
}

extension TerminalPalette {
  static let forTests = TerminalPalette(
    foreground: TerminalRGB(0xD9, 0xDD, 0xE5), background: TerminalRGB(0x0B, 0x0C, 0x0F),
    cursor: TerminalRGB(0x5E, 0xEA, 0xD4),
    ansi: (0..<16).map { TerminalRGB($0 * 16, $0 * 16, $0 * 16) })
}

extension TerminalEmulator {
  /// The screen in the words of the recordings.
  fileprivate var recorded: RecordingTests.Recording.Screen {
    .init(
      lines: (0..<lineCount).map { line($0).recorded }, base: screenStart, x: buffer.x,
      y: buffer.y, isAlternate: isAlternate, replies: replies, title: title)
  }
}

extension TerminalLine {
  fileprivate var recorded: RecordingTests.Recording.Screen.Line {
    var characters = ""
    var looks: [String] = []
    for (column, cell) in cells.enumerated() {
      characters += text(at: column) + (cell.width == 1 ? "|" : "\(cell.width)")
      looks.append(cell.recordedLook)
    }
    var styles: [String] = []
    var start = 0
    while start < looks.count {
      let end = looks[start...].firstIndex { $0 != looks[start] } ?? looks.count
      if looks[start] != ",," { styles.append("\(start)-\(end):\(looks[start])") }
      start = end
    }
    return .init(
      characters: characters, isWrapped: isWrapped, styles: styles.joined(separator: " "))
  }
}

extension Cell {
  fileprivate var recordedLook: String {
    func name(_ bits: UInt32) -> String {
      switch Attributes.color(bits) {
      case .standard: ""
      case .indexed(let index): "\(index)"
      case .rgb(let red, let green, let blue):
        "#\(UInt32(red) << 16 | UInt32(green) << 8 | UInt32(blue))"
      }
    }
    let marks: [(TerminalStyle, String)] = [
      (.bold, "b"), (.dim, "d"), (.italic, "i"), (.inverse, "r"), (.invisible, "h"),
      (.strikethrough, "s"), (.overline, "o"),
    ]
    var flags = marks.filter { style.contains($0.0) }.map(\.1).joined()
    if underline != .none { flags += "u\(underline.rawValue)" }
    return "\(name(attributes.foreground)),\(name(attributes.background)),\(flags)"
  }
}
