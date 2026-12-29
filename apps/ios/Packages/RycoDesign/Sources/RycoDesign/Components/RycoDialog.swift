import SwiftUI

extension View {
  /// A small form in the middle of a dimmed screen, for one question that stops everything else.
  /// It covers the bars too. For a plain question use `.alert`.
  public func rycoDialog<Item: Identifiable>(
    item: Binding<Item?>, @ViewBuilder content: @escaping (Item) -> some View
  ) -> some View {
    modifier(
      RycoOverlayModifier(item: item, opening: .fade, closing: .fade) { item, isShown in
        ZStack {
          Rectangle().fill(.ryco.backdrop).ignoresSafeArea()
          RycoDialogCard { content(item) }
            .padding(.horizontal, .ryco.x6)
        }
        .opacity(isShown ? 1 : 0)
      })
  }

  /// A card over the dimmed screen and right above the keyboard, for entering something quickly.
  /// A tap beside it closes it. It is as tall as its content, which scrolls where there is no room.
  ///
  /// - Parameter onDismiss: runs once the card is gone, for example to open what was entered.
  public func rycoKeyboardCard<Item: Identifiable>(
    item: Binding<Item?>, onDismiss: @escaping () -> Void = {},
    @ViewBuilder content: @escaping (Item) -> some View
  ) -> some View {
    modifier(
      RycoOverlayModifier(item: item, opening: .fade, closing: .fade, onDismiss: onDismiss) {
        shown, isShown in
        ZStack(alignment: .bottom) {
          Button {
            item.wrappedValue = nil
          } label: {
            Rectangle().fill(.ryco.backdrop).ignoresSafeArea()
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Close")
          RycoKeyboardCard { content(shown) }
        }
        .opacity(isShown ? 1 : 0)
      })
  }
}

/// Shows something over the whole screen, bars included. The cover itself comes and goes at once;
/// what is in it moves by itself.
struct RycoOverlayModifier<Item: Identifiable, Overlay: View>: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Binding var item: Item?
  let opening: RycoMotion
  /// Nil leaves at once.
  let closing: RycoMotion?
  /// Runs once the overlay is gone.
  var onDismiss: () -> Void = {}
  @ViewBuilder let overlay: (_ item: Item, _ isShown: Bool) -> Overlay
  /// Stays while the overlay moves out.
  @State private var presented: Item?
  @State private var isShown = false

  func body(content: Content) -> some View {
    content
      .onChange(of: item?.id) {
        if let item {
          withoutAnimation { presented = item }
        } else {
          withAnimation(closing?.animation(reduceMotion: reduceMotion)) {
            isShown = false
          } completion: {
            // Another one may have opened meanwhile.
            if item == nil { withoutAnimation { presented = nil } }
          }
        }
      }
      .cover(item: $presented, onDismiss: onDismiss) { presented in
        overlay(presented, isShown)
          .onAppear {
            withAnimation(opening.animation(reduceMotion: reduceMotion)) { isShown = true }
          }
          .presentationBackground(.clear)
      }
  }

  private func withoutAnimation(_ change: () -> Void) {
    var transaction = Transaction()
    transaction.disablesAnimations = true
    withTransaction(transaction, change)
  }
}

extension View {
  @ViewBuilder fileprivate func cover<Item: Identifiable>(
    item: Binding<Item?>, onDismiss: @escaping () -> Void,
    @ViewBuilder content: @escaping (Item) -> some View
  ) -> some View {
    #if os(iOS)
      fullScreenCover(item: item, onDismiss: onDismiss, content: content)
    #else
      sheet(item: item, onDismiss: onDismiss, content: content)
    #endif
  }
}

/// The dialog's card, without its placement.
struct RycoDialogCard<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x4) { content }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.x5)
      .padding(.top, .ryco.x5)
      .padding(.bottom, .ryco.x4)
      .background(.ryco.card, in: RoundedRectangle(cornerRadius: 24, style: .circular))
      .frame(maxWidth: 448)
      .accessibilityAddTraits(.isModal)
  }
}

private struct RycoKeyboardCard<Content: View>: View {
  @State private var contentHeight: CGFloat = 120
  @ViewBuilder let content: Content

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x3) { content }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .ryco.x4)
        .padding(.top, .ryco.x3)
        .padding(.bottom, .ryco.x2)
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { contentHeight = $0 }
    }
    .scrollBounceBehavior(.basedOnSize)
    .frame(maxHeight: contentHeight)
    .rycoSurface(
      .ryco.card, border: .ryco.border, in: RoundedRectangle(cornerRadius: 26, style: .circular))
    .padding(.ryco.x2)
    .accessibilityElement(children: .contain)
    .accessibilityAddTraits(.isModal)
  }
}

/// One of a few equal choices side by side, such as "Minutes", "Hours", "Days".
public struct RycoChoiceRow<Value: Hashable>: View {
  private let choices: [RycoChoice<Value>]
  @Binding private var selection: Value

  public init(_ choices: [RycoChoice<Value>], selection: Binding<Value>) {
    self.choices = choices
    _selection = selection
  }

  public var body: some View {
    HStack(spacing: .ryco.x2) {
      ForEach(choices) { choice in
        let isSelected = choice.value == selection
        Button {
          selection = choice.value
        } label: {
          Text(choice.title)
            .rycoFont(.footnote, .medium)
            .foregroundStyle(.ryco.foreground)
            .frame(maxWidth: .infinity, minHeight: .ryco.touchTarget)
            .background(isSelected ? .ryco.subtleStrong : .ryco.subtle, in: .ryco(.control))
            .contentShape(.ryco(.control))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(choice.accessibilityLabel ?? choice.title)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
      }
    }
  }
}

/// A value with a step back and a step on: "Day ‹ Tomorrow ›".
public struct RycoStepperRow: View {
  private let title: String
  private let value: String
  private let canStepBack: Bool
  private let onStep: (_ isForward: Bool) -> Void

  public init(
    _ title: String, value: String, canStepBack: Bool = true,
    onStep: @escaping (_ isForward: Bool) -> Void
  ) {
    self.title = title
    self.value = value
    self.canStepBack = canStepBack
    self.onStep = onStep
  }

  public var body: some View {
    HStack(spacing: .ryco.x2) {
      Text(title)
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.foregroundMuted)
        .padding(.leading, .ryco.x1)
        .frame(width: 48, alignment: .leading)
      step("Earlier", systemImage: "chevron.left") { onStep(false) }
        .disabled(!canStepBack)
        .opacity(canStepBack ? 1 : 0.3)
      Text(value)
        .rycoFont(.body, .medium)
        .monospacedDigit()
        .foregroundStyle(.ryco.foreground)
        .lineLimit(1)
        .frame(maxWidth: .infinity)
      step("Later", systemImage: "chevron.right") { onStep(true) }
    }
    .padding(.horizontal, .ryco.x2)
    .frame(minHeight: 48)
    .background(.ryco.subtle, in: .ryco(.control))
  }

  private func step(
    _ direction: String, systemImage: String, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      RycoSymbol(systemImage, size: 15)
        .foregroundStyle(.ryco.icon)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(direction) \(title.lowercased())")
  }
}
