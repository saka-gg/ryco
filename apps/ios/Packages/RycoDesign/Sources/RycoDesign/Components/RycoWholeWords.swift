import SwiftUI

/// A short text that wraps between words only: at the accessibility text sizes it shows as large as
/// its longest word has room for. iOS would break "Notifications" after "Notificatio".
public struct RycoWholeWords<Styled: View>: View {
  @Environment(\.dynamicTypeSize) private var textSize
  private let text: AttributedString
  private let font: (Text) -> Styled

  /// - Parameter font: sets the font of the text. Set around this view, it would not shrink with it.
  public init(_ text: String, font: @escaping (Text) -> Styled) {
    self.init(AttributedString(text), font: font)
  }

  public init(_ text: AttributedString, font: @escaping (Text) -> Styled) {
    self.text = text
    self.font = font
  }

  public var body: some View {
    if textSize.isAccessibilitySize {
      ViewThatFits(in: .horizontal) {
        ForEach(sizes, id: \.self) { size in
          ZStack(alignment: .leading) {
            longestWord
            font(Text(text)).frame(idealWidth: 0)
          }
          .dynamicTypeSize(size)
        }
      }
    } else {
      font(Text(text))
    }
  }

  /// From the chosen size down. The last one stays when nothing fits.
  private var sizes: [DynamicTypeSize] {
    DynamicTypeSize.allCases.filter { $0 >= .xxLarge && $0 <= textSize }.reversed()
  }

  /// Takes no height and shows nothing: `ViewThatFits` asks for the width it would like.
  private var longestWord: some View {
    VStack(spacing: 0) {
      ForEach(Array(Set(String(text.characters).split(separator: " "))), id: \.self) { word in
        font(Text(word)).fixedSize().frame(height: 0)
      }
    }
    .hidden()
    .accessibilityHidden(true)
  }
}
