import SwiftUI

/// Spacing on the 4 pt scale. The names are the numbers of the old `px-4` / `gap-2.5` class
/// names: `x4` is 16 pt, `x2_5` is 10 pt. Use as `.padding(.horizontal, .ryco.x4)` and
/// `VStack(spacing: .ryco.x2)`.
public struct RycoSpacing: Sendable {
  public let x0_5: CGFloat = 2
  public let x1: CGFloat = 4
  public let x1_5: CGFloat = 6
  public let x2: CGFloat = 8
  public let x2_5: CGFloat = 10
  public let x3: CGFloat = 12
  public let x3_5: CGFloat = 14
  public let x4: CGFloat = 16
  public let x5: CGFloat = 20
  public let x6: CGFloat = 24
  public let x8: CGFloat = 32
  public let x10: CGFloat = 40

  /// Side margin of a list or tab: 16 pt.
  public let listInset: CGFloat = 16
  /// Side margin of a sheet or a detail page: 20 pt.
  public let pageInset: CGFloat = 20
  /// The smallest touch target: 44 pt.
  public let touchTarget: CGFloat = 44

  static let all: [(name: String, value: CGFloat)] = {
    let scale = RycoSpacing()
    return [
      ("x0_5", scale.x0_5), ("x1", scale.x1), ("x1_5", scale.x1_5), ("x2", scale.x2),
      ("x2_5", scale.x2_5), ("x3", scale.x3), ("x3_5", scale.x3_5), ("x4", scale.x4),
      ("x5", scale.x5), ("x6", scale.x6), ("x8", scale.x8), ("x10", scale.x10),
    ]
  }()
}

extension CGFloat {
  /// Ryco's spacing scale.
  public static var ryco: RycoSpacing { RycoSpacing() }
}

/// Corner radii by use.
public enum RycoRadius: CGFloat, CaseIterable, Sendable {
  /// A project's badge.
  case badge = 7
  /// A block inside a row, such as a command's output (`rounded-lg`).
  case block = 8
  /// Fields and rows inside a surface (`rounded-xl`).
  case control = 12
  /// Cards, option rows, banners and inputs (`rounded-2xl`).
  case card = 16
  /// The machine picker's popover.
  case picker = 18
  /// Popovers and menus.
  case popover = 20
  /// Large cards, such as an empty state (`rounded-[22px]`).
  case panel = 22
  /// Bottom sheets and toasts.
  case sheet = 28
  /// A free-floating glass surface.
  case glass = 32

  /// A chat bubble (`rounded-[20px]`).
  public static let bubble = RycoRadius.popover
}

extension Shape where Self == RoundedRectangle {
  /// A rounded rectangle with one of Ryco's radii. The corners are circular arcs, as the old app
  /// draws them.
  public static func ryco(_ radius: RycoRadius) -> RoundedRectangle {
    RoundedRectangle(cornerRadius: radius.rawValue, style: .circular)
  }
}

extension RectangleCornerRadii {
  /// The corners of a card, or of a row within one: round only where the card ends.
  public static func rycoCard(isFirst: Bool = true, isLast: Bool = true) -> RectangleCornerRadii {
    let (top, bottom) = (isFirst ? RycoRadius.card.rawValue : 0, isLast ? RycoRadius.card.rawValue : 0)
    return RectangleCornerRadii(
      topLeading: top, bottomLeading: bottom, bottomTrailing: bottom, topTrailing: top)
  }
}
