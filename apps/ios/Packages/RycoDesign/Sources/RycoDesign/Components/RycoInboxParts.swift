import SwiftUI

/// A section's name over its rows: "Needs you", or a project with its count.
public struct RycoInboxHeading: View {
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let title: String
  private let count: Int?
  private let isTop: Bool
  private let isQuiet: Bool

  /// - Parameters:
  ///   - isTop: it is the list's first line and keeps less room above it.
  ///   - isQuiet: a remark rather than a name, such as how many chats a search found.
  public init(_ title: String, count: Int? = nil, isTop: Bool = false, isQuiet: Bool = false) {
    self.title = title
    self.count = count
    self.isTop = isTop
    self.isQuiet = isQuiet
  }

  public var body: some View {
    let isLarge = dynamicTypeSize.isAccessibilitySize
    HStack(spacing: 7) {
      InboxTitle(title, isQuiet: isQuiet)
      if let count {
        Text(count, format: .number.grouping(.never))
          .rycoFont(size: 13, lineHeight: 17, .medium)
          .foregroundStyle(.ryco.foregroundSecondary)
      }
      Spacer(minLength: 0)
    }
    .padding(.top, isLarge ? .ryco.x3 : isTop ? 2 : 6)
    .padding(.bottom, isLarge ? 6 : 2)
    .padding(.horizontal, .ryco.x5)
    .frame(minHeight: isTop ? 30 : 34)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }
}

private struct InboxTitle: View {
  let title: String
  let isQuiet: Bool

  init(_ title: String, isQuiet: Bool = false) {
    self.title = title
    self.isQuiet = isQuiet
  }

  var body: some View {
    Text(title)
      .rycoFont(size: 13, lineHeight: 17, isQuiet ? .medium : .bold)
      .foregroundStyle(isQuiet ? .ryco.foregroundSecondary : .ryco.foreground)
      .multilineTextAlignment(.leading)
  }
}

/// A heading that folds its section to this one line. Folded, it says what is behind it.
public struct RycoInboxFold: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let title: String
  private let count: Int
  private let isExpanded: Bool
  private let detail: String
  private let detailStart: Date?
  private let action: () -> Void

  /// - Parameters:
  ///   - detail: at the right while folded: "longest", before the time since `detailStart`.
  public init(
    _ title: String, count: Int, isExpanded: Bool, detail: String, detailStart: Date?,
    action: @escaping () -> Void
  ) {
    self.title = title
    self.count = count
    self.isExpanded = isExpanded
    self.detail = detail
    self.detailStart = detailStart
    self.action = action
  }

  public var body: some View {
    let isLarge = dynamicTypeSize.isAccessibilitySize
    Button(action: action) {
      HStack(spacing: 7) {
        InboxTitle(title)
        if !isExpanded { Text(count, format: .number.grouping(.never)) }
        Spacer(minLength: 0)
        // The largest text has room for the name and the count only.
        if !isExpanded, !isLarge, let detailStart {
          RycoRunningTimeView(start: detailStart) { Text("\(detail) \($0)").monospacedDigit() }
        }
        RycoLineIcon(.chevronDown, size: isLarge ? 28 : 16)
          .rotationEffect(.degrees(isExpanded ? 0 : -90))
          // Its own turn, whatever moves the rows below.
          .animation(
            reduceMotion ? nil : .timingCurve(0.25, 0.1, 0.25, 1, duration: 0.22),
            value: isExpanded)
      }
      .rycoFont(size: 13, lineHeight: 17, .medium)
      .foregroundStyle(.ryco.foregroundSecondary)
      .padding(.top, isLarge ? .ryco.x3 : 6)
      .padding(.bottom, isLarge ? 6 : 2)
      .padding(.horizontal, .ryco.x5)
      .frame(minHeight: 38)
      .contentShape(RycoTouchShape(.rect))
    }
    .buttonStyle(.rycoPress)
  }
}

/// A line below an inbox's rows: a shelf that folds, or the way to another list.
public struct RycoInboxFoot: View {
  /// The mark at the right.
  public enum Trailing: Equatable, Sendable {
    case none
    /// It leads somewhere.
    case opens
    /// It folds the rows below it.
    case folds(isExpanded: Bool)
  }

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let title: String
  private let glyph: RycoLineGlyph
  private let trailing: Trailing

  public init(_ title: String, glyph: RycoLineGlyph, trailing: Trailing) {
    self.title = title
    self.glyph = glyph
    self.trailing = trailing
  }

  public var body: some View {
    let isLarge = dynamicTypeSize.isAccessibilitySize
    HStack(spacing: isLarge ? .ryco.x3 : .ryco.x2) {
      RycoLineIcon(glyph, size: isLarge ? 28 : 16)
      Text(title)
        .rycoFont(size: 13, lineHeight: 17)
        .multilineTextAlignment(.leading)
      Spacer(minLength: 0)
      switch trailing {
      case .none: EmptyView()
      case .opens: RycoLineIcon(.chevronRight, size: isLarge ? 24 : 14)
      case .folds(let isExpanded):
        RycoLineIcon(.chevronDown, size: isLarge ? 24 : 14)
          .rotationEffect(.degrees(isExpanded ? 0 : -90))
          .animation(
            reduceMotion ? nil : .timingCurve(0.25, 0.1, 0.25, 1, duration: 0.22),
            value: isExpanded)
      }
    }
    .foregroundStyle(.ryco.foregroundSecondary)
    .padding(.vertical, isLarge ? .ryco.x2_5 : 0)
    .padding(.horizontal, .ryco.x5)
    .frame(minHeight: .ryco.touchTarget)
    .overlay(alignment: .top) { RycoInboxLine() }
    .contentShape(.rect)
  }
}

/// The line under a row that folds the rows belonging to it: "3 delegated · 2 working".
public struct RycoInboxGroup: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let title: String
  private let isExpanded: Bool
  private let isInCard: Bool

  /// - Parameter isInCard: the row above is one of the card at the top.
  public init(_ title: String, isExpanded: Bool, isInCard: Bool = false) {
    self.title = title
    self.isExpanded = isExpanded
    self.isInCard = isInCard
  }

  public var body: some View {
    let isLarge = dynamicTypeSize.isAccessibilitySize
    HStack(spacing: isLarge ? .ryco.x2 : .ryco.x1) {
      RycoLineIcon(.chevronDown, size: isLarge ? 24 : 13)
        .rotationEffect(.degrees(isExpanded ? 0 : -90))
        .animation(
          reduceMotion ? nil : .timingCurve(0.25, 0.1, 0.25, 1, duration: 0.22), value: isExpanded)
      Text(title)
        .rycoFont(size: 12, lineHeight: 16)
        .multilineTextAlignment(.leading)
      Spacer(minLength: 0)
    }
    .foregroundStyle(.ryco.foregroundSecondary)
    .padding(.bottom, .ryco.x2)
    .padding(.horizontal, isInCard ? .ryco.x3 : .ryco.x5)
    .frame(minHeight: 24, alignment: .top)
    .background(isInCard ? Color.ryco.card : .ryco.screen)
    // It belongs to the row above, so it stays close to it; a finger reaches a little around it.
    .contentShape(RycoReach(above: 14, below: 6))
  }
}

/// The last line of an open group whose rows do not all show, or are many: the way to the rest of
/// them, and to the group's end.
public struct RycoInboxGroupEnd: View {
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let more: String?
  private let close: String
  private let closeAccessibilityLabel: String?
  private let indent: CGFloat
  private let onMore: () -> Void
  private let onClose: () -> Void

  /// - Parameters:
  ///   - more: "Show 15 finished"; nil once all show.
  ///   - closeAccessibilityLabel: "Close Native iPhone app".
  ///   - indent: that of the group's rows.
  public init(
    more: String?, close: String, closeAccessibilityLabel: String? = nil,
    indent: CGFloat = .ryco.x4, onMore: @escaping () -> Void, onClose: @escaping () -> Void
  ) {
    self.more = more
    self.close = close
    self.closeAccessibilityLabel = closeAccessibilityLabel
    self.indent = indent
    self.onMore = onMore
    self.onClose = onClose
  }

  public var body: some View {
    let layout =
      dynamicTypeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: 22))
    layout {
      if let more {
        button(more, .regular, action: onMore)
          .foregroundStyle(.ryco.foregroundSecondary)
          .accessibilityIdentifier("inbox.group.more")
      }
      button(close, .medium, action: onClose)
        .foregroundStyle(.ryco.accentStrong)
        .accessibilityLabel(closeAccessibilityLabel ?? close)
        .accessibilityIdentifier("inbox.group.close")
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.leading, .ryco.x5 + indent)
    .padding(.trailing, .ryco.x5)
    .background(.ryco.screen)
    .overlay(alignment: .top) { RycoInboxLine().padding(.leading, .ryco.x5 + indent) }
  }

  private func button(
    _ title: String, _ weight: RycoFontWeight, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Text(title)
        .rycoFont(size: 13, lineHeight: 17, weight)
        .multilineTextAlignment(.leading)
        .frame(minHeight: .ryco.touchTarget)
        .contentShape(RycoTouchShape(.rect))
    }
    .buttonStyle(.rycoPress)
  }
}

/// The last line of the card at the top: what waits outside the filter, and the way to it.
public struct RycoInboxMore: View {
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let title: String
  private let actionTitle: String
  private let hasLine: Bool

  public init(_ title: String, actionTitle: String, hasLine: Bool) {
    self.title = title
    self.actionTitle = actionTitle
    self.hasLine = hasLine
  }

  public var body: some View {
    let isLarge = dynamicTypeSize.isAccessibilitySize
    // The largest text has the action under the sentence.
    let layout =
      isLarge
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: .ryco.x1))
      : AnyLayout(HStackLayout(spacing: .ryco.x2_5))
    layout {
      Text(title)
        .rycoFont(size: 13, lineHeight: 17)
        .foregroundStyle(.ryco.foregroundSecondary)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
      Text(actionTitle)
        .rycoFont(size: 13, lineHeight: 17, .medium)
        .foregroundStyle(.ryco.accentStrong)
        .fixedSize()
    }
    .padding(.vertical, isLarge ? .ryco.x2_5 : 0)
    .padding(.horizontal, .ryco.x3)
    .frame(minHeight: .ryco.touchTarget)
    .background(.ryco.card)
    .overlay(alignment: .top) { if hasLine { RycoInboxLine() } }
    .contentShape(.rect)
  }
}

/// In place of rows: "Nothing waits for you."
public struct RycoInboxNote: View {
  private let text: String

  public init(_ text: String) { self.text = text }

  public var body: some View {
    Text(text)
      .rycoFont(size: 14, lineHeight: 19)
      .foregroundStyle(.ryco.foregroundSecondary)
      .multilineTextAlignment(.center)
      .frame(maxWidth: .infinity)
      .padding(.vertical, 28)
      .padding(.horizontal, .ryco.x10)
  }
}

/// One slim line over a list, while something needs saying.
public struct RycoSlimLine: View {
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let strong: String
  private let text: String
  private let glyph: RycoLineGlyph?
  private let actionTitle: String?
  private let action: (() -> Void)?

  /// - Parameters:
  ///   - strong: the words it starts with, such as a machine's name.
  ///   - actionTitle: what a tap does; without one, an arrow says that it leads somewhere.
  ///   - action: nil for a line that only says something.
  public init(
    strong: String = "", _ text: String, glyph: RycoLineGlyph? = nil, actionTitle: String? = nil,
    action: (() -> Void)? = nil
  ) {
    self.strong = strong
    self.text = text
    self.glyph = glyph
    self.actionTitle = actionTitle
    self.action = action
  }

  public var body: some View {
    if let action {
      Button(action: action) { label }.buttonStyle(.rycoPress)
    } else {
      label
    }
  }

  private var label: some View {
    let isLarge = dynamicTypeSize.isAccessibilitySize
    // The largest text has the action under the sentence.
    let layout =
      isLarge
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: 7))
    return layout {
      if let glyph, !isLarge {
        RycoLineIcon(glyph, size: 15).foregroundStyle(.ryco.warning)
      }
      sentence
        .lineLimit(isLarge ? nil : 1)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
      if let actionTitle {
        Text(actionTitle)
          .rycoFont(size: 12, lineHeight: 16, .medium)
          .foregroundStyle(.ryco.accentStrong)
          .fixedSize()
      } else if action != nil, !isLarge {
        RycoLineIcon(.chevronRight, size: 13)
      }
    }
    .foregroundStyle(.ryco.foregroundSecondary)
    .padding(.bottom, isLarge ? .ryco.x2 : 2)
    .padding(.horizontal, .ryco.x5)
    .frame(minHeight: 28)
    // It is slim: a finger reaches it down to the next line's text.
    .contentShape(RycoReach(above: 0, below: 16))
  }

  private var sentence: some View {
    (Text(strong).font(strongFont).foregroundStyle(Color.ryco.foreground)
      + Text(strong.isEmpty || text.isEmpty ? text : " \(text)"))
      .rycoFont(size: 12, lineHeight: 16)
  }

  private var strongFont: Font { .dmSans(.medium, size: 12 * dynamicTypeSize.rycoScale) }
}

/// A rectangle that reaches out of its view.
private struct RycoReach: Shape {
  let above: CGFloat
  let below: CGFloat

  func path(in rect: CGRect) -> Path {
    Path(
      CGRect(
        x: rect.minX, y: rect.minY - above, width: rect.width, height: rect.height + above + below))
  }
}
