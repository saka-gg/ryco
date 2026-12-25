import SwiftUI

/// A short notice with a way back: "Task archived", Undo.
public struct RycoToast: Identifiable, Equatable, Sendable {
  public var id: Int
  public var message: String
  public var detail: String?
  /// "Undo", or "Undoing…" while it runs. Nil for a notice that only says something.
  public var actionTitle: String?
  /// What VoiceOver reads for the action: "Undo archive Fix login".
  public var actionAccessibilityLabel: String?
  public var isActionDisabled: Bool

  public init(
    id: Int, message: String, detail: String? = nil, actionTitle: String? = "Undo",
    actionAccessibilityLabel: String? = nil, isActionDisabled: Bool = false
  ) {
    self.id = id
    self.message = message
    self.detail = detail
    self.actionTitle = actionTitle
    self.actionAccessibilityLabel = actionAccessibilityLabel
    self.isActionDisabled = isActionDisabled
  }

  /// A drag past a quarter of the toast's width, or a fling away from where it lay, dismisses it.
  static func shouldDismiss(translation: CGFloat, velocity: CGFloat, width: CGFloat) -> Bool {
    abs(translation) > width * 0.25 || (abs(velocity) > 800 && translation * velocity > 0)
  }
}

extension View {
  /// Shows a toast above the bottom chrome. A new toast replaces the one on screen, and a sideways
  /// swipe dismisses it. The owner of the notice decides when it lapses.
  ///
  /// - Parameters:
  ///   - bottomInset: distance from the safe area; the default clears a 56 pt toolbar.
  ///   - trailingInset: room at the right, for a floating button beside the toast.
  public func rycoToast(
    _ toast: RycoToast?, bottomInset: CGFloat = 76, trailingInset: CGFloat = 21, onAction: @escaping (RycoToast) -> Void,
    onDismiss: @escaping (RycoToast) -> Void
  ) -> some View {
    overlay(alignment: .bottom) {
      RycoToastHost(toast: toast, onAction: onAction, onDismiss: onDismiss)
        .padding(.leading, 21)
        .padding(.trailing, trailingInset)
        .padding(.bottom, bottomInset)
    }
  }
}

private struct RycoToastHost: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  let toast: RycoToast?
  let onAction: (RycoToast) -> Void
  let onDismiss: (RycoToast) -> Void

  var body: some View {
    ZStack {
      if let toast {
        SwipeableToast(
          toast: toast, onAction: { onAction(toast) }, onDismiss: { onDismiss(toast) }
        )
        .id(toast.id)
        .transition(transition)
      }
    }
    .animation(reduceMotion ? nil : .ryco(.enter), value: toast?.id)
    .onChange(of: toast, initial: true) { old, new in
      // Announced once its action can run.
      guard let new, !new.isActionDisabled, old != new || old == nil else { return }
      let text = [new.message, new.detail].compactMap(\.self).joined(separator: ": ")
      let action = new.actionTitle.map { " \($0) available." } ?? ""
      AccessibilityNotification.Announcement("\(text).\(action)").post()
    }
  }

  private var transition: AnyTransition {
    if reduceMotion { return .identity }
    return .asymmetric(
      insertion: .scale(scale: 0.96).combined(with: .opacity).animation(.ryco(.enter)),
      removal: .opacity.animation(.ryco(.exit)))
  }
}

private struct SwipeableToast: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var offset: CGFloat = 0
  @State private var width: CGFloat = 0
  let toast: RycoToast
  let onAction: () -> Void
  let onDismiss: () -> Void

  var body: some View {
    RycoToastView(toast, action: onAction)
      .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 }
      .offset(x: offset)
      .gesture(
        DragGesture(minimumDistance: 10)
          .onChanged { offset = $0.translation.width }
          .onEnded { drag in
            let translation = drag.translation.width
            let leaves = RycoToast.shouldDismiss(
              translation: translation, velocity: drag.velocity.width, width: width)
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.16)) {
              offset = leaves ? (translation < 0 ? -1 : 1) * (width + 24) : 0
            } completion: {
              if leaves { onDismiss() }
            }
          }
      )
      .accessibilityAction(.escape, onDismiss)
  }
}

/// The toast itself, without its placement and swipe.
public struct RycoToastView: View {
  private let toast: RycoToast
  private let action: () -> Void

  public init(_ toast: RycoToast, action: @escaping () -> Void) {
    self.toast = toast
    self.action = action
  }

  public var body: some View {
    HStack(spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: 0) {
        Text(toast.message)
          .rycoFont(size: 14, lineHeight: 19)
          .foregroundStyle(.ryco.foreground)
        if let detail = toast.detail {
          Text(detail)
            .rycoFont(size: 12, lineHeight: 16)
            .foregroundStyle(.ryco.foregroundSecondary)
            .lineLimit(1)
        }
      }
      .multilineTextAlignment(.leading)
      .frame(maxWidth: .infinity, alignment: .leading)
      if let actionTitle = toast.actionTitle {
        Button(action: action) {
          Text(actionTitle)
            .rycoFont(size: 14, lineHeight: 19, .medium)
            .foregroundStyle(.ryco.accentStrong)
            .fixedSize()
            .padding(.horizontal, .ryco.x3)
            .frame(minHeight: .ryco.touchTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.rycoPress)
        .disabled(toast.isActionDisabled)
        .accessibilityLabel(toast.actionAccessibilityLabel ?? actionTitle)
      }
    }
    .padding(.leading, 18)
    .padding(.trailing, .ryco.x2)
    .padding(.vertical, .ryco.x1)
    .frame(minHeight: 52)
    .background {
      RoundedRectangle(cornerRadius: 26, style: .circular)
        .fill(.ryco.popover)
        .strokeBorder(.ryco.border, lineWidth: 1)
        .shadow(color: RycoPanelColor.shadow, radius: 12, y: 6)
    }
  }
}
