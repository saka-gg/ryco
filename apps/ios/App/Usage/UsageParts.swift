import RycoDesign
import RycoRuntime
import SwiftUI

/// A titled card: a small heading above it, with room for a switch, then its content.
struct UsagePanel<Accessory: View, Content: View>: View {
  let title: String
  var glyph: RycoGlyph?
  /// The content reaches the card's edges, as rows with lines between them do.
  var isFlush = false
  @ViewBuilder var accessory: Accessory
  @ViewBuilder var content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2_5) {
      UsageSideBySide {
        HStack(spacing: .ryco.x2) {
          Rectangle().fill(.ryco.border).frame(width: 12, height: 1)
          if let glyph { RycoGlyphIcon(glyph, size: 14).foregroundStyle(.ryco.foregroundMuted) }
          Text(title)
            .rycoFont(.micro, .bold)
            .tracking(0.88)
            .textCase(.uppercase)
            .foregroundStyle(.ryco.foregroundMuted)
            // Spoken as it is written, not letter by letter.
            .accessibilityLabel(title)
            .accessibilityAddTraits(.isHeader)
        }
      } trailing: {
        accessory
      }
      .padding(.horizontal, .ryco.x1)
      VStack(alignment: .leading, spacing: isFlush ? 0 : .ryco.x4) { content }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(isFlush ? 0 : .ryco.x5)
        .rycoSurface(.ryco.card, border: .ryco.border)
        .clipShape(.ryco(.card))
    }
  }
}

extension UsagePanel where Accessory == EmptyView {
  init(
    title: String, glyph: RycoGlyph? = nil, isFlush: Bool = false,
    @ViewBuilder content: () -> Content
  ) {
    self.init(
      title: title, glyph: glyph, isFlush: isFlush, accessory: { EmptyView() }, content: content)
  }
}

/// Two things on one line, or below each other where the text is too large for that.
struct UsageSideBySide<Leading: View, Trailing: View>: View {
  @ViewBuilder var leading: Leading
  @ViewBuilder var trailing: Trailing

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: .ryco.x3) {
        leading
        Spacer(minLength: 0)
        trailing
      }
      VStack(alignment: .leading, spacing: .ryco.x1) {
        leading
        trailing
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}

/// A line of explanation.
struct UsageNote: View {
  let text: String

  init(_ text: String) { self.text = text }

  var body: some View {
    Text(text)
      .rycoFont(.caption, leading: .relaxed)
      .foregroundStyle(.ryco.foregroundMuted)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// A name and its value on one line.
struct UsageRow: View {
  let label: String
  let value: String
  var isQuiet = false

  var body: some View {
    UsageSideBySide {
      Text(label)
        .rycoFont(isQuiet ? .caption : .footnote)
        .foregroundStyle(isQuiet ? .ryco.foregroundMuted : .ryco.foreground)
    } trailing: {
      Text(value)
        .rycoFont(isQuiet ? .caption : .footnote, .medium)
        .foregroundStyle(.ryco.foreground)
    }
    .accessibilityElement(children: .combine)
  }
}

/// A number under its name.
struct UsageMetric: View {
  let fact: UsageFact
  var color: Color = .ryco.foreground

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      Text(fact.label)
        .rycoFont(size: 10, lineHeight: 13)
        .tracking(0.8)
        .textCase(.uppercase)
        .foregroundStyle(.ryco.foregroundMuted)
        .accessibilityLabel(fact.label)
      Text(fact.value)
        .rycoFont(.body, .bold)
        .foregroundStyle(color)
      if let detail = fact.detail { UsageNote(detail) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

/// Numbers beside each other, or below each other in large text.
struct UsageMetrics: View {
  let facts: [UsageFact]
  /// By place; the rest take the text's color.
  var colors: [Color] = []

  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let layout =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: .ryco.x3))
      : AnyLayout(HStackLayout(alignment: .top, spacing: .ryco.x3))
    layout {
      ForEach(Array(facts.enumerated()), id: \.element.label) { index, fact in
        UsageMetric(
          fact: fact, color: colors.indices.contains(index) ? colors[index] : .ryco.foreground)
      }
    }
  }
}

/// The small switch of a card, or the second one of the screen: the one on is raised.
struct UsageSwitch<Value: Hashable>: View {
  private let title: String
  private let choices: [RycoChoice<Value>]
  @Binding private var selection: Value
  private let fills: Bool

  /// - Parameter fills: as wide as the screen, its choices equally wide.
  init(
    _ title: String, choices: [RycoChoice<Value>], selection: Binding<Value>, fills: Bool = false
  ) {
    self.title = title
    self.choices = choices
    _selection = selection
    self.fills = fills
  }

  var body: some View {
    HStack(spacing: 0) {
      ForEach(choices) { choice in
        let isSelected = choice.value == selection
        Button {
          selection = choice.value
        } label: {
          Text(choice.title)
            .rycoFont(fills ? .caption : .micro, isSelected ? .bold : .medium)
            .foregroundStyle(isSelected ? .ryco.foreground : .ryco.foregroundMuted)
            .lineLimit(1)
            .padding(.horizontal, .ryco.x2_5)
            .frame(maxWidth: fills ? .infinity : nil, minHeight: 30)
            .background { if isSelected { Capsule().fill(.ryco.card) } }
            // 34 pt high with its frame; a finger gets 44, and never its neighbour.
            .padding(.vertical, 7)
            .contentShape(.rect)
            .padding(.vertical, -7)
        }
        .buttonStyle(.rycoPress)
        .accessibilityLabel(choice.accessibilityLabel ?? choice.title)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
      }
    }
    // One line: it stops growing where it would no longer fit.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .padding(.ryco.x0_5)
    .background(.ryco.subtleStrong, in: .capsule)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(title)
  }
}

/// What a colour stands for.
struct UsageLegendDot: View {
  let color: Color

  var body: some View {
    RoundedRectangle(cornerRadius: 2)
      .fill(color)
      .frame(width: 8, height: 8)
      .accessibilityHidden(true)
  }
}

extension Color {
  /// A colour the core chose for a provider, a kind of cost or a project.
  init(usage css: String) { self = Color(css: css) ?? .ryco.foregroundMuted }
}
