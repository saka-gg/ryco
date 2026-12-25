import CoreGraphics
import Testing

@testable import RycoDesign

@Suite struct SwipeGeometryTests {
  private let pair = RycoSwipeGeometry(actionCount: 2, rowWidth: 370, hasFullSwipe: true)

  @Test func armsPastMostOfTheRow() {
    #expect(pair.actionsWidth == 116)
    #expect(pair.fullSwipeThreshold == 370 * 0.58)
    #expect(!pair.isArmed(reveal: 214))
    #expect(pair.isArmed(reveal: 215))
    // On a narrow row, never right behind the actions.
    let narrow = RycoSwipeGeometry(actionCount: 2, rowWidth: 200, hasFullSwipe: true)
    #expect(narrow.fullSwipeThreshold == 160)
  }

  @Test func stopsAtItsActionsWithoutAFullSwipe() {
    let lone = RycoSwipeGeometry(actionCount: 1, rowWidth: 370, hasFullSwipe: false)
    #expect(lone.limited(300) == 58)
    #expect(lone.limited(20) == 20)
    #expect(!lone.isArmed(reveal: 300))
    #expect(pair.limited(300) == 300)
    let none = RycoSwipeGeometry(actionCount: 0, rowWidth: 370, hasFullSwipe: false)
    #expect(none.limited(300) == 0)
  }

  @Test func theOuterActionLeads() {
    #expect(pair.look(at: 8, position: .outer, stretches: false).opacity == 0)
    #expect(pair.look(at: 41.76, position: .outer, stretches: false).opacity == 1)
    let inner = pair.look(at: 41.76, position: .inner, stretches: true)
    #expect(inner.opacity > 0 && inner.opacity < 0.2)
    #expect(inner.offset < 0 && inner.scale < 1)
    let open = pair.look(at: 116, position: .inner, stretches: true)
    #expect(open.opacity == 1 && open.offset == 0 && open.scale == 1 && open.stretch == 0)
  }

  @Test func aFullSwipeStretchesOneAndHidesTheOther() {
    let threshold = pair.fullSwipeThreshold!
    let armed = pair.look(at: threshold + 20, position: .inner, stretches: true)
    #expect(armed.stretch == threshold + 20 - 116)
    #expect(armed.iconOffset == armed.stretch)
    #expect(armed.labelOpacity == 0)
    #expect(pair.look(at: threshold - 24, position: .inner, stretches: true).labelOpacity == 1)
    let other = pair.look(at: threshold + 20, position: .outer, stretches: false)
    #expect(other.opacity == 0)
    #expect(other.offset == armed.stretch)
  }

  @Test func aLoneMenuNeverFades() {
    let lone = RycoSwipeGeometry(actionCount: 1, rowWidth: 370, hasFullSwipe: false)
    #expect(lone.look(at: 58, position: .outer, stretches: false).opacity == 1)
  }
}

@Suite struct SwipeBlockTests {
  private let blocks = RycoSwipeBlocks(leading: 1, trailing: 2, hasFullSwipe: true)

  @Test func opensPastAThresholdAndClosesBeforeIt() {
    #expect(blocks.rest(start: 0, moved: -61) == -144)
    #expect(blocks.rest(start: 0, moved: -60) == 0)
    #expect(blocks.rest(start: 0, moved: 41) == 72)
    #expect(blocks.rest(start: 0, moved: 40) == 0)
    // Open, and pushed back.
    #expect(blocks.rest(start: -144, moved: 50) == -144)
    #expect(blocks.rest(start: -144, moved: 90) == 0)
  }

  @Test func onlyAFullSwipeLeftRuns() {
    #expect(!blocks.isArmed(-250) && blocks.isArmed(-251))
    #expect(blocks.offset(start: 0, wanted: 300) == 100)
    #expect(blocks.offset(start: 0, wanted: -300) == -300)
  }

  @Test func movesNoFurtherThanItHasActions() {
    let one = RycoSwipeBlocks(leading: 0, trailing: 1, hasFullSwipe: false)
    #expect(one.offset(start: 0, wanted: -300) == -72 && one.offset(start: 0, wanted: 80) == 0)
    #expect(!one.isArmed(-300))
    #expect(blocks.offset(start: -144, wanted: 20) == 0)
  }
}

@MainActor @Suite struct SwipeStateTests {
  @Test func aFailedCommandBringsTheRowBack() async {
    let row = RycoSwipeRowState()
    await row.dismiss()
    #expect(row.isDismissing)
    row.restore()
    #expect(!row.isDismissing && row.offset == 0)
  }

  @Test func aRowTheListKeepsComesBackByItself() async throws {
    let row = RycoSwipeRowState()
    await row.dismiss()
    row.committed()
    #expect(row.isDismissing)
    for _ in 0..<100 where row.isDismissing { try await Task.sleep(for: .milliseconds(50)) }
    #expect(!row.isDismissing)
  }
}

@Test func flowsWrapAndCenterTheirLines() {
  let frames = RycoFlow.frames(
    of: [CGSize(width: 40, height: 10), CGSize(width: 40, height: 20), CGSize(width: 60, height: 8)],
    width: 100, spacing: 8, lineSpacing: 4)
  #expect(
    frames == [
      CGRect(x: 0, y: 5, width: 40, height: 10), CGRect(x: 48, y: 0, width: 40, height: 20),
      CGRect(x: 0, y: 24, width: 60, height: 8),
    ])
}
