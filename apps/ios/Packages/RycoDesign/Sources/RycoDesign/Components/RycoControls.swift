import SwiftUI

/// One choice of a ``RycoChipBar`` or a ``RycoSegmentedControl``.
public struct RycoChoice<Value: Hashable>: Identifiable {
  public let value: Value
  public let title: String
  /// Shown after the title; nil shows none.
  public let count: Int?
  /// Read instead of the title and count.
  public let accessibilityLabel: String?

  public var id: Value { value }

  public init(
    _ title: String, value: Value, count: Int? = nil, accessibilityLabel: String? = nil
  ) {
    self.value = value
    self.title = title
    self.count = count
    self.accessibilityLabel = accessibilityLabel
  }
}

extension RycoChoice: Sendable where Value: Sendable {}

/// A row of filter chips that scrolls sideways: the selected one is filled, the others are quiet.
/// It brings its own 16 pt side margins, so place it edge to edge.
public struct RycoChipBar<Value: Hashable>: View {
  private let choices: [RycoChoice<Value>]
  @Binding private var selection: Value

  public init(_ choices: [RycoChoice<Value>], selection: Binding<Value>) {
    self.choices = choices
    _selection = selection
  }

  public var body: some View {
    ScrollView(.horizontal) { row }
      .scrollIndicators(.hidden)
      .accessibilityElement(children: .contain)
  }

  var row: some View {
    HStack(spacing: .ryco.x2) {
      ForEach(choices) { choice in
        Button {
          selection = choice.value
        } label: {
          Chip(choice: choice, isSelected: choice.value == selection)
        }
        .buttonStyle(.rycoPress(opacity: choice.value == selection ? 1 : 0.7))
        .accessibilityLabel(choice.accessibilityLabel ?? choice.title)
        .accessibilityAddTraits(choice.value == selection ? .isSelected : [])
      }
    }
    .padding(.horizontal, .ryco.listInset)
    .padding(.vertical, .ryco.x0_5)
  }
}

private struct Chip<Value: Hashable>: View {
  let choice: RycoChoice<Value>
  let isSelected: Bool

  var body: some View {
    HStack(spacing: .ryco.x1_5) {
      Text(choice.title)
        .rycoFont(size: 13, isSelected ? .bold : .medium)
        .foregroundStyle(isSelected ? .ryco.primaryForeground : .ryco.foregroundSecondary)
      if let count = choice.count {
        Text(count, format: .number)
          .monospacedDigit()
          .rycoFont(size: 11, .bold)
          .foregroundStyle(isSelected ? .ryco.primaryForeground : .ryco.foregroundMuted)
          .padding(.horizontal, .ryco.x1_5)
          .frame(minWidth: 20)
          .background(
            isSelected ? .ryco.primaryForeground.opacity(0.15) : .ryco.subtle, in: .capsule)
      }
    }
    .lineLimit(1)
    .fixedSize()
    .padding(.horizontal, .ryco.x3_5)
    .frame(minHeight: 32)
    .background(isSelected ? .ryco.primary : .ryco.subtleStrong, in: .capsule)
    .contentShape(Capsule().inset(by: -4))
  }
}

/// A compact single-choice switch between a few views of the same content. On iOS it is the
/// system's segmented control in Ryco's colors and type.
public struct RycoSegmentedControl<Value: Hashable>: View {
  private let choices: [RycoChoice<Value>]
  @Binding private var selection: Value

  public init(_ choices: [RycoChoice<Value>], selection: Binding<Value>) {
    self.choices = choices
    _selection = selection
  }

  public var body: some View {
    #if canImport(UIKit)
      SegmentedControl(choices: choices, selection: $selection)
        .frame(height: 44)
    #else
      Picker("", selection: $selection) {
        ForEach(choices) { Text($0.segmentTitle).tag($0.value) }
      }
      .pickerStyle(.segmented)
      .labelsHidden()
    #endif
  }
}

extension RycoChoice {
  /// A segment holds one string, so the count follows the title in the same style.
  var segmentTitle: String { count.map { "\(title) \($0)" } ?? title }
}

#if canImport(UIKit)
  /// `Picker` cannot set a segmented control's height, colors or font, so this wraps UIKit's.
  private struct SegmentedControl<Value: Hashable>: UIViewRepresentable {
    @Environment(\.rycoTypography) private var typography
    let choices: [RycoChoice<Value>]
    @Binding var selection: Value

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> CapsuleSegmentedControl {
      let control = CapsuleSegmentedControl()
      control.backgroundColor = RycoColorToken.subtleStrong.platformColor
      control.selectedSegmentTintColor = RycoColorToken.card.platformColor
      control.addTarget(
        context.coordinator, action: #selector(Coordinator.changed(_:)), for: .valueChanged)
      control.onTouchEnd = { [weak control, coordinator = context.coordinator] in
        if let control { coordinator.show(on: control) }
      }
      control.setContentHuggingPriority(.defaultLow, for: .horizontal)
      return control
    }

    func updateUIView(_ control: CapsuleSegmentedControl, context: Context) {
      context.coordinator.select = { index in
        guard choices.indices.contains(index) else { return }
        selection = choices[index].value
      }
      let titles = choices.map(\.segmentTitle)
      let shown = (0..<control.numberOfSegments).map { control.titleForSegment(at: $0) }
      if shown.count != titles.count {
        control.removeAllSegments()
        for (index, title) in titles.enumerated() {
          control.insertSegment(withTitle: title, at: index, animated: false)
        }
      } else {
        for (index, title) in titles.enumerated() where shown[index] != title {
          control.setTitle(title, forSegmentAt: index)
        }
      }
      context.coordinator.index =
        choices.firstIndex { $0.value == selection } ?? UISegmentedControl.noSegment
      context.coordinator.show(on: control)

      // The bar has a fixed height, so its text stops growing where it would no longer fit.
      let fontSize = 13 * min(typography.dynamicTypeSize.rycoScale, 1.353)
      if context.coordinator.fontSize != fontSize {
        context.coordinator.fontSize = fontSize
        RycoFonts.register()
        let font =
          UIFont(name: RycoFontWeight.bold.fontName, size: fontSize)
          ?? .systemFont(ofSize: fontSize, weight: .bold)
        control.setTitleTextAttributes(
          [.font: font, .foregroundColor: RycoColorToken.foregroundMuted.platformColor],
          for: .normal)
        control.setTitleTextAttributes(
          [.font: font, .foregroundColor: RycoColorToken.foreground.platformColor],
          for: .selected)
      }
    }

    @MainActor final class Coordinator: NSObject {
      var select: (Int) -> Void = { _ in }
      var fontSize: CGFloat?
      /// What the owner has selected.
      var index = UISegmentedControl.noSegment
      /// What the person chose, until the owner has it too.
      private var chosen: Int?
      private var waiting: Task<Void, Never>?

      /// An owner that answers a moment later keeps the choice this long; one that refuses it
      /// gets its own back then.
      private static var answerTime: Duration { .seconds(1) }

      @objc func changed(_ control: CapsuleSegmentedControl) {
        chosen = control.selectedSegmentIndex
        waiting?.cancel()
        waiting = Task { [weak self, weak control] in
          try? await Task.sleep(for: Self.answerTime)
          guard !Task.isCancelled, let self, let control else { return }
          chosen = nil
          show(on: control)
        }
        select(control.selectedSegmentIndex)
      }

      /// Selects what the owner has, unless a finger is on the control or the owner has not heard
      /// of the last choice yet: an update for another reason must not take either away.
      func show(on control: CapsuleSegmentedControl) {
        guard !control.isTouched else { return }
        if chosen == index { chosen = nil }
        guard chosen == nil, control.selectedSegmentIndex != index else { return }
        control.selectedSegmentIndex = index
      }
    }
  }

  private final class CapsuleSegmentedControl: UISegmentedControl {
    private(set) var isTouched = false
    var onTouchEnd: () -> Void = {}

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
      isTouched = true
      super.touchesBegan(touches, with: event)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
      super.touchesEnded(touches, with: event)
      isTouched = false
      onTouchEnd()
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
      super.touchesCancelled(touches, with: event)
      isTouched = false
      onTouchEnd()
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      layer.cornerRadius = bounds.height / 2
      layer.masksToBounds = true
    }
  }
#endif

/// One choice of a single-choice list: an icon, a label, a line of detail and a checkmark on the
/// selected row. A disabled row stays readable, so its detail can say why.
public struct RycoOptionRow<Icon: View>: View {
  @Environment(\.isEnabled) private var isEnabled
  private let title: String
  private let detail: String
  private let isSelected: Bool
  private let detailLines: Int
  private let action: () -> Void
  private let icon: Icon

  /// - Parameter detailLines: lines the detail may take; one suits a short detail such as a branch.
  public init(
    _ title: String, detail: String, isSelected: Bool, detailLines: Int = 1,
    action: @escaping () -> Void, @ViewBuilder icon: () -> Icon
  ) {
    self.title = title
    self.detail = detail
    self.isSelected = isSelected
    self.detailLines = detailLines
    self.action = action
    self.icon = icon()
  }

  public var body: some View {
    Button(action: action) {
      HStack(spacing: .ryco.x3) {
        icon
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(title)
            .rycoFont(.body, .bold)
            .foregroundStyle(.ryco.foreground)
            .lineLimit(1)
          Text(detail)
            .rycoFont(.label, .medium)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(detailLines)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if isSelected {
          RycoSymbol("checkmark", size: 16)
            .foregroundStyle(.ryco.icon)
        }
      }
      .padding(.horizontal, .ryco.x4)
      .padding(.vertical, .ryco.x3)
      .frame(minHeight: 54)
      .contentShape(.ryco(.card))
    }
    .buttonStyle(OptionRowStyle(isSelected: isSelected))
    .opacity(isEnabled ? 1 : 0.4)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(detail.isEmpty ? title : "\(title), \(detail)")
    .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    .accessibilityAction { if isEnabled { action() } }
  }
}

extension RycoOptionRow where Icon == EmptyView {
  public init(
    _ title: String, detail: String, isSelected: Bool, detailLines: Int = 1,
    action: @escaping () -> Void
  ) {
    self.init(
      title, detail: detail, isSelected: isSelected, detailLines: detailLines, action: action
    ) { EmptyView() }
  }
}

private struct OptionRowStyle: ButtonStyle {
  let isSelected: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .rycoSurface(
        configuration.isPressed ? .ryco.subtle : isSelected ? .ryco.cardAlt : .ryco.card,
        border: isSelected ? .ryco.foreground : .ryco.border)
  }
}

/// The round button that floats over a list: "New task" in Chats. With menu content, touch and
/// hold offers other ways to start while a tap still runs `action`.
///
///     list.overlay(alignment: .bottomTrailing) {
///       RycoFloatingActionButton("New task", systemImage: "plus", action: newTask)
///         .padding(.trailing, .ryco.x5)
///         .padding(.bottom, .ryco.x4)
///     }
public struct RycoFloatingActionButton<MenuContent: View>: View {
  private let title: String
  private let systemImage: String
  private let action: () -> Void
  private let menu: MenuContent?

  public init(
    _ title: String, systemImage: String, action: @escaping () -> Void,
    @ViewBuilder menu: () -> MenuContent
  ) {
    self.title = title
    self.systemImage = systemImage
    self.action = action
    self.menu = menu()
  }

  public var body: some View {
    Group {
      if let menu {
        Menu {
          menu
        } label: {
          label
        } primaryAction: {
          action()
        }
        .menuStyle(.button)
        .accessibilityHint("Touch and hold for more.")
      } else {
        Button(action: action) { label }
      }
    }
    .buttonStyle(.rycoPress(opacity: 0.8, in: .circle))
    .accessibilityLabel(title)
  }

  private var label: some View {
    RycoSymbol(systemImage, size: 22)
      .foregroundStyle(.ryco.primaryForeground)
      .frame(width: 56, height: 56)
      .background {
        Circle()
          .fill(.ryco.primary)
          .shadow(color: .black.opacity(0.45), radius: 14, y: 4)
      }
      .contentShape(.circle)
  }
}

extension RycoFloatingActionButton where MenuContent == EmptyView {
  public init(_ title: String, systemImage: String, action: @escaping () -> Void) {
    self.title = title
    self.systemImage = systemImage
    self.action = action
    menu = nil
  }
}

/// The glyph of a header button, on its own: the label of a `Menu`, or inside
/// ``RycoHeaderIconButton``.
public struct RycoHeaderIcon: View {
  private let systemImage: String
  private let isActive: Bool
  private let badge: Int
  private let isFilled: Bool

  /// - Parameters:
  ///   - isActive: marks a filter that is on, with the accent color and a dot.
  ///   - badge: how many filters are on; 0 shows none.
  ///   - isFilled: a round background, for a header the screen draws itself. In a navigation bar
  ///     the system's glass already holds the button.
  public init(
    _ systemImage: String, isActive: Bool = false, badge: Int = 0, isFilled: Bool = false
  ) {
    self.systemImage = systemImage
    self.isActive = isActive
    self.badge = badge
    self.isFilled = isFilled
  }

  public var body: some View {
    RycoSymbol(systemImage, size: 26)
      .foregroundStyle(isActive ? .ryco.accentStrong : .ryco.icon)
      .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
      .background { if isFilled { Circle().fill(.ryco.subtle) } }
      .overlay(alignment: .topTrailing) {
        if badge > 0 {
          Text(badge, format: .number)
            .font(.dmSans(.bold, size: 10))
            .foregroundStyle(.ryco.primaryForeground)
            .padding(.horizontal, .ryco.x1)
            .frame(minWidth: 16, minHeight: 16)
            .background(.ryco.primary, in: .capsule)
            .offset(x: 2, y: -2)
        } else if isActive {
          Circle()
            .fill(.ryco.accent)
            .frame(width: 8, height: 8)
            .padding([.top, .trailing], .ryco.x1_5)
        }
      }
      .contentShape(.circle)
  }
}

/// A round icon button for a header: search, filter.
public struct RycoHeaderIconButton: View {
  private let title: String
  private let badge: Int
  private let isActive: Bool
  private let icon: RycoHeaderIcon
  private let action: () -> Void

  /// See ``RycoHeaderIcon`` for the parameters.
  public init(
    _ title: String, systemImage: String, isActive: Bool = false, badge: Int = 0,
    isFilled: Bool = false, action: @escaping () -> Void
  ) {
    self.title = title
    self.badge = badge
    self.isActive = isActive
    icon = RycoHeaderIcon(systemImage, isActive: isActive, badge: badge, isFilled: isFilled)
    self.action = action
  }

  public var body: some View {
    Button(action: action) { icon }
      .buttonStyle(.rycoPress(opacity: 0.6, in: .circle))
      .accessibilityLabel(badge > 0 ? "\(title), \(badge) on" : title)
      .accessibilityAddTraits(isActive ? .isSelected : [])
  }
}

/// Back or close, for a header the screen draws itself. A `NavigationStack` brings its own back
/// button; do not replace that one.
public struct RycoNavigationButton: View {
  public enum Kind: Sendable {
    case back
    case close
  }

  private let kind: Kind
  private let title: String?
  private let action: () -> Void

  public init(_ kind: Kind, title: String? = nil, action: @escaping () -> Void) {
    self.kind = kind
    self.title = title
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      RycoSymbol(kind == .back ? "chevron.left" : "xmark", size: kind == .back ? 19 : 17)
        .foregroundStyle(.ryco.icon)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
        .contentShape(Circle().inset(by: -6))
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtleStrong, in: .circle))
    .accessibilityLabel(title ?? (kind == .back ? "Back" : "Close"))
  }
}

/// Copies a text and shows a checkmark for a moment.
public struct RycoCopyButton: View {
  /// The colors and sizes a surface may change.
  public struct Appearance: Sendable {
    public var tint: Color = .ryco.iconSubtle
    /// The checkmark's color; nil keeps `tint`.
    public var copiedTint: Color?
    public var background: Color = .clear
    public var border: Color?
    public var iconSize: CGFloat = 13
    public var size: CGFloat = 30

    public init() {}

    /// With a hairline border, for a button that stands on its own.
    public static var bordered: Appearance {
      var appearance = Appearance()
      appearance.tint = .ryco.icon
      appearance.border = .ryco.border
      return appearance
    }
  }

  private let title: String
  private let isEmpty: Bool
  private let appearance: Appearance
  private let read: @MainActor () async throws -> String
  private let write: @MainActor (String) -> Void
  @State private var copies = 0
  @State private var isCopied = false

  /// - Parameter write: where the text goes, for one that may not go just anywhere.
  public init(
    _ title: String, text: String, appearance: Appearance = Appearance(),
    to write: @escaping @MainActor (String) -> Void = Self.writeToPasteboard
  ) {
    self.title = title
    self.appearance = appearance
    isEmpty = text.isEmpty
    read = { text }
    self.write = write
  }

  /// Reads the text when tapped, for a message shown only in part. Nothing is copied and no
  /// checkmark appears when reading fails.
  public init(
    _ title: String, appearance: Appearance = Appearance(),
    reading read: @escaping @MainActor () async throws -> String
  ) {
    self.title = title
    self.appearance = appearance
    isEmpty = false
    self.read = read
    write = Self.writeToPasteboard
  }

  public var body: some View {
    Button {
      Task {
        guard let text = try? await read() else { return }
        write(text)
        isCopied = true
        copies += 1
      }
    } label: {
      label(isCopied: isCopied)
    }
    .buttonStyle(.rycoPress(opacity: 0.52))
    .disabled(isEmpty)
    .sensoryFeedback(.impact(weight: .light), trigger: copies)
    .accessibilityLabel(isCopied ? "Copied" : title)
    .task(id: copies) {
      guard copies > 0 else { return }
      try? await Task.sleep(for: .seconds(1.2))
      if !Task.isCancelled { isCopied = false }
    }
  }

  func label(isCopied: Bool) -> some View {
    let shape = RoundedRectangle(cornerRadius: 9, style: .circular)
    return RycoSymbol(isCopied ? "checkmark" : "doc.on.doc", size: appearance.iconSize)
      .foregroundStyle(isCopied ? appearance.copiedTint ?? appearance.tint : appearance.tint)
      .frame(width: appearance.size, height: appearance.size)
      .background(appearance.background, in: shape)
      .overlay {
        if let border = appearance.border { shape.strokeBorder(border, lineWidth: 1) }
      }
      .contentShape(Rectangle().inset(by: -8))
  }

  @MainActor public static func writeToPasteboard(_ text: String) {
    #if canImport(UIKit)
      UIPasteboard.general.string = text
    #else
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    #endif
  }
}
