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

/// The filled capsule of a screen's main action.
public struct RycoPrimaryButtonStyle: ButtonStyle {
  public enum Size: Sendable {
    case regular
    case compact
  }

  @Environment(\.isEnabled) private var isEnabled
  private let size: Size

  public init(size: Size = .regular) { self.size = size }

  public func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .rycoFont(.footnote, .bold)
      .foregroundStyle(.ryco.primaryForeground)
      .padding(.horizontal, size == .regular ? .ryco.x5 : .ryco.x4)
      .padding(.vertical, size == .regular ? .ryco.x3 : .ryco.x2_5)
      .background(.ryco.primary, in: .capsule)
      .contentShape(.capsule)
      .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
  }
}

extension ButtonStyle where Self == RycoPrimaryButtonStyle {
  public static var rycoPrimary: RycoPrimaryButtonStyle { RycoPrimaryButtonStyle() }
  public static func rycoPrimary(_ size: RycoPrimaryButtonStyle.Size) -> RycoPrimaryButtonStyle {
    RycoPrimaryButtonStyle(size: size)
  }
}
