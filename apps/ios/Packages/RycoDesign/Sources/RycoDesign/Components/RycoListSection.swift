import SwiftUI

/// A grouped card of rows with a quiet title above and an optional note below. A line parts the
/// rows.
public struct RycoListSection<Content: View>: View {
  @Environment(\.dynamicTypeSize) private var textSize
  private let title: String?
  private let footer: String?
  private let hasSymbols: Bool
  private let content: Content

  /// - Parameter hasSymbols: the rows start with a symbol: the lines start after it.
  public init(
    _ title: String? = nil, footer: String? = nil, hasSymbols: Bool = false,
    @ViewBuilder content: () -> Content
  ) {
    self.title = title
    self.footer = footer
    self.hasSymbols = hasSymbols
    self.content = content()
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if let title {
        Text(title)
          .rycoFont(size: 13, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
          .accessibilityAddTraits(.isHeader)
          .padding(.horizontal, .ryco.x2)
      }
      VStack(spacing: 0) {
        Group(subviews: content) { rows in
          ForEach(rows) { row in
            row.overlay(alignment: .top) {
              if row.id != rows.first?.id {
                Rectangle().fill(.ryco.borderSubtle).frame(height: 1)
                  .padding(.leading, hasSymbols && !textSize.isAccessibilitySize ? 52 : .ryco.x4)
              }
            }
          }
        }
      }
      .frame(maxWidth: .infinity)
      .background(.ryco.card)
      .clipShape(.ryco(.panel))
      if let footer {
        Text(footer)
          .rycoFont(size: 12, lineHeight: 16)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, .ryco.x2)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// What a row of a ``RycoListSection`` shows: an optional leading symbol, the label with a quiet
/// detail under it, the value, and what `accessory` adds on the right. Put it into a `Button` for a
/// row that does something. At the accessibility text sizes the value goes under the label and the
/// symbol leaves its room to the words.
public struct RycoListRow<Accessory: View>: View {
  @Environment(\.isEnabled) private var isEnabled
  @Environment(\.dynamicTypeSize) private var textSize
  private let title: String
  private let detail: String?
  private let value: String?
  private let symbol: String?
  private let isDestructive: Bool
  private let stacksAccessory: Bool
  private let accessory: Accessory

  /// - Parameter stacksAccessory: `accessory` is wide: the largest text puts it below the label.
  public init(
    _ title: String, detail: String? = nil, value: String? = nil, symbol: String? = nil,
    isDestructive: Bool = false, stacksAccessory: Bool = false,
    @ViewBuilder accessory: () -> Accessory
  ) {
    self.title = title
    self.detail = detail
    self.value = value
    self.symbol = symbol
    self.isDestructive = isDestructive
    self.stacksAccessory = stacksAccessory
    self.accessory = accessory()
  }

  public var body: some View {
    HStack(spacing: .ryco.x3) {
      if let symbol, !textSize.isAccessibilitySize {
        RycoSymbol(symbol, size: 20)
          .foregroundStyle(isDestructive ? .ryco.dangerForeground : .ryco.iconMuted)
          .frame(width: 24, height: 24)
      }
      layout {
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          RycoWholeWords(title) { $0.rycoFont(size: 17, lineHeight: 23) }
            .foregroundStyle(isDestructive ? .ryco.dangerForeground : .ryco.foreground)
          if let detail {
            Text(detail)
              .rycoFont(size: 12, lineHeight: 16)
              .foregroundStyle(.ryco.foregroundMuted)
          }
        }
        .multilineTextAlignment(.leading)
        if let value {
          Text(value)
            .rycoFont(size: 15, lineHeight: 20)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
            .truncationMode(.middle)
        }
        if isAccessoryBelow { accessory }
      }
      .frame(maxWidth: textSize.isAccessibilitySize ? .infinity : nil, alignment: .leading)
      if !isAccessoryBelow { accessory }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .frame(minHeight: 52)
    .opacity(isEnabled ? 1 : 0.4)
    .contentShape(.rect)
  }

  private var isAccessoryBelow: Bool { stacksAccessory && textSize.isAccessibilitySize }

  /// The largest text leaves no room for two beside each other.
  private var layout: AnyLayout {
    textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: .ryco.x0_5))
      : AnyLayout(LabelAndValue())
  }
}

extension RycoListRow where Accessory == EmptyView {
  public init(
    _ title: String, detail: String? = nil, value: String? = nil, symbol: String? = nil,
    isDestructive: Bool = false
  ) {
    self.init(
      title, detail: detail, value: value, symbol: symbol, isDestructive: isDestructive
    ) { EmptyView() }
  }
}

/// Both on one line when they fit. Otherwise the value has up to 45% of the row, the label the rest.
private struct LabelAndValue: Layout {
  private let gap: CGFloat = .ryco.x3

  private func widths(_ width: CGFloat, _ subviews: Subviews) -> (label: CGFloat, value: CGFloat) {
    guard subviews.count > 1 else { return (width, 0) }
    let label = subviews[0].sizeThatFits(.unspecified).width.rounded(.up)
    let value = min(
      subviews[1].sizeThatFits(.unspecified).width.rounded(.up),
      max(width * 0.45, width - label - gap))
    return (max(0, width - value - gap), value)
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard !subviews.isEmpty else { return .zero }
    guard let width = proposal.width, width.isFinite else {
      let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
      return CGSize(
        width: sizes.map(\.width).reduce(0, +) + gap * CGFloat(sizes.count - 1),
        height: sizes.map(\.height).max() ?? 0)
    }
    let (label, value) = widths(width, subviews)
    let heights = zip(subviews, [label, value]).map {
      $0.sizeThatFits(ProposedViewSize(width: $1, height: nil)).height
    }
    return CGSize(width: width, height: heights.max() ?? 0)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    guard !subviews.isEmpty else { return }
    let (label, value) = widths(bounds.width, subviews)
    subviews[0].place(
      at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading,
      proposal: ProposedViewSize(width: label, height: nil))
    guard subviews.count > 1 else { return }
    subviews[1].place(
      at: CGPoint(x: bounds.maxX, y: bounds.midY), anchor: .trailing,
      proposal: ProposedViewSize(width: value, height: nil))
  }
}

/// The chevron of a row that opens something.
public struct RycoRowChevron: View {
  public init() {}

  public var body: some View {
    RycoSymbol("chevron.right", size: 14, weight: .semibold).foregroundStyle(.ryco.iconSubtle)
  }
}

/// A number with a round button on each side.
public struct RycoValueStepper: View {
  private let value: String
  private let decreaseLabel: String
  private let increaseLabel: String
  private let canDecrease: Bool
  private let canIncrease: Bool
  private let onStep: (_ isForward: Bool) -> Void

  public init(
    _ value: String, decreaseLabel: String, increaseLabel: String, canDecrease: Bool = true,
    canIncrease: Bool = true, onStep: @escaping (_ isForward: Bool) -> Void
  ) {
    self.value = value
    self.decreaseLabel = decreaseLabel
    self.increaseLabel = increaseLabel
    self.canDecrease = canDecrease
    self.canIncrease = canIncrease
    self.onStep = onStep
  }

  public var body: some View {
    HStack(spacing: .ryco.x2) {
      button("minus", decreaseLabel, isEnabled: canDecrease) { onStep(false) }
      Text(value)
        .rycoMono(.footnote)
        .foregroundStyle(.ryco.foregroundMuted)
        .lineLimit(1)
        .frame(minWidth: 48)
      button("plus", increaseLabel, isEnabled: canIncrease) { onStep(true) }
    }
    .fixedSize()
  }

  private func button(
    _ symbol: String, _ label: String, isEnabled: Bool, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.system(size: 15, weight: .bold))
        .foregroundStyle(.ryco.foreground)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
        .overlay { Circle().strokeBorder(.ryco.border) }
        .contentShape(.circle)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtleStrong, in: .circle))
    .disabled(!isEnabled)
    .opacity(isEnabled ? 1 : 0.4)
    .accessibilityLabel(label)
  }
}

/// A Home Screen icon to choose, drawn from its two colors and the mark's outline.
public struct RycoAppIconTile: View {
  /// The mark in a square grid, over a tile inset from the grid's edges.
  public struct Drawing: Sendable {
    let mark: Path
    let gridSize: CGFloat
    let inset: CGFloat
    let radius: CGFloat

    /// - Parameter markPath: SVG path data; nil when it uses more than `M`, `L`, `C` and `Z`.
    public init?(markPath: String, gridSize: CGFloat, inset: CGFloat, radius: CGFloat) {
      guard let mark = Path(svg: markPath), gridSize > 2 * inset else { return nil }
      self.mark = mark
      self.gridSize = gridSize
      self.inset = inset
      self.radius = radius
    }
  }

  private let title: String
  private let tile: Color
  private let mark: Color
  private let drawing: Drawing
  private let isSelected: Bool

  public init(_ title: String, tile: Color, mark: Color, drawing: Drawing, isSelected: Bool) {
    self.title = title
    self.tile = tile
    self.mark = mark
    self.drawing = drawing
    self.isSelected = isSelected
  }

  private static let size: CGFloat = 56

  public var body: some View {
    let scale = Self.size / (drawing.gridSize - 2 * drawing.inset)
    VStack(spacing: .ryco.x2) {
      drawing.mark
        .applying(
          CGAffineTransform(scaleX: scale, y: scale)
            .translatedBy(x: -drawing.inset, y: -drawing.inset)
        )
        .fill(mark)
        .frame(width: Self.size, height: Self.size)
        .background(tile, in: shape(drawing.radius * scale))
        // Keeps a tile of the card's own color visible.
        .overlay { shape(drawing.radius * scale).strokeBorder(.gray.opacity(0.25)) }
        .padding(.ryco.x1)
        .overlay {
          shape(18).strokeBorder(isSelected ? .ryco.accent : .clear, lineWidth: 2)
        }
      Text(title)
        .rycoFont(size: 12, lineHeight: 16, isSelected ? .medium : .regular)
        .foregroundStyle(isSelected ? .ryco.foreground : .ryco.foregroundMuted)
    }
    .frame(maxWidth: .infinity)
    .contentShape(.rect)
  }

  private func shape(_ radius: CGFloat) -> RoundedRectangle {
    RoundedRectangle(cornerRadius: radius, style: .continuous)
  }
}

extension Path {
  /// SVG path data of absolute `M`, `L`, `C` and `Z` commands, which is what the brand's marks use.
  init?(svg data: String) {
    var path = Path()
    let scanner = Scanner(string: data)
    scanner.charactersToBeSkipped = CharacterSet(charactersIn: " ,\n\t")
    func points(_ count: Int) -> [CGPoint]? {
      var points: [CGPoint] = []
      while points.count < count {
        guard let x = scanner.scanDouble(), let y = scanner.scanDouble() else { return nil }
        points.append(CGPoint(x: x, y: y))
      }
      return points
    }
    while let command = scanner.scanCharacter() {
      switch command {
      case "M":
        guard let to = points(1) else { return nil }
        path.move(to: to[0])
      case "L":
        guard let to = points(1) else { return nil }
        path.addLine(to: to[0])
      case "C":
        guard let to = points(3) else { return nil }
        path.addCurve(to: to[2], control1: to[0], control2: to[1])
      case "Z": path.closeSubpath()
      default: return nil
      }
    }
    guard !path.isEmpty else { return nil }
    self = path
  }
}

/// A page's search line, with a cross that empties it.
public struct RycoSearchField: View {
  @Environment(\.rycoLabels) private var words
  public enum Look: Sendable {
    /// A card among a page's cards.
    case card
    /// The grey capsule of a header.
    case header
  }

  private let prompt: String
  private let label: String
  private let look: Look
  private let clearLabel: String?
  @Binding private var text: String

  /// - Parameter label: What VoiceOver calls the field, where the prompt alone says too little.
  public init(
    _ prompt: String, text: Binding<String>, label: String? = nil, look: Look = .card,
    clearLabel: String? = nil
  ) {
    self.prompt = prompt
    self.label = label ?? prompt
    self.look = look
    self.clearLabel = clearLabel
    _text = text
  }

  public var body: some View {
    HStack(spacing: .ryco.x2) {
      switch look {
      case .card: RycoSymbol("magnifyingglass", size: 15).foregroundStyle(.ryco.iconSubtle)
      case .header: RycoLineIcon(.search, size: 18).foregroundStyle(.ryco.foregroundSecondary)
      }
      TextField(label, text: $text, prompt: Text(prompt).foregroundStyle(promptColor))
        .textFieldStyle(.plain)
        .accessibilityLabel(label)
        .rycoFont(size: 16)
        .foregroundStyle(.ryco.foreground)
        .autocorrectionDisabled()
        .submitLabel(.search)
        #if canImport(UIKit)
          .textInputAutocapitalization(.never)
        #endif
      if !text.isEmpty {
        Button {
          text = ""
        } label: {
          RycoSymbol("xmark.circle.fill", size: 15)
            .foregroundStyle(.ryco.iconSubtle)
            .frame(width: 24, height: .ryco.touchTarget)
            .contentShape(RycoTouchShape(.rect))
            // What it takes beyond the gap would be the end of the text.
            .padding(.leading, 2)
        }
        .buttonStyle(.rycoPress)
        .accessibilityLabel(clearLabel ?? words["clear"] ?? "Clear text")
      }
    }
    .padding(.horizontal, look == .card ? .ryco.x3 : .ryco.x3_5)
    // A header's line has one height; a card grows with the text.
    .frame(minHeight: 44, maxHeight: look == .header ? 44 : nil)
    .background(
      look == .card ? .ryco.card : .ryco.sidebarSearch,
      in: .ryco(look == .card ? .control : .panel))
  }

  private var promptColor: Color {
    look == .card ? .ryco.foregroundTertiary : .ryco.foregroundSecondary
  }
}
