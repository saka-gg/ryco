import CoreGraphics

/// Where a swiped row's actions stand, by how far the row has moved. The numbers are the old
/// app's (`threadSwipeModel.ts`), tuned there on a device.
struct RycoSwipeGeometry: Equatable {
  enum Side: Equatable {
    case leading
    case trailing
  }

  /// An action's place among those of its side: `outer` is at the edge of the screen.
  enum Position: Equatable {
    case inner
    case outer
  }

  static let itemWidth: CGFloat = 58
  static let circleSize: CGFloat = 36
  static let iconSize: CGFloat = 15
  /// How far an action slides in while it appears.
  private static let entryOffset: CGFloat = 22
  private static let entryScale: CGFloat = 0.78
  /// The drag past the full-swipe threshold over which the icon reaches the row's edge.
  private static let armingDistance: CGFloat = 20

  let actionCount: Int
  /// Past this a release runs the full-swipe action; nil when the side has none.
  let fullSwipeThreshold: CGFloat?

  init(actionCount: Int, rowWidth: CGFloat, hasFullSwipe: Bool) {
    self.actionCount = actionCount
    let width = Self.itemWidth * CGFloat(actionCount)
    fullSwipeThreshold = hasFullSwipe ? max(width + 44, rowWidth * 0.58) : nil
  }

  var actionsWidth: CGFloat { Self.itemWidth * CGFloat(actionCount) }

  /// The row stays open once dragged this far.
  var openThreshold: CGFloat { actionsWidth * 0.42 }

  func isArmed(reveal: CGFloat) -> Bool {
    fullSwipeThreshold.map { reveal >= $0 } ?? false
  }

  /// How far the row may move: only as far as its actions without a full swipe.
  func limited(_ reveal: CGFloat) -> CGFloat {
    fullSwipeThreshold == nil ? min(reveal, actionsWidth) : reveal
  }

  /// The reveal over which an action appears. The outer one leads and the inner one follows.
  func entryRange(_ position: Position) -> ClosedRange<CGFloat> {
    if actionCount < 2 || position == .outer { return 8...Self.itemWidth * 0.72 }
    return Self.itemWidth * 0.55...Self.itemWidth * 2 * 0.85
  }

  /// How one action is drawn. Offsets point away from the screen's edge.
  struct Look: Equatable {
    var opacity: CGFloat
    var offset: CGFloat
    var scale: CGFloat
    /// What the circle grows toward the row.
    var stretch: CGFloat
    var iconOffset: CGFloat
    var labelOpacity: CGFloat
    var labelOffset: CGFloat
  }

  /// - Parameter stretches: whether this is the action a full swipe runs.
  func look(at reveal: CGFloat, position: Position, stretches: Bool) -> Look {
    let reveal = max(reveal, 0)
    let entry = Self.progress(reveal, in: entryRange(position))
    let past = max(reveal - actionsWidth, 0)
    let threshold = fullSwipeThreshold ?? .greatestFiniteMagnitude
    let entryOffset = -(1 - entry) * Self.entryOffset
    let scale = Self.entryScale + entry * (1 - Self.entryScale)
    guard stretches else {
      // Rides along with the row and makes way for the action that will run.
      let leaving = Self.progress(reveal, in: actionsWidth...threshold + Self.armingDistance)
      return Look(
        opacity: entry * (1 - leaving), offset: entryOffset + past, scale: scale, stretch: 0,
        iconOffset: 0, labelOpacity: 1, labelOffset: 0)
    }
    let armed = Self.progress(reveal, in: threshold...threshold + Self.armingDistance)
    return Look(
      opacity: entry, offset: entryOffset, scale: scale, stretch: past,
      iconOffset: past * (0.5 + armed * 0.5),
      labelOpacity: 1 - Self.progress(reveal, in: threshold - 24...threshold),
      labelOffset: past * 0.5)
  }

  private static func progress(_ value: CGFloat, in range: ClosedRange<CGFloat>) -> CGFloat {
    let length = range.upperBound - range.lowerBound
    // `greatestFiniteMagnitude` swallows small additions, which leaves an empty range.
    guard length > 0 else { return value >= range.upperBound ? 1 : 0 }
    return min(max((value - range.lowerBound) / length, 0), 1)
  }
}

/// The same for ``RycoSwipeStyle/blocks``: the row uncovers blocks that stand still.
struct RycoSwipeBlocks: Equatable {
  static let width: CGFloat = 72
  /// The row stays open past these, and past the last a release runs the full-swipe action.
  private static let opensLeading: CGFloat = 40
  private static let opensTrailing: CGFloat = 60
  private static let fullSwipe: CGFloat = 250
  private static let mostLeading: CGFloat = 100

  let leading: Int
  let trailing: Int
  let hasFullSwipe: Bool

  /// A row open to one side only closes; it opens to the other with the next swipe.
  func offset(start: CGFloat, wanted: CGFloat) -> CGFloat {
    if wanted < 0 {
      if start > 0 || trailing == 0 { return 0 }
      return hasFullSwipe ? wanted : max(wanted, -Self.width * CGFloat(trailing))
    }
    return start < 0 || leading == 0 ? 0 : min(wanted, Self.mostLeading)
  }

  func isArmed(_ offset: CGFloat) -> Bool { hasFullSwipe && offset < -Self.fullSwipe }

  /// Where the row settles once the finger is up.
  func rest(start: CGFloat, moved: CGFloat) -> CGFloat {
    let end = offset(start: start, wanted: start + moved)
    if end < -Self.opensTrailing { return -Self.width * CGFloat(trailing) }
    return end > Self.opensLeading ? Self.width * CGFloat(leading) : 0
  }
}
