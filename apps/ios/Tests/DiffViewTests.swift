import RycoRuntime
import SwiftUI
import Testing
import UIKit

@testable import Ryco

/// The lines of a diff, laid out for real.
@MainActor struct DiffViewTests {
  private static let labels = ReviewFileLabels(
    previous: "", next: "", wrap: "", share: "", shareFailed: "", copyPath: "", copyLine: "",
    copyBlock: "", more: "", expandHint: "")

  /// `count` lines, every second one taken out and put back changed.
  private static func diff(_ count: Int, first: Int = 1) -> ReviewDiff {
    let kinds = (0..<count).map { $0 % 2 == 0 ? "-" : "+" }.joined()
    let text = (0..<count).map { "export const value\($0) = compute(\($0), \"text\"); // line \($0)" }
      .joined(separator: "\n")
    let start = ReviewSection(
      line: 0, oldLine: first, newLine: first, heading: "", label: "", gap: nil)
    return ReviewDiff(
      revision: "\(count)-\(first)", language: "typescript", kinds: kinds, text: text,
      sections: [start], longestLine: 80)
  }

  private func show(_ diff: ReviewDiff, wraps: Bool) async throws -> (TestWindow, UITableView) {
    let window = try TestWindow(
      DiffView(
        diff: diff, wraps: wraps, labels: Self.labels, neighbours: DiffNeighbours(),
        turn: { _ in }, expand: { _ in }))
    try await eventually("The lines never appeared.") {
      window.first(UITableView.self)?.visibleCells.isEmpty == false
    }
    return (window, try #require(window.first(UITableView.self)))
  }

  /// Prints what each frame costs the main thread while 5,000 changed lines go by at a screen's
  /// height every four frames, as in a hard fling. A debug build in the simulator: for comparing,
  /// so the limit is wide.
  @Test(arguments: [false, true]) func aFrameOfALargeDiffCosts(wraps: Bool) async throws {
    let start = ContinuousClock.now
    let (window, table) = try await show(Self.diff(5000), wraps: wraps)
    defer { window.close() }
    let opened = (ContinuousClock.now - start) / .milliseconds(1)
    // Until the colors have arrived.
    try await Task.sleep(for: .seconds(2))
    var frames: [Double] = []
    while table.contentOffset.y < 60_000 {
      let start = ContinuousClock.now
      table.contentOffset.y += 200
      table.layoutIfNeeded()
      CATransaction.flush()
      frames.append((ContinuousClock.now - start) / .milliseconds(1))
      try await Task.sleep(for: .milliseconds(4))
    }
    frames.sort()
    print(
      String(
        format: "PERF 5,000 lines\(wraps ? ", wrapped" : ""): shown after %.0f ms; "
          + "a frame costs median %.1f ms, 95 %% under %.1f ms, worst %.1f ms (%d frames)",
        opened, frames[frames.count / 2], frames[frames.count * 95 / 100], frames.last!,
        frames.count))
    #expect(table.numberOfRows(inSection: 0) == 5000)
    #expect(table.visibleCells.count < 60)
    #expect(frames[frames.count / 2] < 50)
  }

  /// Five and six digits need a wider column than the usual one.
  @Test func highLineNumbersAreWhole() async throws {
    let (window, table) = try await show(Self.diff(4, first: 123_456), wraps: false)
    defer { window.close() }
    let cell = try #require(table.visibleCells.first)
    var views: [UIView] = [cell]
    var number: UILabel?
    while let view = views.popLast() {
      if let label = view as? UILabel, label.text == "123456" { number = label }
      views += view.subviews
    }
    let label = try #require(number)
    #expect(label.intrinsicContentSize.width <= label.bounds.width)
  }
}
