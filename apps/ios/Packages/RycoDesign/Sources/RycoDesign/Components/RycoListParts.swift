import SwiftUI

/// A card in a list that opens something. It turns to the alternate card color while pressed.
public struct RycoCardButtonStyle: ButtonStyle {
  private let onPress: () -> Void

  /// - Parameter onPress: a finger went down; what the card opens may be needed soon.
  public init(onPress: @escaping () -> Void = {}) { self.onPress = onPress }

  public func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .padding(.horizontal, .ryco.x3_5)
      .padding(.vertical, .ryco.x3)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(configuration.isPressed ? .ryco.cardAlt : .ryco.card, in: .ryco(.card))
      .contentShape(.ryco(.card))
      .onChange(of: configuration.isPressed) { _, isPressed in if isPressed { onPress() } }
  }
}

extension ButtonStyle where Self == RycoCardButtonStyle {
  /// A card the size of its row: `.buttonStyle(.rycoCard)`.
  public static var rycoCard: RycoCardButtonStyle { RycoCardButtonStyle() }
  public static func rycoCard(onPress: @escaping () -> Void) -> RycoCardButtonStyle {
    RycoCardButtonStyle(onPress: onPress)
  }
}

/// How many are behind a line of a list, in a grey capsule.
public struct RycoCount: View {
  private let count: Int

  public init(_ count: Int) { self.count = count }

  public var body: some View {
    Text(count, format: .number.grouping(.never))
      .rycoMono(.caption)
      .foregroundStyle(.ryco.foregroundTertiary)
      .padding(.horizontal, .ryco.x2)
      .padding(.vertical, .ryco.x0_5)
      .background(.ryco.subtle, in: .capsule)
  }
}

/// A tab's large title, drawn in its list so that it scrolls away with the content. The bar shows
/// the small one once ``collapseOffset`` has gone by.
public struct RycoLargeTitle: View {
  /// The scroll distance after which the bar's title takes over.
  public static let collapseOffset: CGFloat = 30

  private let title: String

  @Environment(\.dynamicTypeSize) private var textSize

  public init(_ title: String) { self.title = title }

  public var body: some View {
    Text(title)
      .rycoFont(size: 34, lineHeight: 41, .bold)
      .foregroundStyle(.ryco.foreground)
      // Two words take two lines at the largest sizes. It is far larger than the text around it
      // already, so it stops growing before a single word would be cut.
      .lineLimit(textSize.isAccessibilitySize && title.contains(" ") ? 2 : 1)
      .minimumScaleFactor(0.6)
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.listInset)
      .padding(.top, .ryco.x1)
      .padding(.bottom, .ryco.x2)
      .accessibilityAddTraits(.isHeader)
  }
}
