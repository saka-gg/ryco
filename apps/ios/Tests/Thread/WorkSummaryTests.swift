import RycoDesign
import SwiftUI
import Testing

@testable import Ryco

/// Which of the core's labels a line of work shows: compared with a line that has only that one.
@MainActor @Suite struct WorkSummaryTests {
  private static let command = [
    "Ran cd launcher && python3 - <<'EOF' p='src-tauri/src/main.rs'…",
    "Ran cd launcher && python3 - <<'EOF' p='src-tauri/…",
    "Ran cd launcher && python3…",
    "Ran cd launcher…",
    "Ran cd…",
    "Ran…",
  ]
  private static let labels = [
    "Ran 1 command · edited 1 file · ran 33 agent tasks · used 4 tools",
    "Ran 1 command · edited 1 file · ran 33 agent tasks",
    "Ran 1 command · edited 1 file",
    "Ran 1 command",
  ]

  private func picture(_ labels: [String], width: CGFloat, size: DynamicTypeSize) throws -> Data {
    let renderer = ImageRenderer(
      content: WorkSummary(labels: labels, trailingLabel: "10m 29s")
        .frame(width: width)
        .rycoRoot()
        .environment(\.dynamicTypeSize, size))
    return try #require(renderer.uiImage?.pngData())
  }

  @Test(arguments: [
    (width: 600, size: DynamicTypeSize.large, label: 0),
    (width: 380, size: .large, label: 1),
    (width: 280, size: .large, label: 2),
    (width: 160, size: .large, label: 3),
    (width: 340, size: .accessibility5, label: 3),
  ])
  func dropsWholePartsUntilTheLineFits(width: Int, size: DynamicTypeSize, label: Int) throws {
    let shown = try picture(Self.labels, width: CGFloat(width), size: size)
    let matches = try Self.labels.indices.filter {
      try picture([Self.labels[$0]], width: CGFloat(width), size: size) == shown
    }
    #expect(matches == [label])
  }

  @Test(arguments: [DynamicTypeSize.large, .accessibility5])
  func keepsALoneCommandToOneLineBesideItsTime(size: DynamicTypeSize) throws {
    func height(_ labels: [String]) throws -> CGFloat {
      let renderer = ImageRenderer(
        content: WorkSummary(labels: labels, trailingLabel: "7m 48s")
          .frame(width: 320)
          .rycoRoot()
          .environment(\.dynamicTypeSize, size))
      return try #require(renderer.uiImage).size.height
    }
    #expect(try height(Self.command) == height(["Ran…"]))
    #expect(try height([Self.command[0]]) > height(["Ran…"]))
  }
}
