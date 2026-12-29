import CoreGraphics
import Testing

@testable import Ryco

@MainActor @Suite struct ChipsRevealTests {
  private let reveal = ChipsReveal()

  /// Scrolls there in steps of 10 pt.
  private func scroll(from start: CGFloat, to end: CGFloat, of length: CGFloat = 2_000) {
    for offset in stride(from: start, through: end, by: start < end ? 10 : -10) {
      reveal.scrolled(to: offset, end: length)
    }
  }

  @Test func leaveOnTheWayDownAndComeBackOnTheWayUp() {
    scroll(from: 0, to: 20)
    #expect(!reveal.isHidden)
    scroll(from: 20, to: 200)
    #expect(reveal.isHidden)
    // A finger that trembles is no way up.
    scroll(from: 200, to: 190)
    #expect(reveal.isHidden)
    scroll(from: 190, to: 160)
    #expect(!reveal.isHidden)
  }

  @Test func showAtTheTopAndForAnotherList() {
    scroll(from: 0, to: 200)
    reveal.scrolled(to: 0, end: 2_000)
    #expect(!reveal.isHidden)
    scroll(from: 0, to: 200)
    reveal.reset()
    #expect(!reveal.isHidden)
  }

  @Test func stayWhereAListComesBackFarDown() {
    scroll(from: 0, to: 20)
    reveal.reset()
    reveal.scrolled(to: 800, end: 2_000)
    reveal.scrolled(to: 810, end: 2_000)
    #expect(!reveal.isHidden)
  }

  @Test func ignoreTheBounceAtTheEnd() {
    scroll(from: 0, to: 300, of: 300)
    #expect(reveal.isHidden)
    // Past the end and back to it.
    scroll(from: 300, to: 380, of: 300)
    scroll(from: 380, to: 300, of: 300)
    #expect(reveal.isHidden)
  }
}
