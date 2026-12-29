import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// A button behind a row, revealed by a swipe: round, or as high as the row
/// (``RycoSwipeStyle``).
public struct RycoSwipeAction {
  public enum Tone: CaseIterable, Sendable {
    case primary
    case secondary
    case accent
    /// Destructive: solid red.
    case danger

    var fill: Color {
      switch self {
      case .primary: .ryco.primary
      case .secondary: .ryco.subtleStrong
      case .accent: .ryco.accent
      case .danger: .ryco.dangerForeground
      }
    }

    var foreground: Color {
      switch self {
      case .primary: .ryco.primaryForeground
      case .secondary: .ryco.foreground
      // Both fills are saturated in both appearances.
      case .accent, .danger: .white
      }
    }
  }

  enum Icon {
    case symbol(String)
    case line(RycoLineGlyph)
  }

  fileprivate enum Kind {
    case button(action: @MainActor () -> Void)
    /// A button that opens a menu when it is held.
    case heldButton(
      action: @MainActor () -> Void, menu: [RycoMenuAction], title: String?,
      onSelect: @MainActor (String) -> Void)
    case menu([RycoMenuAction], title: String?, onSelect: @MainActor (String) -> Void)
  }

  let title: String
  let icon: Icon
  let tone: Tone
  let accessibilityLabel: String
  /// The action slides the row out itself (``RycoSwipeRowState/dismiss()``), so it must not close.
  let dismissesRow: Bool
  /// For VoiceOver: that holding it shows more.
  private(set) var menuHint: String?
  fileprivate let kind: Kind

  /// - Parameter dismissesRow: the action takes the row out of the list, sliding it out with
  ///   ``RycoSwipeRowState/dismiss()``. Without it the row closes first.
  public init(
    _ title: String, systemImage: String, tone: Tone, accessibilityLabel: String,
    dismissesRow: Bool = false, action: @escaping @MainActor () -> Void
  ) {
    self.title = title
    icon = .symbol(systemImage)
    self.tone = tone
    self.accessibilityLabel = accessibilityLabel
    self.dismissesRow = dismissesRow
    kind = .button(action: action)
  }

  /// A button that opens a menu instead. The row closes when an entry is chosen.
  public init(
    _ title: String, systemImage: String, tone: Tone, accessibilityLabel: String,
    menu: [RycoMenuAction], menuTitle: String? = nil,
    onSelect: @escaping @MainActor (String) -> Void
  ) {
    self.title = title
    icon = .symbol(systemImage)
    self.tone = tone
    self.accessibilityLabel = accessibilityLabel
    dismissesRow = false
    kind = .menu(menu, title: menuTitle, onSelect: onSelect)
  }

  /// A button with a line mark, for ``RycoSwipeStyle/blocks``. Holding it opens `menu`, if there is
  /// one.
  public init(
    _ title: String, glyph: RycoLineGlyph, tone: Tone, accessibilityLabel: String,
    dismissesRow: Bool = false, menu: [RycoMenuAction] = [], menuTitle: String? = nil,
    menuHint: String? = nil, onSelect: @escaping @MainActor (String) -> Void = { _ in },
    action: @escaping @MainActor () -> Void
  ) {
    self.title = title
    icon = .line(glyph)
    self.tone = tone
    self.accessibilityLabel = accessibilityLabel
    self.menuHint = menuHint
    self.dismissesRow = dismissesRow
    kind =
      menu.isEmpty
      ? .button(action: action)
      : .heldButton(action: action, menu: menu, title: menuTitle, onSelect: onSelect)
  }
}

/// How a ``RycoSwipeRow`` shows its actions.
public enum RycoSwipeStyle: Sendable {
  /// Round buttons beside a card. A full swipe to either side runs an action.
  case round
  /// Blocks as high as a row that reaches from edge to edge. Only a full swipe left runs one.
  case blocks
}

/// Where a ``RycoSwipeRow`` stands. The row's owner keeps one per row, to slide the row out from
/// a menu as well as from a swipe.
@MainActor @Observable public final class RycoSwipeRowState {
  /// The row that stands open: it closes when another one moves.
  private static weak var open: RycoSwipeRowState?

  /// Sliding out, or gone until the list drops the row.
  public private(set) var isDismissing = false

  fileprivate(set) var offset: CGFloat = 0
  /// Until the row has closed all the way. Neither a finger nor VoiceOver may find what is behind
  /// a closed row.
  fileprivate(set) var showsActions = false
  fileprivate private(set) var collapse: CGFloat = 0
  fileprivate private(set) var actionsOpacity: Double = 1
  @ObservationIgnored fileprivate var width: CGFloat = 0
  @ObservationIgnored fileprivate var style = RycoSwipeStyle.round
  @ObservationIgnored fileprivate var reducesMotion = false
  @ObservationIgnored private var restoring: Task<Void, Never>?

  /// The old app's settling (mass 0.7, stiffness 330, damping 26) clamps its overshoot. SwiftUI
  /// cannot, so this has the damping at which that spring no longer overshoots.
  private static let settling = Animation.interpolatingSpring(
    mass: 0.7, stiffness: 330, damping: 30.4)
  /// A row still listed this long after its command went through comes back, so it can never stay
  /// an invisible gap.
  private static let restoreDelay = Duration.milliseconds(1_200)

  public init() {}

  /// Hides the actions again.
  public func close() { settle(at: 0) }

  fileprivate func began() {
    if Self.open !== self { Self.open?.close() }
    Self.open = self
  }

  fileprivate func settle(at offset: CGFloat) {
    guard !isDismissing else { return }
    if offset == 0, Self.open === self { Self.open = nil }
    let settling = style == .blocks ? RycoMotion.resize.animation : Self.settling
    withAnimation(reducesMotion ? nil : settling) {
      self.offset = offset
    } completion: {
      // Another drag may have begun.
      if self.offset == 0 { self.showsActions = false }
    }
  }

  /// Slides the row out and closes the gap; returns once it is gone. Then run the command, and
  /// call ``restore()`` when it failed or ``committed()`` when it went through.
  public func dismiss() async {
    guard !isDismissing else { return }
    isDismissing = true
    await animate(milliseconds: 220) {
      offset = min(offset, -width)
      actionsOpacity = 0
    }
    guard isDismissing else { return }
    await animate(milliseconds: 180) { collapse = 1 }
  }

  /// Brings the row back at once.
  public func restore() {
    restoring?.cancel()
    restoring = nil
    var transaction = Transaction()
    transaction.disablesAnimations = true
    withTransaction(transaction) {
      isDismissing = false
      offset = 0
      showsActions = false
      collapse = 0
      actionsOpacity = 1
    }
  }

  /// The command went through: the list drops the row, or it comes back.
  public func committed() {
    guard isDismissing else { return }
    restoring = Task { [weak self] in
      try? await Task.sleep(for: Self.restoreDelay)
      if !Task.isCancelled { self?.restore() }
    }
  }

  private func animate(milliseconds: Int, _ changes: () -> Void) async {
    guard !reducesMotion else { return changes() }
    withAnimation(.timingCurve(0.215, 0.61, 0.355, 1, duration: Double(milliseconds) / 1_000)) {
      changes()
    }
    // Not the animation's completion: a row that scrolls away may never report one.
    try? await Task.sleep(for: .milliseconds(milliseconds))
  }
}

/// A row in a scrolling list with actions behind it: swipe left for up to two, right for one. A
/// full swipe runs `primary`, or `leading` where the style has it. Use it where the system's
/// `swipeActions` cannot be, outside a `List`.
///
///     RycoSwipeRow(state, primary: archive, secondary: snooze, leading: pin) { card }
public struct RycoSwipeRow<Content: View>: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// Where the row stood when the finger went down.
  @State private var start: CGFloat?
  @State private var width: CGFloat = 0
  @State private var armed: RycoSwipeGeometry.Side?
  private let state: RycoSwipeRowState
  private let resetKey: String
  private let leading: RycoSwipeAction?
  private let primary: RycoSwipeAction?
  private let secondary: RycoSwipeAction?
  private let style: RycoSwipeStyle
  private let margins: EdgeInsets
  private let corners: RectangleCornerRadii
  private let content: Content

  /// - Parameters:
  ///   - resetKey: changes when a command landed on the row's item, so a row that slid out comes
  ///     back at once where the list still shows it.
  ///   - leading: revealed by swiping right; a full swipe runs it.
  ///   - primary: the inner action on the right; a full swipe left runs it.
  ///   - secondary: the outer action on the right; a full swipe never runs it.
  ///   - margins: space around the row, which closes with it when the row is dismissed. Rows with
  ///     blocks have none.
  ///   - corners: those of the row; one within a card of several rows has none.
  public init(
    _ state: RycoSwipeRowState, resetKey: String = "", leading: RycoSwipeAction? = nil,
    primary: RycoSwipeAction? = nil, secondary: RycoSwipeAction? = nil,
    style: RycoSwipeStyle = .round,
    margins: EdgeInsets = EdgeInsets(
      top: 0, leading: .ryco.listInset, bottom: .ryco.x2, trailing: .ryco.listInset),
    corners: RectangleCornerRadii = .rycoCard(),
    @ViewBuilder content: () -> Content
  ) {
    self.state = state
    self.resetKey = resetKey
    self.leading = leading
    self.primary = primary
    self.secondary = secondary
    self.style = style
    self.margins = style == .blocks ? EdgeInsets() : margins
    self.corners = style == .blocks ? RectangleCornerRadii() : corners
    self.content = content()
  }

  public var body: some View {
    CollapsingRow(collapse: state.collapse) {
      content
        .overlay {
          // An open row closes on a tap instead of opening what it shows.
          if state.offset != 0 {
            Color.clear.contentShape(.rect).onTapGesture(perform: state.close)
          }
        }
        .offset(x: state.offset)
        .background {
          if state.showsActions {
            if style == .blocks { blocks } else { actions }
          }
        }
        .clipShape(.rect(cornerRadii: corners, style: .circular))
        .onGeometryChange(for: CGFloat.self, of: \.size.width) { state.width = $0 }
        .padding(margins)
        .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 }
    }
    .clipped()
    .allowsHitTesting(!state.isDismissing)
    .modifier(
      HorizontalDrag(
        allowsRight: { state.offset < 0 || leading != nil },
        onChange: drag, onEnd: release, onCancel: cancel)
    )
    .sensoryFeedback(.impact(weight: .medium), trigger: armed) { _, armed in armed != nil }
    .onChange(of: resetKey) { state.restore() }
    .onChange(of: reduceMotion, initial: true) { state.reducesMotion = reduceMotion }
    .onChange(of: style, initial: true) { state.style = style }
  }

  private var leadingGeometry: RycoSwipeGeometry {
    geometry(count: leading == nil ? 0 : 1, hasFullSwipe: leading != nil)
  }

  private var trailingGeometry: RycoSwipeGeometry {
    geometry(count: [primary, secondary].count { $0 != nil }, hasFullSwipe: primary != nil)
  }

  private func geometry(count: Int, hasFullSwipe: Bool) -> RycoSwipeGeometry {
    // By the list's width, so that an indented row swipes like the others.
    RycoSwipeGeometry(
      actionCount: count, rowWidth: width - 2 * .ryco.listInset, hasFullSwipe: hasFullSwipe)
  }

  // MARK: Actions

  private var actions: some View {
    ZStack {
      if let leading {
        SwipeActions(offset: state.offset, side: .leading, geometry: leadingGeometry) {
          [entry(leading, .outer, stretches: true)]
        }
      }
      if primary != nil || secondary != nil {
        SwipeActions(offset: state.offset, side: .trailing, geometry: trailingGeometry) {
          [
            primary.map { entry($0, .inner, stretches: true) },
            secondary.map { entry($0, .outer, stretches: false) },
          ].compactMap(\.self)
        }
      }
    }
    .opacity(state.actionsOpacity)
  }

  private var blocks: some View {
    HStack(spacing: 0) {
      if let leading { SwipeBlock(action: leading) { run(leading, choice: $0) } }
      Spacer(minLength: 0)
      if let secondary { SwipeBlock(action: secondary) { run(secondary, choice: $0) } }
      if let primary { SwipeBlock(action: primary) { run(primary, choice: $0) } }
    }
    .opacity(state.actionsOpacity)
  }

  private var blockGeometry: RycoSwipeBlocks {
    RycoSwipeBlocks(
      leading: leading == nil ? 0 : 1, trailing: [primary, secondary].count { $0 != nil },
      hasFullSwipe: primary != nil)
  }

  private func entry(
    _ action: RycoSwipeAction, _ position: RycoSwipeGeometry.Position, stretches: Bool
  ) -> SwipeEntry {
    SwipeEntry(action: action, position: position, stretches: stretches) { run(action, choice: $0) }
  }

  /// - Parameter choice: the entry of a menu.
  private func run(_ action: RycoSwipeAction, choice: String? = nil) {
    if !action.dismissesRow { state.close() }
    switch action.kind {
    case .button(let run): run()
    case .heldButton(let run, _, _, let onSelect): if let choice { onSelect(choice) } else { run() }
    case .menu(_, _, let onSelect): if let choice { onSelect(choice) }
    }
  }

  // MARK: Dragging

  private func drag(_ translation: CGFloat) {
    guard !state.isDismissing else { return }
    if start == nil { state.began() }
    let start = start ?? state.offset
    self.start = start
    let wanted = start + translation
    if style == .blocks {
      state.showsActions = true
      state.offset = blockGeometry.offset(start: start, wanted: wanted)
      armed = blockGeometry.isArmed(state.offset) ? .trailing : nil
      return
    }
    // A row open to one side only closes; it opens to the other with the next swipe.
    let offset =
      if wanted < 0 {
        start > 0 ? 0 : -trailingGeometry.limited(-wanted)
      } else {
        start < 0 ? 0 : leadingGeometry.limited(wanted)
      }
    state.showsActions = true
    state.offset = offset
    armed =
      if trailingGeometry.isArmed(reveal: -offset) {
        .trailing
      } else if leadingGeometry.isArmed(reveal: offset) {
        .leading
      } else {
        nil
      }
  }

  /// The system took the finger away: nothing runs, and the row goes back to where it was.
  private func cancel() {
    let start = start ?? 0
    self.start = nil
    armed = nil
    state.settle(at: start)
  }

  private func release(translation: CGFloat, velocity: CGFloat) {
    let start = start ?? state.offset
    let armed = armed
    self.start = nil
    self.armed = nil
    guard !state.isDismissing else { return }
    if armed == .trailing, let primary { return run(primary) }
    if armed == .leading, let leading { return run(leading) }
    // A quick flick counts for a little more than the way it went.
    let moved = translation + 0.05 * velocity
    if style == .blocks {
      return state.settle(at: blockGeometry.rest(start: start, moved: moved))
    }
    let trailing = trailingGeometry
    let leadingWidth = leadingGeometry.actionsWidth
    let isOpen =
      if start > 0 {
        moved > -leadingGeometry.openThreshold ? leadingWidth : 0
      } else if start < 0 {
        moved < trailing.openThreshold ? -trailing.actionsWidth : 0
      } else if moved > leadingGeometry.openThreshold {
        leadingWidth
      } else if moved < -trailing.openThreshold {
        -trailing.actionsWidth
      } else {
        CGFloat.zero
      }
    state.settle(at: isOpen)
  }
}

private struct SwipeEntry {
  let action: RycoSwipeAction
  let position: RycoSwipeGeometry.Position
  let stretches: Bool
  let run: (_ choice: String?) -> Void
}

/// The actions of one side. Animatable, because what they look like does not follow the row's
/// offset in a straight line.
private struct SwipeActions: View, Animatable {
  var offset: CGFloat
  let side: RycoSwipeGeometry.Side
  let geometry: RycoSwipeGeometry
  let entries: () -> [SwipeEntry]

  nonisolated var animatableData: CGFloat {
    get { offset }
    set { offset = newValue }
  }

  var body: some View {
    let reveal = side == .leading ? offset : -offset
    let entries = entries()
    HStack(spacing: 0) {
      ForEach(entries.indices, id: \.self) { index in
        let entry = entries[index]
        SwipeActionButton(
          action: entry.action, side: side,
          look: geometry.look(
            at: reveal, position: entry.position, stretches: entry.stretches),
          run: entry.run
        )
        .zIndex(entry.stretches ? 2 : 1)
      }
    }
    .frame(maxWidth: .infinity, alignment: side == .leading ? .leading : .trailing)
    // The other side's stay out of reach.
    .allowsHitTesting(reveal > 0)
    .accessibilityHidden(reveal <= 0)
  }
}

private struct SwipeActionButton: View {
  let action: RycoSwipeAction
  let side: RycoSwipeGeometry.Side
  let look: RycoSwipeGeometry.Look
  let run: (_ choice: String?) -> Void

  /// Turns the geometry's "toward the row" into x.
  private var towardRow: CGFloat { side == .leading ? 1 : -1 }

  var body: some View {
    Group {
      switch action.kind {
      case .button, .heldButton:
        Button {
          run(nil)
        } label: {
          label
        }
      case .menu(let entries, let title, _):
        RycoMenu(entries, title: title, onSelect: run) { label }
        .menuStyle(.button)
      }
    }
    .buttonStyle(.rycoPress(opacity: 0.72))
    .accessibilityLabel(action.accessibilityLabel)
    .scaleEffect(look.scale)
    .offset(x: look.offset * towardRow)
    .opacity(look.opacity)
  }

  private var label: some View {
    VStack(spacing: 0) {
      Color.clear
        .frame(width: RycoSwipeGeometry.circleSize, height: RycoSwipeGeometry.circleSize)
        .overlay(alignment: side == .leading ? .leading : .trailing) {
          Capsule()
            .fill(action.tone.fill)
            .frame(width: RycoSwipeGeometry.circleSize + look.stretch)
        }
        .overlay {
          SwipeIcon(icon: action.icon, size: RycoSwipeGeometry.iconSize)
            .foregroundStyle(action.tone.foreground)
            .offset(x: look.iconOffset * towardRow)
        }
      Text(action.title)
        .rycoFont(size: 10, .medium)
        .foregroundStyle(.ryco.foregroundMuted)
        .lineLimit(1)
        .fixedSize()
        .padding(.top, .ryco.x0_5)
        .frame(height: 14)
        .offset(x: look.labelOffset * towardRow)
        .opacity(look.labelOpacity)
    }
    .frame(width: RycoSwipeGeometry.itemWidth)
    .frame(maxHeight: .infinity)
    .contentShape(.rect)
  }
}

private struct SwipeIcon: View {
  let icon: RycoSwipeAction.Icon
  let size: CGFloat

  var body: some View {
    switch icon {
    case .symbol(let name): RycoSymbol(name, size: size)
    case .line(let glyph): RycoLineIcon(glyph, size: size)
    }
  }
}

/// An action as high as its row.
struct SwipeBlock: View {
  let action: RycoSwipeAction
  let run: (_ choice: String?) -> Void

  var body: some View {
    Group {
      switch action.kind {
      case .button:
        Button {
          run(nil)
        } label: {
          label
        }
      case .heldButton(_, let entries, let title, _):
        Menu {
          let heading = title.map { RycoMenuAction(id: "menu-title", title: $0, role: .heading) }
          RycoMenuItems([heading].compactMap(\.self) + entries, onSelect: run)
        } label: {
          label
        } primaryAction: {
          run(nil)
        }
        .menuStyle(.button)
        .accessibilityHint(action.menuHint ?? "")
      case .menu(let entries, let title, _):
        RycoMenu(entries, title: title, onSelect: run) { label }.menuStyle(.button)
      }
    }
    .buttonStyle(.rycoPress(in: .rect))
    .accessibilityLabel(action.accessibilityLabel)
  }

  private var label: some View {
    let isProminent = action.tone == .primary
    return VStack(spacing: 0) {
      SwipeIcon(icon: action.icon, size: 17)
      Text(action.title)
        .rycoFont(size: 11, lineHeight: 14, .medium)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        // The block keeps its width, so its word stops growing where it would no longer fit.
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
    }
    .foregroundStyle(isProminent ? .ryco.screen : .ryco.foreground)
    .frame(width: RycoSwipeBlocks.width)
    .frame(maxHeight: .infinity)
    .background(isProminent ? .ryco.foregroundSecondary : .ryco.subtleStrong)
    .contentShape(.rect)
  }
}

/// Closes the gap a dismissed row leaves.
private struct CollapsingRow: Layout {
  var collapse: CGFloat

  var animatableData: CGFloat {
    get { collapse }
    set { collapse = newValue }
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let size = size(of: subviews, width: proposal.width)
    return CGSize(width: size.width, height: size.height * (1 - collapse))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    subviews.first?.place(
      at: bounds.origin, proposal: ProposedViewSize(size(of: subviews, width: bounds.width)))
  }

  private func size(of subviews: Subviews, width: CGFloat?) -> CGSize {
    subviews.first?.sizeThatFits(ProposedViewSize(width: width, height: nil)) ?? .zero
  }
}

// MARK: - The gesture

/// A sideways pan that leaves up and down to the list it is in.
private struct HorizontalDrag: ViewModifier {
  let allowsRight: () -> Bool
  let onChange: (CGFloat) -> Void
  let onEnd: (_ translation: CGFloat, _ velocity: CGFloat) -> Void
  let onCancel: () -> Void

  func body(content: Content) -> some View {
    #if canImport(UIKit)
      content.gesture(
        HorizontalPan(
          allowsRight: allowsRight, onChange: onChange, onEnd: onEnd, onCancel: onCancel))
    #else
      content.gesture(
        DragGesture(minimumDistance: 8)
          .onChanged { onChange($0.translation.width) }
          .onEnded { onEnd($0.translation.width, $0.velocity.width) })
    #endif
  }
}

#if canImport(UIKit)
  /// UIKit's recognizer rather than a `DragGesture`, which would keep the list from scrolling
  /// under a finger that goes down on a row.
  private struct HorizontalPan: UIGestureRecognizerRepresentable {
    let allowsRight: () -> Bool
    let onChange: (CGFloat) -> Void
    let onEnd: (_ translation: CGFloat, _ velocity: CGFloat) -> Void
    let onCancel: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
      let recognizer = UIPanGestureRecognizer()
      recognizer.maximumNumberOfTouches = 1
      recognizer.delegate = context.coordinator
      update(context.coordinator)
      return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
      update(context.coordinator)
    }

    private func update(_ coordinator: Coordinator) {
      coordinator.allowsRight = allowsRight
    }

    func handleUIGestureRecognizerAction(
      _ recognizer: UIPanGestureRecognizer, context: Context
    ) {
      let translation = recognizer.translation(in: recognizer.view).x
      switch recognizer.state {
      case .began, .changed: onChange(translation)
      case .ended: onEnd(translation, recognizer.velocity(in: recognizer.view).x)
      case .cancelled, .failed: onCancel()
      default: break
      }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
      var allowsRight: () -> Bool = { false }

      func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
        let velocity = pan.velocity(in: pan.view)
        guard abs(velocity.x) > abs(velocity.y), !isListMoving(around: pan) else { return false }
        // Even without an action on that side: left to the row, the swipe would count as a tap.
        // To the right it belongs to the way back.
        return velocity.x < 0 || allowsRight()
      }

      /// A trackpad can begin a pan while the list still rolls.
      private func isListMoving(around recognizer: UIGestureRecognizer) -> Bool {
        var view = recognizer.view
        while let current = view {
          if let list = current as? UIScrollView, list.isDragging || list.isDecelerating {
            return true
          }
          view = current.superview
        }
        return false
      }
    }
  }
#endif

/// A swiped row standing still, for the gallery's pictures.
struct SwipeStill: View {
  let offset: CGFloat
  let leading: RycoSwipeAction
  let primary: RycoSwipeAction
  let secondary: RycoSwipeAction

  var body: some View {
    Color.clear
      .frame(height: 64)
      .overlay {
        GeometryReader { bounds in
          let width = bounds.size.width
          ZStack {
            if offset > 0 {
              SwipeActions(
                offset: offset, side: .leading,
                geometry: RycoSwipeGeometry(actionCount: 1, rowWidth: width, hasFullSwipe: true)
              ) {
                [SwipeEntry(action: leading, position: .outer, stretches: true, run: { _ in })]
              }
            } else {
              SwipeActions(
                offset: offset, side: .trailing,
                geometry: RycoSwipeGeometry(actionCount: 2, rowWidth: width, hasFullSwipe: true)
              ) {
                [
                  SwipeEntry(action: primary, position: .inner, stretches: true, run: { _ in }),
                  SwipeEntry(action: secondary, position: .outer, stretches: false, run: { _ in }),
                ]
              }
            }
            RoundedRectangle.ryco(.card).fill(.ryco.card).offset(x: offset)
          }
        }
      }
      .clipShape(.ryco(.card))
  }
}
