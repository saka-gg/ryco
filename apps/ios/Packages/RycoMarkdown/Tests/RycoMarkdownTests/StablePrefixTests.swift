import Testing

@testable import RycoMarkdown

/// The cases of the Expo app's `markdownStablePrefix.test.ts`, and the ones this version adds.
struct StablePrefixTests {
  /// The text after the boundary, which is what is still parsed for every update.
  private func tail(_ text: String) -> String {
    String(decoding: Array(text.utf8)[end(text)...], as: UTF8.self)
  }

  private func end(_ text: String) -> Int {
    var prefix = StablePrefix()
    prefix.advance(in: Array(text.utf8))
    return prefix.end
  }

  @Test func endsFinishedParagraphsAtTheNextBlock() {
    #expect(tail("One.\n\nTwo.\n\nThree is still gro") == "Two.\n\nThree is still gro")
    #expect(tail("One.\n\nTwo.\n\nThree.\n") == "Three.\n")
  }

  @Test func doesNotJudgeALineThatMayGrow() {
    #expect(end("One.\n\n1") == 0)
  }

  @Test func keepsAListOpenAcrossBlankLines() {
    let list = "- a\n- b\n\n- c\n\n  continued\n"
    #expect(tail(list) == list)
    #expect(tail("\(list)\nAfter.\n") == "After.\n")
    #expect(tail("Intro.\n\n- a\n- b\n") == "- a\n- b\n")
  }

  @Test func endsAfterAHeading() {
    #expect(tail("## Changes\n- a\n- b\n") == "- a\n- b\n")
  }

  @Test func neverSplitsAFence() {
    let fenced = "Intro.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n"
    #expect(tail(fenced) == "```ts\nconst a = 1;\n\nconst b = 2;\n")
    #expect(tail("\(fenced)```\nAfter.\n") == "After.\n")
    let nested = "- item\n  ```\n  code\n  ```\n  more\n"
    #expect(tail(nested) == nested)
  }

  @Test func stopsBeforeHTML() {
    #expect(
      tail("Intro.\n\n<details>\n\nhidden\n\n</details>\n\nAfter.\n")
        == "<details>\n\nhidden\n\n</details>\n\nAfter.\n")
  }

  @Test func doesNotSplitATextWithADefinition() {
    #expect(end("See [docs].\n\nMore.\n\n[docs]: https://x.test\n") == 0)
  }

  /// `[key: string]: string` is everyday TypeScript.
  @Test func ignoresWhatLooksLikeADefinitionInCode() {
    #expect(tail("```ts\ntype A = { [key: string]: string }\n```\nAfter.\n") == "After.\n")
  }

  @Test func resumesWithTheSameResult() {
    let text = Array("One.\n\n## Two\n- a\n\nThree.\n\n```\nx\n```\nFour.\n\nFive".utf8)
    var resumed = StablePrefix()
    for end in 1...text.count {
      resumed.advance(in: text[..<end])
      var whole = StablePrefix()
      whole.advance(in: text[..<end])
      #expect(resumed.end == whole.end)
    }
  }
}
