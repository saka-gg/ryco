import RycoDesign
import SwiftUI

@testable import RycoMarkdown

enum Samples {
  /// What an agent writes after a change: headings, nested lists, code, a table, links.
  static let reply = text("reply")

  static func text(_ name: String) -> String {
    let url = Bundle.module.url(
      forResource: name, withExtension: "md", subdirectory: "Fixtures")!
    return try! String(contentsOf: url, encoding: .utf8)
  }

  /// `reply` over and over, up to `length` characters.
  static func long(_ length: Int) -> String {
    var text = ""
    var part = 1
    while text.count < length {
      text += reply.replacing("## What", with: "## Part \(part): what") + "\n"
      part += 1
    }
    return String(text.prefix(length))
  }

  static func typescript(lines count: Int) -> String {
    let code = GrammarTests.samples.first { $0.language == "typescript" }!.code
    let lines = code.split(separator: "\n", omittingEmptySubsequences: false)
    return (0..<count).map { String(lines[$0 % lines.count]) }.joined(separator: "\n")
  }

  static func input(_ text: String, width: CGFloat = 353) -> Composer.Input {
    MarkdownSource(
      text: text, preservesLineBreaks: true, skills: [], typography: RycoTypography()
    ).input(width: width)
  }
}

/// The text of a growing reply, `size` characters more each time.
func streamed(_ text: String, by size: Int) -> [String] {
  var versions: [String] = []
  var end = text.startIndex
  while end < text.endIndex {
    end = text.index(end, offsetBy: size, limitedBy: text.endIndex) ?? text.endIndex
    versions.append(String(text[..<end]))
  }
  return versions
}
