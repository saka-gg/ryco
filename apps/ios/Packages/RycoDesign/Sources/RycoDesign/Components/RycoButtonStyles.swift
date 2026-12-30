import SwiftUI

/// Dims a control while it is pressed, and optionally fills its shape: the touch feedback of
/// every custom control.
public struct RycoPressStyle: ButtonStyle {
  private let opacity: Double
  private let fill: Color?
  private let shape: AnyShape

  public init(opacity: Double = 0.7, fill: Color? = nil, in shape: some Shape = .capsule) {
    self.opacity = opacity
    self.fill = fill
    self.shape = AnyShape(shape)
  }

  public func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background {
        if configuration.isPressed, let fill { shape.fill(fill) }
      }
      .opacity(configuration.isPressed ? opacity : 1)
  }
}

extension ButtonStyle where Self == RycoPressStyle {
  /// Only the pressed feedback: `.buttonStyle(.rycoPress)`.
  public static var rycoPress: RycoPressStyle { RycoPressStyle() }

  /// Pressed feedback with its own opacity or a fill.
  public static func rycoPress(
    opacity: Double = 0.7, fill: Color? = nil, in shape: some Shape = .capsule
  ) -> RycoPressStyle {
    RycoPressStyle(opacity: opacity, fill: fill, in: shape)
  }
}

/// Where a finger reaches a control that looks smaller: its own shape, grown around the middle to
/// at least 44 pt each way. The control's size follows the text, so a fixed margin would not do.
///
///     .contentShape(RycoTouchShape(.capsule))
public struct RycoTouchShape<Base: Shape>: Shape {
  private let base: Base

  public init(_ base: Base) { self.base = base }

  public func path(in rect: CGRect) -> Path {
    let target = CGFloat.ryco.touchTarget
    return base.path(
      in: rect.insetBy(
        dx: min(0, (rect.width - target) / 2), dy: min(0, (rect.height - target) / 2)))
  }
}

extension Shape where Self == RoundedRectangle {
  /// A capsule for as long as a button has one line or two; a taller one would cut its text.
  static var rycoButton: RoundedRectangle { .rect(cornerRadius: 27) }
}

/// The filled capsule of a screen's main action.
/// Red for what takes something away (`role: .destructive`).
public struct RycoPrimaryButtonStyle: ButtonStyle {
  public enum Size: Sendable {
    case regular
    case compact
    /// As wide as its container and 54 pt high: the main action of a first screen or a form.
    case large
  }

  @Environment(\.isEnabled) private var isEnabled
  private let size: Size

  public init(size: Size = .regular) { self.size = size }

  public func makeBody(configuration: Configuration) -> some View {
    let isDestructive = configuration.role == .destructive
    configuration.label
      .rycoFont(size == .large ? .body : .footnote, .bold)
      .multilineTextAlignment(.center)
      .foregroundStyle(isDestructive ? .white : .ryco.primaryForeground)
      .padding(.horizontal, size == .compact ? .ryco.x4 : .ryco.x5)
      .padding(.vertical, size == .regular ? .ryco.x3 : .ryco.x2_5)
      .frame(maxWidth: size == .large ? .infinity : nil, minHeight: size == .large ? 54 : nil)
      .background(isDestructive ? .ryco.dangerForeground : .ryco.primary, in: .rycoButton)
      .contentShape(RycoTouchShape(.rycoButton))
      .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
  }
}

extension ButtonStyle where Self == RycoPrimaryButtonStyle {
  public static var rycoPrimary: RycoPrimaryButtonStyle { RycoPrimaryButtonStyle() }
  public static func rycoPrimary(_ size: RycoPrimaryButtonStyle.Size) -> RycoPrimaryButtonStyle {
    RycoPrimaryButtonStyle(size: size)
  }
}

/// The outlined capsule beside a large primary button: the other way on.
public struct RycoQuietButtonStyle: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled

  public init() {}

  public func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .rycoFont(.body, .bold)
      .multilineTextAlignment(.center)
      .foregroundStyle(.ryco.foreground)
      .padding(.horizontal, .ryco.x5)
      .padding(.vertical, .ryco.x2_5)
      .frame(maxWidth: .infinity, minHeight: 54)
      .rycoSurface(.ryco.card, border: .ryco.border, in: .rycoButton)
      .contentShape(.rycoButton)
      .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
  }
}

extension ButtonStyle where Self == RycoQuietButtonStyle {
  public static var rycoQuiet: RycoQuietButtonStyle { RycoQuietButtonStyle() }
}

/// A small outlined button for what can be done with a row: "Share", "Revoke".
public struct RycoRowActionButtonStyle: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled

  public init() {}

  public func makeBody(configuration: Configuration) -> some View {
    let isDestructive = configuration.role == .destructive
    configuration.label
      .rycoFont(.label, .bold)
      .foregroundStyle(isDestructive ? .ryco.dangerForeground : .ryco.foreground)
      .padding(.horizontal, .ryco.x3_5)
      .frame(minHeight: 40)
      .rycoSurface(
        configuration.isPressed ? .ryco.subtle : .clear,
        border: isDestructive ? .ryco.dangerBorder : .ryco.border, radius: .control
      )
      .contentShape(RycoTouchShape(.rect))
      .opacity(isEnabled ? 1 : 0.4)
  }
}

extension ButtonStyle where Self == RycoRowActionButtonStyle {
  public static var rycoRowAction: RycoRowActionButtonStyle { RycoRowActionButtonStyle() }
}
