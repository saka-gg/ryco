import SwiftUI

/// What a screen or a list shows while it has nothing.
public struct RycoEmptyState: View {
  public enum Variant: Sendable {
    /// A card within a list.
    case card
    /// Centered text on the screen itself.
    case plain
  }

  private let title: String
  private let detail: String
  private let variant: Variant
  private let actionTitle: String?
  private let action: () -> Void

  public init(_ title: String, detail: String, variant: Variant = .card) {
    self.init(title, detail: detail, variant: variant, actionTitle: nil, action: {})
  }

  public init(
    _ title: String, detail: String, variant: Variant = .card, actionTitle: String?,
    action: @escaping () -> Void
  ) {
    self.title = title
    self.detail = detail
    self.variant = variant
    self.actionTitle = actionTitle
    self.action = action
  }

  public var body: some View {
    switch variant {
    case .card:
      VStack(alignment: .leading, spacing: 0) {
        Text(title)
          .rycoFont(.headline, .bold)
          .foregroundStyle(.ryco.foreground)
        Text(detail)
          .rycoFont(.footnote, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x2)
        if let actionTitle {
          Button(actionTitle, action: action)
            .buttonStyle(.rycoPrimary(.compact))
            .padding(.top, .ryco.x4)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.ryco.x5)
      .rycoSurface(.ryco.card, border: .ryco.border, radius: .panel)
    case .plain:
      VStack(spacing: 0) {
        RycoWholeWords(title) { $0.rycoFont(.title, .bold) }
          .foregroundStyle(.ryco.foreground)
          .fixedSize(horizontal: false, vertical: true)
        Text(detail)
          .rycoFont(.body, leading: .normal)
          .foregroundStyle(.ryco.foregroundMuted)
          // The stack, a fraction of a point short, would cut its last line off.
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, .ryco.x2)
        if let actionTitle {
          Button(actionTitle, action: action)
            .buttonStyle(.rycoPrimary)
            .padding(.top, .ryco.x5)
        }
      }
      .multilineTextAlignment(.center)
      .frame(maxWidth: .infinity)
      .padding(.ryco.x8)
    }
  }
}

/// In place of a screen's content: in the middle of it, and scrolling once the text is too large for
/// the screen.
public struct RycoCenteredContent<Content: View>: View {
  private let content: Content

  public init(@ViewBuilder content: () -> Content) { self.content = content() }

  public var body: some View {
    GeometryReader { screen in
      ScrollView {
        content.frame(maxWidth: .infinity, minHeight: screen.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
  }
}

/// An error in the flow of a screen.
public struct RycoErrorBanner: View {
  private let message: String

  public init(_ message: String) { self.message = message }

  public var body: some View {
    Text(message)
      .rycoFont(.footnote, .medium)
      .foregroundStyle(.ryco.dangerForeground)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x3_5)
      .padding(.vertical, .ryco.x3)
      .rycoSurface(.ryco.danger, border: .ryco.dangerBorder)
  }
}

/// The whole screen while the app starts or a page loads.
public struct RycoLoadingScreen: View {
  public enum MessagePlacement: Sendable {
    case aboveSpinner
    case belowSpinner
  }

  private let message: String
  private let placement: MessagePlacement

  public init(_ message: String, placement: MessagePlacement = .belowSpinner) {
    self.message = message
    self.placement = placement
  }

  public var body: some View {
    VStack(spacing: .ryco.x5) {
      RycoWordmark.compact
      if placement == .aboveSpinner { label }
      GalleryLive {
        ProgressView().controlSize(.large).tint(.ryco.spinner)
      } still: {
        NativeControlNote()
      }
      if placement == .belowSpinner { label }
    }
    .padding(.horizontal, .ryco.x6)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color.ryco.screen.ignoresSafeArea())
  }

  private var label: some View {
    Text(message)
      .rycoFont(.headline, .bold)
      .foregroundStyle(.ryco.foreground)
      .multilineTextAlignment(.center)
  }
}

/// A 2 pt line at the top of a view that loads. Place it with
/// `.overlay(alignment: .top) { RycoLoadingStrip() }`.
public struct RycoLoadingStrip: View {
  private let progress: Double?

  /// - Parameter progress: from 0 to 1; nil while the end is not known.
  public init(progress: Double? = nil) { self.progress = progress }

  public var body: some View {
    GeometryReader { geometry in
      if let progress {
        UnevenRoundedRectangle(bottomTrailingRadius: 1, topTrailingRadius: 1)
          .fill(.ryco.primary)
          .frame(width: geometry.size.width * min(1, max(0, progress)))
      } else {
        IndeterminateStrip(width: geometry.size.width)
      }
    }
    .frame(height: 2)
    .clipped()
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

private struct IndeterminateStrip: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  let width: CGFloat

  var body: some View {
    let indicator = max(48, width * 0.3)
    Capsule()
      .fill(.ryco.primary)
      .frame(width: indicator)
      .keyframeAnimator(initialValue: reduceMotion ? 0.5 : 0, repeating: !reduceMotion) {
        view, travel in
        view.offset(x: (width + indicator) * travel - indicator)
      } keyframes: { _ in
        // Quadratic ease in and out, as a cubic curve.
        LinearKeyframe(
          reduceMotion ? 0.5 : 1, duration: 1.1,
          timingCurve: .bezier(
            startControlPoint: UnitPoint(x: 0.455, y: 0.03),
            endControlPoint: UnitPoint(x: 0.515, y: 0.955)))
      }
  }
}
