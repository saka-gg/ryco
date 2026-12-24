import CoreText
import Foundation
import SwiftUI
import Testing

@testable import RycoDesign

@Suite struct ColorTests {
  @Test func readsCSSNotation() throws {
    #expect(RycoRGBA(css: "#ffffff") == RycoRGBA(red: 1, green: 1, blue: 1))
    #expect(RycoRGBA(css: "#F00") == RycoRGBA(red: 1, green: 0, blue: 0))
    #expect(RycoRGBA(css: "#00ff0000") == RycoRGBA(red: 0, green: 1, blue: 0, alpha: 0))
    #expect(RycoRGBA(css: " rgb(0, 0, 255) ") == RycoRGBA(red: 0, green: 0, blue: 1))
    #expect(
      RycoRGBA(css: "rgba(51,0,0,0.98)") == RycoRGBA(red: 0.2, green: 0, blue: 0, alpha: 0.98))
  }

  @Test(arguments: [
    "", "#", "#ff", "#ggg", "#+12345", "red", "rgb(1,2)", "rgb(1,2,3,4,5)", "rgba(1,2,x,1)",
    "rgba(1,,2,3)", "rgba(256,0,0,1)", "rgba(0,0,0,1.5)", "hsl(1,2,3)", "rgb 1,2,3)",
  ])
  func refusesOtherText(css: String) {
    #expect(RycoRGBA(css: css) == nil)
  }

  /// Compares every token with the old app's stylesheet. Without that file (after the old app is
  /// removed) there is nothing left to compare with.
  @Test(.enabled(if: FileManager.default.fileExists(atPath: Self.stylesheet.path)))
  func matchesTheOldStylesheet() throws {
    let css = try String(contentsOf: Self.stylesheet, encoding: .utf8)
    let light = try #require(css.range(of: "@variant light"))
    let dark = try #require(css.range(of: "@variant dark"))
    let lightValues = Self.colors(in: css[light.upperBound..<dark.lowerBound])
    let darkValues = Self.colors(in: css[dark.upperBound...])
    let tokens = RycoColorToken.allCases.filter { $0.cssName != nil }

    #expect(Set(lightValues.keys) == Set(tokens.compactMap(\.cssName)))
    for token in tokens {
      let name = try #require(token.cssName)
      #expect(lightValues[name] == token.light, "\(name), light")
      #expect(darkValues[name] == token.dark, "\(name), dark")
    }
  }

  private static let stylesheet = URL(filePath: #filePath)
    .appending(path: "../../../../../../mobile/global.css").standardizedFileURL

  private static func colors(in css: Substring) -> [String: RycoRGBA] {
    let tailwind = ["var(--color-orange-700)": "#ca3500", "var(--color-orange-400)": "#ff8904"]
    return css.matches(of: /(--color-[\w-]+):\s*([^;]+);/).reduce(into: [:]) { colors, match in
      let value = String(match.2)
      colors[String(match.1)] = RycoRGBA(css: tailwind[value] ?? value)
    }
  }
}

@Suite struct TypographyTests {
  @Test func keepsTheScaleAtTheDefaultSize() {
    let typography = RycoTypography()
    for style in RycoTextStyle.allCases {
      #expect(typography.fontSize(style) == style.fontSize)
      #expect(typography.lineHeight(style) == style.lineHeight)
    }
    #expect(typography.codeSize == 12)
    #expect(typography.terminalSize == 10.5)
  }

  @Test func scalesWithTheBaseSize() {
    let small = RycoTypography(baseSize: 11)
    #expect(small.fontSize(.micro) == 8)
    #expect(small.lineHeight(.micro) == 10)
    #expect(small.fontSize(.body) == 11)
    #expect(small.lineHeight(.body) == 16)
    #expect(small.codeSize == 8)
    #expect(small.terminalSize == 7)

    let large = RycoTypography(baseSize: 22)
    #expect(large.fontSize(.footnote) == 19)
    #expect(large.fontSize(.display) == 41)
    #expect(large.codeSize == 17)
    #expect(large.terminalSize == 14)
  }

  @Test func keepsSizesInRange() {
    #expect(RycoTypography(baseSize: 4).baseSize == 11)
    #expect(RycoTypography(baseSize: 90).baseSize == 22)
    #expect(RycoTypography(baseSize: 15.6).baseSize == 16)
    #expect(RycoTypography(baseSize: .nan).baseSize == 16)
    #expect(RycoTypography(codeSize: 40, terminalSize: 1).codeSize == 18)
    #expect(RycoTypography(codeSize: 40, terminalSize: 1).terminalSize == 6)
  }

  @Test func keepsTheReadersOwnCodeSize() {
    let typography = RycoTypography(baseSize: 20, codeSize: 10, terminalSize: 9.5)
    #expect(typography.codeSize == 10)
    #expect(typography.terminalSize == 9.5)
  }

  @Test func followsDynamicType() {
    var environment = EnvironmentValues()
    environment.dynamicTypeSize = .xxxLarge
    #expect(environment.rycoTypography.fontSize(.body) == 16 * 1.353)
    environment.dynamicTypeSize = .accessibility5
    #expect(environment.rycoTypography.fontSize(.body) == 16 * 3.571)
    // Headings stop earlier.
    #expect(environment.rycoTypography.fontSize(.display) == 30 * 2.1)
    environment.rycoTypography = RycoTypography(baseSize: 20)
    #expect(environment.rycoTypography.baseSize == 20)
    #expect(environment.rycoTypography.dynamicTypeSize == .accessibility5)
  }

  @Test func neverRanksAHeadingBelowBodyText() {
    for size in DynamicTypeSize.allCases {
      var environment = EnvironmentValues()
      environment.dynamicTypeSize = size
      let sizes = [RycoTextStyle.body, .headline, .title, .largeTitle, .display]
        .map(environment.rycoTypography.fontSize)
      #expect(sizes == sizes.sorted(), "\(size)")
    }
  }

  @Test func derivesCodeAndMarkdownSizes() {
    let regular = RycoTypography()
    #expect(regular.codeSurface.rowHeight == 22)
    #expect(regular.codeSurface.lineNumberFontSize == 11)
    #expect(regular.markdown.headings == [21, 19, 17, 15, 15, 15])
    #expect(regular.markdown.codeBlock == 13)
    #expect(regular.markdown.codeBlockLineHeight == 19)
    let small = RycoTypography(baseSize: 11)
    #expect(small.codeSurface.rowHeight == 15)
    #expect(small.codeSurface.lineNumberFontSize == 8)
    #expect(small.markdown.headings == [16, 14, 13, 12, 12, 12])
    #expect(small.markdown.bodyLineHeight == 18)
  }

  @Test(arguments: RycoFontWeight.allCases)
  func shipsTheFace(weight: RycoFontWeight) {
    RycoFonts.register()
    let font = CTFontCreateWithName(weight.fontName as CFString, 16, nil)
    #expect(CTFontCopyPostScriptName(font) as String == weight.fontName)
  }

  @MainActor @Test(arguments: RycoTextStyle.allCases)
  func drawsTheLineHeight(style: RycoTextStyle) throws {
    func height(_ view: some View) throws -> CGFloat {
      try #require(ImageRenderer(content: view.fixedSize()).nsImage).size.height
    }
    #expect(abs(try height(Text("Ag").rycoFont(style)) - style.lineHeight) < 0.01)
    #expect(abs(try height(Text("Ag").rycoMono(style)) - style.lineHeight) < 0.01)
    // Lines cannot move closer than the font's own height, which the headline misses by 1 pt.
    #expect(abs(try height(Text("Ag\nAg\nAg").rycoFont(style)) - 3 * style.lineHeight) <= 6)
  }
}
