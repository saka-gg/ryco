import SwiftUI

/// The durations and curves of `lib/motion.ts`.
public enum RycoMotion: String, CaseIterable, Sendable {
  /// Quick settling after a gesture, without overshoot.
  case spring
  /// Something appears: 220 ms.
  case enter
  /// Something leaves: 100 ms.
  case exit
  /// A container changes its size: 300 ms.
  case resize
  /// A menu level leaves: 40 ms.
  case levelOut
  /// The next menu level appears: 240 ms.
  case levelIn
  /// One face fades to another, such as the chosen machine: 300 ms.
  case fade
  /// One floating control slides out from behind another: 240 ms.
  case separate

  public var animation: Animation {
    switch self {
    // The old spring (mass 0.8, stiffness 440, damping 30) clamps its small overshoot. SwiftUI
    // cannot clamp, so this one has the damping at which the same spring no longer overshoots.
    case .spring: .interpolatingSpring(mass: 0.8, stiffness: 440, damping: 37.5)
    case .enter: .timingCurve(0.16, 1, 0.3, 1, duration: duration)
    case .exit, .levelOut: .timingCurve(0.4, 0, 1, 1, duration: duration)
    case .resize, .levelIn: .timingCurve(0.22, 0.85, 0.25, 1, duration: duration)
    case .fade: .timingCurve(0.25, 0.1, 0.25, 1, duration: duration)
    case .separate: .timingCurve(0.215, 0.61, 0.355, 1, duration: duration)
    }
  }

  /// Seconds; for the spring, about when it has settled.
  public var duration: Double {
    switch self {
    case .spring: 0.3
    case .enter: 0.22
    case .exit: 0.1
    case .resize: 0.3
    case .levelOut: 0.04
    case .levelIn: 0.24
    case .fade: 0.3
    case .separate: 0.24
    }
  }

  /// Nil under Reduce Motion, so that `withAnimation` jumps to the end, as the old app does.
  public func animation(reduceMotion: Bool) -> Animation? {
    reduceMotion ? nil : animation
  }
}

extension Animation {
  /// Prefer `.rycoAnimation(_:value:)`, which respects Reduce Motion.
  public static func ryco(_ motion: RycoMotion) -> Animation { motion.animation }
}

extension View {
  /// Animates changes of `value`, unless Reduce Motion is on.
  public func rycoAnimation(_ motion: RycoMotion, value: some Equatable) -> some View {
    modifier(RycoAnimationModifier(motion: motion, value: value))
  }

  /// Fades the view in when it appears.
  public func rycoReveal() -> some View { modifier(RycoRevealModifier()) }
}

private struct RycoAnimationModifier<Value: Equatable>: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  let motion: RycoMotion
  let value: Value

  func body(content: Content) -> some View {
    content.animation(motion.animation(reduceMotion: reduceMotion), value: value)
  }
}

private struct RycoRevealModifier: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var isShown = false

  func body(content: Content) -> some View {
    content
      .opacity(isShown || reduceMotion ? 1 : 0)
      .onAppear {
        withAnimation(RycoMotion.enter.animation(reduceMotion: reduceMotion)) { isShown = true }
      }
  }
}
