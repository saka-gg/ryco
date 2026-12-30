import RycoDesign
import SwiftUI
import UIKit

// What stands among the lines of a diff, and what the reader picks of them to comment on.

/// Something that stands between the lines, such as what was said about one of them.
struct DiffCard: Hashable, Identifiable {
  enum Place: Hashable {
    case top
    case under(DiffAnchor)
    case end
  }

  let id: String
  let place: Place
}

/// The rows of the table: the lines with the cards between them.
struct DiffLayout {
  enum Item: Equatable {
    case line(Int)
    case card(DiffCard)
  }

  /// The cards by the row each one has, in that order.
  let cards: [(row: Int, card: DiffCard)]
  let count: Int

  init(_ rows: DiffRows, cards: [DiffCard]) {
    var places: [(line: Int, card: DiffCard)] = cards.map { card in
      switch card.place {
      case .top: (0, card)
      // One whose line is not here is not lost.
      case .under(let anchor): (rows.index(of: anchor).map { $0 + 1 } ?? rows.rows.count, card)
      case .end: (rows.rows.count, card)
      }
    }
    // Stable, so that the cards of one line stay in the order they came in.
    places = places.enumerated().sorted { ($0.element.line, $0.offset) < ($1.element.line, $1.offset) }
      .map(\.element)
    self.cards = places.enumerated().map { ($0.element.line + $0.offset, $0.element.card) }
    count = rows.rows.count + cards.count
  }

  /// How many cards stand above `row`.
  private func cardsAbove(_ row: Int) -> Int {
    var (low, high) = (0, cards.count)
    while low < high {
      let middle = (low + high) / 2
      if cards[middle].row < row { low = middle + 1 } else { high = middle }
    }
    return low
  }

  subscript(row: Int) -> Item {
    let above = cardsAbove(row)
    if above < cards.count, cards[above].row == row { return .card(cards[above].card) }
    return .line(row - above)
  }

  func row(ofLine line: Int) -> Int {
    var (low, high) = (0, cards.count)
    while low < high {
      let middle = (low + high) / 2
      if cards[middle].row - middle <= line { low = middle + 1 } else { high = middle }
    }
    return line + low
  }
}

/// How the reader comments on lines.
struct DiffCommenting {
  /// "Line 24", or "Lines 24–26".
  let title: (_ from: DiffAnchor, _ to: DiffAnchor) -> String
  let comment: String
  let clear: String
  let hint: String
  let write: (_ from: DiffAnchor, _ to: DiffAnchor) -> Void
}

extension DiffRows {
  /// The selection after a tap on a line. Another line of the same hunk takes in all between
  /// them; a line on its own, tapped again, is let go.
  func selection(_ selected: ClosedRange<Int>?, tapping index: Int) -> ClosedRange<Int>? {
    guard rows.indices.contains(index), rows[index].anchor != nil else { return selected }
    guard let selected, rows[selected.lowerBound].hunk == rows[index].hunk else {
      return index...index
    }
    if selected.contains(index) { return selected.count == 1 ? nil : index...index }
    return min(selected.lowerBound, index)...max(selected.upperBound, index)
  }

  /// The first and last line of a selection, as a comment names them.
  func anchors(of selected: ClosedRange<Int>) -> (from: DiffAnchor, to: DiffAnchor)? {
    guard rows.indices.contains(selected.lowerBound), rows.indices.contains(selected.upperBound),
      let from = rows[selected.lowerBound].anchor, let to = rows[selected.upperBound].anchor
    else { return nil }
    return (from, to)
  }
}

/// Which lines are picked, and what to do with them.
struct DiffSelectionBar: View {
  let title: String
  let commenting: DiffCommenting
  let write: () -> Void
  let clear: () -> Void

  var body: some View {
    HStack(spacing: .ryco.x2) {
      Text(title)
        .rycoFont(.footnote, .medium)
        .foregroundStyle(.ryco.foreground)
        .lineLimit(2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, .ryco.x3)
        .accessibilityIdentifier("diff.selection")
      Button(action: write) {
        Text(commenting.comment).lineLimit(1).fixedSize()
      }
      .buttonStyle(.rycoPrimary(.compact))
      .accessibilityIdentifier("diff.comment")
      Button(action: clear) {
        RycoSymbol("xmark", size: 13, weight: .semibold)
          .foregroundStyle(.ryco.icon)
          .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
          .contentShape(.rect)
      }
      .buttonStyle(.rycoPress)
      .accessibilityLabel(commenting.clear)
      .accessibilityIdentifier("diff.selection.clear")
    }
    .padding(.ryco.x1_5)
    .rycoGlass(radius: .glass)
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    .padding(.horizontal, .ryco.x3)
    .padding(.bottom, .ryco.x2)
  }
}

/// A card's row: SwiftUI, as wide as the screen however far the code has moved sideways.
final class DiffCardCell: UITableViewCell {
  var pinned = CGRect.zero {
    didSet { if pinned != oldValue { setNeedsLayout() } }
  }

  func show(_ content: AnyView, environment: EnvironmentValues) {
    selectionStyle = .none
    backgroundColor = .clear
    contentConfiguration = UIHostingConfiguration { content.environment(\.self, environment) }
      .margins(.all, 0)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let frame = CGRect(x: pinned.minX, y: 0, width: pinned.width, height: bounds.height)
    if contentView.frame != frame { contentView.frame = frame }
  }

  /// The row is as wide as the longest line, which is not what the card has.
  override func systemLayoutSizeFitting(
    _ targetSize: CGSize, withHorizontalFittingPriority horizontal: UILayoutPriority,
    verticalFittingPriority vertical: UILayoutPriority
  ) -> CGSize {
    let size = contentView.systemLayoutSizeFitting(
      CGSize(width: pinned.width, height: targetSize.height),
      withHorizontalFittingPriority: .required, verticalFittingPriority: vertical)
    return CGSize(width: targetSize.width, height: size.height)
  }
}
