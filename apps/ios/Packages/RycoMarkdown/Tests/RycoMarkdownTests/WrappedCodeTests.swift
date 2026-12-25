import RycoDesign
import SwiftUI
import Testing

@testable import RycoMarkdown

@MainActor
struct WrappedCodeTests {
  private func height(_ code: String, width: CGFloat, wrapsCode: Bool) async -> CGFloat {
    let source = MarkdownSource(
      text: "```\n\(code)\n```", preservesLineBreaks: true, skills: [],
      typography: RycoTypography(), wrapsCode: wrapsCode)
    let document = MarkdownDocument()
    document.show(source.input(width: width))
    await document.settle()
    return document.segments[0].height(width: width)
  }

  @Test func aLongLineTakesMoreRoomOnlyWhenItWraps() async {
    let long = Array(repeating: "word", count: 60).joined(separator: " ")
    let single = await height("word", width: 353, wrapsCode: false)
    #expect(await height(long, width: 353, wrapsCode: false) == single)
    let wrapped = await height(long, width: 353, wrapsCode: true)
    #expect(wrapped > single)
    #expect(await height(long, width: 220, wrapsCode: true) > wrapped)
  }

  @Test func aShortLineIsTheSameBothWays() async {
    let scrolling = await height("let a = 1", width: 353, wrapsCode: false)
    #expect(await height("let a = 1", width: 353, wrapsCode: true) == scrolling)
  }
}
