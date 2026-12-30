import Foundation
import Testing

@testable import RycoTerminal

private func terminal(
  _ output: String = "", columns: Int = 20, rows: Int = 6, scrollback: Int = 20
) -> TerminalEmulator {
  var terminal = TerminalEmulator(
    columns: columns, rows: rows, scrollback: scrollback, palette: .forTests)
  terminal.write(output)
  return terminal
}

struct EngineTests {
  @Test func copyIsAPicture() {
    var live = terminal("before")
    let picture = live
    live.write("\u{1B}[2J\u{1B}[Hafter")
    #expect(picture.wholeText == "before")
    #expect(live.wholeText == "after")
  }

  /// Output that means harm costs no more than other output.
  @Test func enormousRequestsStaySmall() {
    var live = terminal(columns: 40, rows: 20, scrollback: 5_000)
    for _ in 0..<500 { live.write("a\u{1B}[2147483647b") }
    #expect(live.lineCount <= 500 * 26)
    live.write("\u{1B}]4;" + String(repeating: "0;?;", count: 100_000) + "\u{7}")
    #expect(live.takeReplies().isEmpty)
    for _ in 0..<5_000 { live.write("\u{1B}[6n") }
    #expect(live.takeReplies().utf8.count < 5_000)
    live.write("\u{1B}[6n")
    #expect(live.takeReplies().hasSuffix("R"))
  }

  @Test func modifiersHeldForTheNextCharacter() {
    #expect(TerminalEmulator.input("c", .control) == "\u{3}")
    #expect(TerminalEmulator.input("C", .control) == "\u{3}")
    #expect(TerminalEmulator.input("[", .control) == "\u{1B}")
    #expect(TerminalEmulator.input("ä", .control) == "ä")
    #expect(TerminalEmulator.input("b", .option) == "\u{1B}b")
    #expect(TerminalEmulator.input("a\nb", []) == "a\rb")
    #expect(TerminalEmulator.input("", .option) == "")
  }

  @Test func linesKeepTheirNumbersWhileOldOnesLeave() {
    var live = terminal(scrollback: 10)
    live.write((1...12).map { "line \($0)\r\n" }.joined())
    let position = TerminalPosition(line: 9, column: 0)
    let end = TerminalPosition(line: 9, column: 20)
    #expect(live.text(in: position..<end) == "line 10")
    live.write((13...18).map { "line \($0)\r\n" }.joined())
    #expect(live.trimmedCount == 3)
    #expect(live.text(in: position..<end) == "line 10")
  }

  @Test func brokenLinesAreCopiedAsOne() {
    let live = terminal("a line that is longer than the screen\r\nand another")
    #expect(live.wholeText == "a line that is longer than the screen\nand another")
  }

  @Test func wordsAreFoundUnderAFinger() throws {
    let live = terminal("see src/app.ts, 日本語")
    let path = try #require(live.word(at: .init(line: 0, column: 6)))
    #expect(live.text(in: path) == "src/app.ts")
    let wide = try #require(live.word(at: .init(line: 0, column: 19)))
    #expect(live.text(in: wide) == "日本")
    #expect(live.word(at: .init(line: 90, column: 0)) == nil)
  }

  @Test func colorsAreSetReadAndRestored() {
    var live = terminal("\u{1B}]11;?\u{7}\u{1B}]4;1;#ff0000;1;?\u{7}\u{1B}]10;rgb:f/8/0\u{1B}\\")
    #expect(
      live.takeReplies()
        == "\u{1B}]11;rgb:0b0b/0c0c/0f0f\u{1B}\\\u{1B}]4;1;rgb:ffff/0000/0000\u{1B}\\")
    #expect(live.takeReplies().isEmpty)
    #expect(live.palette[.foreground] == TerminalRGB(255, 136, 0))
    live.write("\u{1B}]110\u{7}\u{1B}]104\u{7}")
    #expect(live.palette == .forTests)
    #expect(live.palette[.indexed(196)] == TerminalRGB(255, 0, 0))
    #expect(live.palette[.indexed(244)] == TerminalRGB(128, 128, 128))
  }

  @Test func keysFollowTheProgram() {
    var live = terminal()
    #expect(live.input(.up) == "\u{1B}[A")
    #expect(live.input(.left, [.option]) == "\u{1B}[1;3D")
    #expect(live.input(.tab, [.shift]) == "\u{1B}[Z")
    #expect(live.input(.function(5)) == "\u{1B}[15~")
    #expect(live.input(focused: true).isEmpty)
    live.write("\u{1B}[?1h\u{1B}[?1004h")
    #expect(live.input(.up) == "\u{1B}OA")
    #expect(live.input(focused: false) == "\u{1B}[O")
  }

  @Test func aFingerScrollsProgramsThatHaveTheScreen() {
    var live = terminal()
    #expect(!live.scrollsItself)
    live.write("\u{1B}[?1049h")
    #expect(live.input(scrolling: -2, column: 3, row: 1) == "\u{1B}[A\u{1B}[A")
    live.write("\u{1B}[?1000h\u{1B}[?1006h")
    #expect(live.input(scrolling: 1, column: 3, row: 1) == "\u{1B}[<65;4;2M")
  }

  @Test func aFrameIsHeldUntilItIsDone() {
    var live = terminal("\u{1B}[?2026h")
    #expect(live.modes.isHoldingFrame)
    live.write("\u{1B}[?2026l")
    #expect(!live.modes.isHoldingFrame)
  }

  @Test func hugeNumbersEndQuickly() {
    var live = terminal("abc")
    for final in "@ABCDEFGILMPSTXZ`abdegr" { live.write("\u{1B}[2147483647\(final)") }
    for final in ["' }", "'~", " @", " A"] { live.write("\u{1B}[99999999999\(final)") }
    #expect(live.lineCount >= 6)
  }

  @Test func marksDoNotPileUpWithoutEnd() {
    let marks = String(repeating: "\u{301}", count: 3_000)
    let live = terminal("a\(marks)\u{1B}[100000b", columns: 80, rows: 24)
    #expect(live.line(live.cursorLine).text(at: 0).unicodeScalars.count == 32)
  }

  /// Nothing a program can send may stop the app.
  @Test func survivesNoise() {
    var random = Seeded(state: 42)
    let pieces = [
      "\u{1B}[", "\u{1B}]", "\u{1B}P", ";", ":", "?", "$", "'", "\u{1B}", "\u{9B}", "日", "a", "é",
      "\u{301}", "👍", "\n", "\r", "\t", "\u{8}", "\u{E}", "\u{FEFF}", "\u{10FFFF}", " ",
    ]
    for _ in 0..<150 {
      var live = terminal(
        columns: .random(in: 1...30, using: &random), rows: .random(in: 1...8, using: &random),
        scrollback: .random(in: 0...12, using: &random))
      for _ in 0..<80 {
        var output = ""
        for _ in 0..<Int.random(in: 1...30, using: &random) {
          switch Int.random(in: 0..<4, using: &random) {
          case 0: output += pieces.randomElement(using: &random) ?? ""
          case 1: output += "\u{1B}[\(Int.random(in: 0...40, using: &random))"
          default:
            output.unicodeScalars.append(Unicode.Scalar(UInt8.random(in: 0x20...0x7E, using: &random)))
          }
        }
        live.write(output)
        if Int.random(in: 0..<6, using: &random) == 0 {
          live.resize(
            columns: .random(in: 1...30, using: &random), rows: .random(in: 1...8, using: &random))
        }
        _ = live.takeReplies()
        _ = live.wholeText
        #expect(live.cursorLine < live.lineCount)
        #expect(live.lineCount >= live.rows)
      }
    }
  }
}

/// The same numbers every time.
private struct Seeded: RandomNumberGenerator {
  var state: UInt64
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var value = state
    value = (value ^ value >> 30) &* 0xBF58_476D_1CE4_E5B9
    value = (value ^ value >> 27) &* 0x94D0_49BB_1331_11EB
    return value ^ value >> 31
  }
}
