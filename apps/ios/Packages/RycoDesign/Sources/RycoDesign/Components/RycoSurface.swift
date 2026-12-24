import SwiftUI

/// How glass surfaces draw. The default is right everywhere except where the system material
/// cannot render, such as an off-screen snapshot.
public enum RycoGlassMode: Sendable {
  /// Liquid Glass on iOS 26 and later, the opaque surface before.
  case automatic
  /// Always the opaque surface.
  case opaque
}

extension EnvironmentValues {
  @Entry public var rycoGlassMode: RycoGlassMode = .automatic
}

extension View {
  /// A filled, rounded surface with an optional 1 pt border. The border takes its own point of
  /// room around the content, as a React Native border does.
  public func rycoSurface(
    _ fill: Color, border: Color? = nil, radius: RycoRadius = .card
  ) -> some View {
    rycoSurface(fill, border: border, in: .ryco(radius))
  }

  /// The same for any shape, such as a capsule.
  public func rycoSurface(
    _ fill: Color, border: Color? = nil, in shape: some InsettableShape
  ) -> some View {
    padding(border == nil ? 0 : 1)
      .background(fill, in: shape)
      .overlay {
        if let border { shape.strokeBorder(border, lineWidth: 1) }
      }
  }

  /// The standard card: the card color, a hairline border and 16 pt corners.
  public func rycoCard(padding: CGFloat = .ryco.x4) -> some View {
    self.padding(padding)
      .rycoSurface(.ryco.card, border: .ryco.border)
  }

  /// A floating glass surface: Liquid Glass where the system has it, an opaque surface with a
  /// light top edge elsewhere.
  ///
  /// - Parameters:
  ///   - tint: replaces the theme's glass tint.
  ///   - isClear: the clear glass variant, for controls over media.
  public func rycoGlass(
    radius: RycoRadius = .glass, tint: Color? = nil, isClear: Bool = false
  ) -> some View {
    rycoGlass(in: .ryco(radius), tint: tint, isClear: isClear)
  }

  /// The same for any shape: `.rycoGlass(in: .capsule)`.
  public func rycoGlass(
    in shape: some InsettableShape, tint: Color? = nil, isClear: Bool = false
  ) -> some View {
    modifier(RycoGlassModifier(shape: shape, tint: tint, isClear: isClear))
  }
}

private struct RycoGlassModifier<S: InsettableShape>: ViewModifier {
  @Environment(\.rycoGlassMode) private var mode
  let shape: S
  let tint: Color?
  let isClear: Bool

  func body(content: Content) -> some View {
    if #available(iOS 26, macOS 26, *), mode == .automatic {
      content
        .padding(1)
        .background(.ryco.glassSurface, in: shape)
        .glassEffect((isClear ? Glass.clear : .regular).tint(tint ?? .ryco.glassTint), in: shape)
        .overlay { shape.strokeBorder(.ryco.border, lineWidth: 1) }
    } else {
      content
        .padding(1)
        .background {
          // The old fallback lays the translucent glass color over whatever is behind it. On the
          // screen color it looks the same, and content scrolling under it no longer shows through.
          shape.fill(.ryco.screen)
          shape.fill(.ryco.glassSurface)
          if let tint { shape.fill(tint) }
          Rectangle()
            .fill(.ryco.glassSpecular)
            .frame(height: 1)
            .padding(.top, 1)
            .frame(maxHeight: .infinity, alignment: .top)
            .clipShape(shape)
        }
        .overlay { shape.strokeBorder(.ryco.border, lineWidth: 1) }
    }
  }
}
