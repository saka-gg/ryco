import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// Where a panel stands on the screen.
public struct RycoPanelPlace: Equatable, Sendable {
  enum Vertical: Equatable {
    /// Below the safe area's top.
    case top(CGFloat)
    /// Its lower edge at this height of the screen.
    case above(CGFloat)
  }

  let alignment: HorizontalAlignment
  let vertical: Vertical
  let inset: CGFloat
  /// Nil fills the screen between the insets.
  let width: CGFloat?
  let dims: Bool

  /// Under a control of a tab's header, over a list that stays as it is.
  public static func header(_ alignment: HorizontalAlignment, width: CGFloat) -> Self {
    Self(alignment: alignment, vertical: .top(48), inset: .ryco.x4, width: width, dims: false)
  }

  /// Over a floating button, whose upper edge is at `y` of the screen.
  public static func above(_ y: CGFloat) -> Self {
    Self(alignment: .trailing, vertical: .above(y - .ryco.x3), inset: .ryco.x5, width: 268, dims: false)
  }

  /// In front of a dimmed screen: what one row is about.
  public static let front = Self(
    alignment: .center, vertical: .top(68), inset: .ryco.x10, width: nil, dims: true)
}

enum RycoPanelColor {
  static let shadow = Color(light: "rgba(0,0,0,0.12)", dark: "rgba(0,0,0,0.32)")
}

extension View {
  /// A panel over the whole screen, bars included. A tap beside it closes it.
  ///
  ///     header.rycoPanel(item: $open, place: { _ in .header(.leading, width: 316) }) { _ in
  ///       RycoMachinePanel(…)
  ///     }
  ///
  /// - Parameter onDismiss: runs once the panel is gone. What opens then may take the keyboard.
  public func rycoPanel<Item: Identifiable>(
    item: Binding<Item?>, place: @escaping (Item) -> RycoPanelPlace,
    onDismiss: @escaping () -> Void = {},
    @ViewBuilder content: @escaping (Item) -> some View
  ) -> some View {
    modifier(
      RycoOverlayModifier(item: item, opening: .enter, closing: nil, onDismiss: onDismiss) { shown, isShown in
        PanelScreen(place: place(shown), isShown: isShown, close: { item.wrappedValue = nil }) {
          content(shown)
        }
      })
  }
}

private struct PanelScreen<Content: View>: View {
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  let place: RycoPanelPlace
  let isShown: Bool
  let close: () -> Void
  @ViewBuilder let content: Content

  var body: some View {
    GeometryReader { screen in
      let frame = screen.frame(in: .global)
      ZStack(alignment: Alignment(horizontal: place.alignment, vertical: vertical)) {
        Rectangle()
          .fill(place.dims ? .ryco.backdrop : .clear)
          .opacity(isShown ? 1 : 0)
          .contentShape(.rect)
          .ignoresSafeArea()
          .onTapGesture(perform: close)
          .accessibilityHidden(true)
        RycoFittingScrollView { content.padding(6) }
          .frame(maxWidth: width)
          .rycoPanelSurface()
          .scaleEffect(isShown ? 1 : 0.96)
          .opacity(isShown ? 1 : 0)
          .padding(.horizontal, inset)
          .padding(.top, topInset)
          .padding(.bottom, bottomInset(in: frame))
          .accessibilityElement(children: .contain)
          .accessibilityAddTraits(.isModal)
          .accessibilityAction(.escape, close)
      }
    }
  }

  private var isWide: Bool { place.width == nil || dynamicTypeSize.isAccessibilitySize }
  private var width: CGFloat { isWide ? .infinity : place.width ?? .infinity }
  private var inset: CGFloat {
    dynamicTypeSize.isAccessibilitySize ? .ryco.x4 : place.inset
  }

  private var vertical: VerticalAlignment {
    if case .top = place.vertical { .top } else { .bottom }
  }

  private var topInset: CGFloat {
    if case .top(let inset) = place.vertical { inset } else { .ryco.x4 }
  }

  private func bottomInset(in frame: CGRect) -> CGFloat {
    if case .above(let y) = place.vertical { max(0, frame.maxY - y) } else { .ryco.x4 }
  }
}

extension View {
  /// The panel's surface, without its placement.
  func rycoPanelSurface() -> some View {
    clipShape(.ryco(.popover))
      .background {
        RoundedRectangle.ryco(.popover)
          .fill(.regularMaterial)
          .shadow(color: RycoPanelColor.shadow, radius: 20, y: 12)
      }
      .background(.ryco.popover, in: .ryco(.popover))
      .overlay { RoundedRectangle.ryco(.popover).strokeBorder(.ryco.border, lineWidth: 1) }
  }
}

/// A line of a panel that does something.
public struct RycoPanelRow<Label: View>: View {
  private let isSelected: Bool?
  private let minHeight: CGFloat
  private let action: () -> Void
  private let label: Label

  /// - Parameter isSelected: nil for a line that is not a choice.
  public init(
    isSelected: Bool? = nil, minHeight: CGFloat = 44, action: @escaping () -> Void,
    @ViewBuilder label: () -> Label
  ) {
    self.isSelected = isSelected
    self.minHeight = minHeight
    self.action = action
    self.label = label()
  }

  public var body: some View {
    Button(action: action) {
      HStack(spacing: .ryco.x3) { label }
        .foregroundStyle(.ryco.foreground)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .leading)
        .padding(.horizontal, .ryco.x3)
        .background(isSelected == true ? .ryco.subtleStrong : .clear, in: .ryco(.control))
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtleStrong, in: .ryco(.control)))
    .accessibilityAddTraits(isSelected == true ? .isSelected : [])
  }
}

/// One entry of a ``RycoPanelMenu``.
public struct RycoPanelEntry: Identifiable, Equatable, Sendable {
  public var id: String
  public var title: String
  public var detail: String?
  public var glyph: RycoLineGlyph
  public var count: Int?
  /// Nil for an entry that is not a choice.
  public var isSelected: Bool?
  public var isDisabled: Bool

  public init(
    id: String, title: String, detail: String? = nil, glyph: RycoLineGlyph, count: Int? = nil,
    isSelected: Bool? = nil, isDisabled: Bool = false
  ) {
    self.id = id
    self.title = title
    self.detail = detail
    self.glyph = glyph
    self.count = count
    self.isSelected = isSelected
    self.isDisabled = isDisabled
  }
}

/// A panel's list of entries: "Show chats of", or the ways to start.
public struct RycoPanelMenu: View {
  private let title: String?
  private let entries: [RycoPanelEntry]
  private let onSelect: (String) -> Void

  public init(
    _ entries: [RycoPanelEntry], title: String? = nil, onSelect: @escaping (String) -> Void
  ) {
    self.entries = entries
    self.title = title
    self.onSelect = onSelect
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let title {
        Text(title)
          .rycoFont(size: 12, lineHeight: 16, .medium)
          .foregroundStyle(.ryco.foregroundSecondary)
          .padding(.horizontal, .ryco.x3)
          .padding(.top, .ryco.x2)
          .padding(.bottom, .ryco.x1)
          .accessibilityAddTraits(.isHeader)
      }
      ForEach(entries) { entry in
        RycoPanelRow(isSelected: entry.isSelected) {
          onSelect(entry.id)
        } label: {
          HStack(spacing: .ryco.x2_5) {
            RycoLineIcon(entry.glyph)
            VStack(alignment: .leading, spacing: 0) {
              Text(entry.title).rycoFont(size: 15, lineHeight: 20)
              if let detail = entry.detail {
                Text(detail)
                  .rycoFont(size: 12, lineHeight: 16)
                  .foregroundStyle(.ryco.foregroundSecondary)
              }
            }
            if let count = entry.count {
              Spacer(minLength: 0)
              Text(count, format: .number.grouping(.never))
                .monospacedDigit()
                .rycoFont(size: 12, lineHeight: 16)
                .foregroundStyle(.ryco.foregroundSecondary)
            }
          }
          .padding(.vertical, .ryco.x1)
        }
        .disabled(entry.isDisabled)
        .opacity(entry.isDisabled ? 0.4 : 1)
        .accessibilityIdentifier("panel.\(entry.id)")
      }
    }
  }
}

/// What a row leaves out, over what can be done with it.
public struct RycoDetailsPanel: View {
  /// "Branch", "main".
  public struct Fact: Identifiable, Equatable, Sendable {
    public var label: String
    public var value: String

    public var id: String { label }

    public init(_ label: String, _ value: String) {
      self.label = label
      self.value = value
    }
  }

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  private let title: String
  private let facts: [Fact]
  private let entries: [RycoPanelEntry]
  private let onSelect: (String) -> Void

  public init(
    _ title: String, facts: [Fact], entries: [RycoPanelEntry],
    onSelect: @escaping (String) -> Void
  ) {
    self.title = title
    self.facts = facts
    self.entries = entries
    self.onSelect = onSelect
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(title)
        .rycoFont(size: 16, lineHeight: 22, .bold)
        .foregroundStyle(.ryco.foreground)
        .padding(.horizontal, .ryco.x3)
        .padding(.top, .ryco.x2_5)
        .padding(.bottom, .ryco.x2)
        .accessibilityAddTraits(.isHeader)
      VStack(alignment: .leading, spacing: 3) {
        ForEach(facts, content: row)
      }
      .rycoFont(size: 13, lineHeight: 18)
      .padding(.horizontal, .ryco.x3)
      .padding(.bottom, 6)
      Rectangle().fill(.ryco.border).frame(height: 1)
        .padding(.vertical, 6)
        .padding(.horizontal, .ryco.x3)
      RycoPanelMenu(entries, onSelect: onSelect)
    }
  }

  @ViewBuilder private func row(_ fact: Fact) -> some View {
    let isLarge = dynamicTypeSize.isAccessibilitySize
    let layout =
      isLarge
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(alignment: .top, spacing: .ryco.x2))
    layout {
      Text(fact.label)
        .foregroundStyle(.ryco.foregroundSecondary)
        .frame(width: isLarge ? nil : 86, alignment: .leading)
      Text(fact.value)
        .foregroundStyle(.ryco.foreground)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityElement(children: .combine)
  }
}

// MARK: - Touch and hold

/// A button that does something else when it is held for 0.45 s. The tap does not run then.
public struct RycoHoldButton<Label: View>: View {
  @State private var hold = Hold()
  private let action: () -> Void
  private let onHold: (() -> Void)?
  private let label: Label

  @MainActor private final class Hold {
    var isHeld = false
  }

  public init(
    action: @escaping () -> Void, onHold: (() -> Void)?, @ViewBuilder label: () -> Label
  ) {
    self.action = action
    self.onHold = onHold
    self.label = label()
  }

  public var body: some View {
    let button = Button {
      if !hold.isHeld { action() }
    } label: {
      label
    }
    if let onHold {
      button.modifier(
        HoldGesture {
          hold.isHeld = true
          onHold()
        } onEnd: {
          // The button hears of the finger at about the same time.
          Task {
            try? await Task.sleep(for: .milliseconds(50))
            hold.isHeld = false
          }
        })
    } else {
      button
    }
  }
}

private struct HoldGesture: ViewModifier {
  static let duration = 0.45
  let onHold: () -> Void
  let onEnd: () -> Void

  func body(content: Content) -> some View {
    #if canImport(UIKit)
      content
        .gesture(HoldRecognizer(onHold: onHold, onEnd: onEnd))
    #else
      content.simultaneousGesture(
        LongPressGesture(minimumDuration: Self.duration).onEnded { _ in
          onHold()
          onEnd()
        })
    #endif
  }
}

#if canImport(UIKit)
  /// UIKit's recognizer rather than a `LongPressGesture`, which would keep the list from
  /// scrolling under a finger that goes down on a row.
  private struct HoldRecognizer: UIGestureRecognizerRepresentable {
    let onHold: () -> Void
    let onEnd: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
      let recognizer = UILongPressGestureRecognizer()
      recognizer.minimumPressDuration = HoldGesture.duration
      recognizer.delegate = context.coordinator
      return recognizer
    }

    func handleUIGestureRecognizerAction(
      _ recognizer: UILongPressGestureRecognizer, context: Context
    ) {
      switch recognizer.state {
      case .began:
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        onHold()
      case .ended, .cancelled, .failed: onEnd()
      default: break
      }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
      func gestureRecognizer(
        _: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer
      ) -> Bool { true }
    }
  }
#endif
