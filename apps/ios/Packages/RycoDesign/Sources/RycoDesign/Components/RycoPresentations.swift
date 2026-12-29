import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

extension View {
  /// The system's popover in Ryco's grey, also on iPhone, up to 480 pt tall.
  ///
  /// - Parameters:
  ///   - width: the content's width; it narrows to the screen.
  ///   - arrowEdge: the popover's side that points at the view: `.bottom` opens it above. Without
  ///     one the system decides.
  public func rycoPopover(
    isPresented: Binding<Bool>, width: CGFloat = 250, arrowEdge: Edge? = nil,
    @ViewBuilder content: () -> some View
  ) -> some View {
    let content = content()
    return popover(isPresented: isPresented, arrowEdge: arrowEdge) {
      content
        .frame(idealWidth: width, maxWidth: width, maxHeight: 480)
        .presentationCompactAdaptation(.popover)
        .presentationBackground { RycoPopoverBackground() }
    }
  }

  /// A card from the bottom for short context the reader glances at and closes. It is as tall as
  /// its content, up to 85% of the window; taller content scrolls. For a task of its own, use
  /// `.sheet` with a `NavigationStack` instead.
  ///
  /// - Parameters:
  ///   - label: what VoiceOver calls the sheet.
  ///   - onDismiss: runs once the sheet is gone, for example to open what a row chose.
  public func rycoSheet(
    isPresented: Binding<Bool>, label: String, onDismiss: (() -> Void)? = nil,
    @ViewBuilder content: () -> some View
  ) -> some View {
    let content = content()
    return sheet(isPresented: isPresented, onDismiss: onDismiss) {
      RycoSheet(label: label) { content }
    }
  }
}

/// Leaves a sheet or a cover, in the corner the system puts it. Every one
/// with a navigation bar uses this: a sheet does not inherit the app's tint, so a plain button
/// there is the system's blue.
///
///     .toolbar { RycoDismissButton { dismiss() } }
public struct RycoDismissButton: ToolbarContent {
  public enum Label: Sendable {
    /// A cross: nothing is lost.
    case close
    /// The word: what was entered is.
    case cancel
    /// The word, on the other side: the sheet did its work while it was open.
    case done
  }

  private let label: Label
  private let action: @MainActor () -> Void

  public init(_ label: Label = .close, action: @escaping @MainActor () -> Void) {
    self.label = label
    self.action = action
  }

  public var body: some ToolbarContent {
    ToolbarItem(placement: label == .done ? .confirmationAction : .cancellationAction) {
      RycoDismissControl(label: label, action: action)
    }
  }
}

struct RycoDismissControl: View {
  let label: RycoDismissButton.Label
  let action: @MainActor () -> Void

  @Environment(\.dynamicTypeSize) private var textSize

  /// A bar tells its items a smaller size than the one their text is drawn at.
  private var isLargeText: Bool {
    // Read first: a change of the size draws the button again.
    let isLarge = textSize.isAccessibilitySize
    #if canImport(UIKit)
      return isLarge
        || UIApplication.shared.preferredContentSizeCategory.isAccessibilityCategory
    #else
      return isLarge
    #endif
  }

  var body: some View {
    Group {
      switch label {
      case .close:
        Button("Close", systemImage: "xmark", action: action)
          .accessibilityIdentifier("shell.close")
      // The bar does not grow with the text and cuts a word at the largest sizes; a symbol fits.
      case .cancel where isLargeText:
        Button("Cancel", systemImage: "xmark", action: action).labelStyle(.iconOnly)
      case .cancel: Button("Cancel", action: action)
      case .done where isLargeText:
        Button("Done", systemImage: "checkmark", action: action).labelStyle(.iconOnly)
          .accessibilityIdentifier("shell.done")
      case .done: Button("Done", action: action).accessibilityIdentifier("shell.done")
      }
    }
    .tint(.ryco.foreground)
  }
}

struct RycoPopoverBackground: View {
  var body: some View {
    Rectangle()
      .fill(.regularMaterial)
      .overlay(.ryco.popover)
      .ignoresSafeArea()
  }
}

private struct RycoSheet<Content: View>: View {
  @State private var contentHeight: CGFloat = 0
  @State private var windowHeight: CGFloat = .infinity
  let label: String
  @ViewBuilder let content: Content

  var body: some View {
    ScrollView {
      RycoSheetContent { content }
        .onGeometryChange(for: CGFloat.self, of: \.size.height) { contentHeight = $0 }
    }
    .scrollBounceBehavior(.basedOnSize)
    .background { WindowHeightReader { windowHeight = $0 } }
    .presentationDetents([.height(max(1, min(contentHeight, windowHeight * 0.85)))])
    .presentationDragIndicator(.visible)
    .presentationCornerRadius(RycoRadius.sheet.rawValue)
    .presentationBackground(.ryco.screen)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(label)
  }
}

/// The sheet's margins: 20 pt at the sides and 30 pt above, where the system draws its grabber.
struct RycoSheetContent<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3_5) { content }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, 30)
      .padding(.bottom, .ryco.x4)
  }
}

#if canImport(UIKit)
  /// Reports the height of the window, which a sheet's own geometry does not know.
  private struct WindowHeightReader: UIViewRepresentable {
    let onChange: (CGFloat) -> Void

    func makeUIView(context: Context) -> Reader { Reader() }
    func updateUIView(_ view: Reader, context: Context) { view.onChange = onChange }

    final class Reader: UIView {
      var onChange: (CGFloat) -> Void = { _ in }
      private var reported: CGFloat?

      override func didMoveToWindow() {
        super.didMoveToWindow()
        setNeedsLayout()
      }

      override func layoutSubviews() {
        super.layoutSubviews()
        guard let height = window?.bounds.height, height != reported else { return }
        reported = height
        // Not during the layout pass SwiftUI is in.
        DispatchQueue.main.async { [onChange] in onChange(height) }
      }
    }
  }
#else
  private struct WindowHeightReader: View {
    let onChange: (CGFloat) -> Void
    var body: some View { Color.clear }
  }
#endif
