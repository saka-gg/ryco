import SwiftUI

/// A chat's title as a floating glass pill in the navigation bar: the project's badge, the title
/// and, under it, where the chat works.
///
///     .toolbar { ToolbarItem(placement: .principal) { Button(action: open) { RycoTitlePill(…) } } }
public struct RycoTitlePill: View {
  private let title: String
  private let subtitle: String
  private let systemImage: String?
  private let projectName: String
  private let projectID: String?

  public init(
    _ title: String, subtitle: String, systemImage: String? = nil, projectName: String,
    projectID: String?
  ) {
    self.title = title
    self.subtitle = subtitle
    self.systemImage = systemImage
    self.projectName = projectName
    self.projectID = projectID
  }

  public var body: some View {
    HStack(spacing: .ryco.x2) {
      RycoProjectBadge(projectName, id: projectID, size: 26)
      VStack(alignment: .leading, spacing: 0) {
        Text(title)
          .rycoFont(size: 13.5, lineHeight: 17, .bold)
          .foregroundStyle(.ryco.foreground)
        HStack(spacing: .ryco.x1) {
          if let systemImage {
            RycoSymbol(systemImage, size: 10).foregroundStyle(.ryco.iconSubtle)
          }
          Text(subtitle)
            .rycoFont(size: 11, lineHeight: 14)
            .foregroundStyle(.ryco.foregroundMuted)
          RycoSymbol("chevron.down", size: 8, weight: .semibold).foregroundStyle(.ryco.iconSubtle)
        }
      }
      .lineLimit(1)
    }
    .padding(.leading, .ryco.x2)
    .padding(.trailing, .ryco.x3_5)
    .frame(height: 40)
    .rycoGlass(in: .capsule)
    .contentShape(.capsule)
    // The navigation bar has room for no more.
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }
}

/// Lets content scroll away under a floating navigation bar: the screen's color, solid under the
/// bar and gone a little below it.
public struct RycoHeaderFade: View {
  public init() {}

  public var body: some View {
    LinearGradient(
      stops: [
        .init(color: .ryco.screen, location: 0),
        .init(color: .ryco.screen.opacity(0.96), location: 0.72),
        .init(color: .ryco.screen.opacity(0), location: 1),
      ], startPoint: .top, endPoint: .bottom
    )
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

/// What a chat is doing, floating over the end of its messages, and a round button back to the
/// newest message that slides out from behind it.
public struct RycoFloatingStatus: View {
  public enum Status: Equatable, Sendable {
    /// "Working · 1:24". Without a start it shows no clock.
    case working(since: Date?)
    /// Something waits on the reader.
    case attention(String)
  }

  /// The room a list keeps under its last row while a status floats there.
  public static let clearance: CGFloat = 52
  private static let height: CGFloat = 38
  private static let gap: CGFloat = 14

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private let status: Status?
  private let showsJump: Bool
  private let onJump: () -> Void

  public init(_ status: Status?, showsJump: Bool, onJump: @escaping () -> Void) {
    self.status = status
    self.showsJump = showsJump
    self.onJump = onJump
  }

  public var body: some View {
    // Together they are centered; alone, each one is.
    let shift = (Self.gap + Self.height) / 2
    ZStack {
      if let status {
        Button(action: onJump) {
          label(status)
            .padding(.horizontal, .ryco.x3_5)
            .frame(height: Self.height - 2)
            .rycoGlass(in: .capsule)
        }
        .buttonStyle(.rycoPress)
        .padding(.trailing, showsJump ? shift * 2 : 0)
        .transition(.opacity)
        .accessibilityIdentifier("chat.floating-status")
      }
      if showsJump {
        jumpButton
          .frame(maxWidth: status == nil ? nil : .infinity, alignment: .trailing)
          .transition(
            status == nil || reduceMotion
              ? .opacity : .opacity.combined(with: .offset(x: -shift)))
      }
    }
    .fixedSize()
    .animation(RycoMotion.separate.animation(reduceMotion: reduceMotion), value: showsJump)
    .animation(RycoMotion.separate.animation(reduceMotion: reduceMotion), value: status)
  }

  private var jumpButton: some View {
    Button(action: onJump) {
      RycoSymbol("arrow.down", size: 14)
        .foregroundStyle(.ryco.icon)
        .frame(width: Self.height - 2, height: Self.height - 2)
        .rycoGlass(in: .circle)
    }
    .buttonStyle(.rycoPress(opacity: 0.8))
    .accessibilityLabel("Jump to latest message")
    .accessibilityIdentifier("chat.jump-to-latest")
  }

  @ViewBuilder private func label(_ status: Status) -> some View {
    HStack(spacing: .ryco.x2) {
      switch status {
      case .working(let since):
        GalleryLive {
          ProgressView().controlSize(.small).tint(.ryco.icon)
        } still: {
          Circle().fill(.ryco.icon).frame(width: 14, height: 14)
        }
        if let since {
          TimelineView(.periodic(from: since, by: 1)) { context in
            text("Working · \(Self.elapsed(context.date.timeIntervalSince(since)))")
          }
        } else {
          text("Working")
        }
      case .attention(let label):
        RycoSymbol("hand.raised.fill", size: 13).foregroundStyle(.ryco.warning)
        text(label).foregroundStyle(.ryco.warning)
      }
    }
  }

  private func text(_ string: String) -> some View {
    Text(string).monospacedDigit().rycoFont(.footnote, .medium).lineLimit(1)
  }

  /// "42s", "3:07", "1:02:09".
  nonisolated static func elapsed(_ interval: TimeInterval) -> String {
    let total = max(0, Int(interval))
    let (hours, minutes, seconds) = (total / 3600, total / 60 % 60, total % 60)
    let padded = { (value: Int) in value < 10 ? "0\(value)" : "\(value)" }
    if hours > 0 { return "\(hours):\(padded(minutes)):\(padded(seconds))" }
    if minutes > 0 { return "\(minutes):\(padded(seconds))" }
    return "\(seconds)s"
  }
}

/// The color a notice or a prompt card speaks in.
public enum RycoNoticeTone: CaseIterable, Sendable {
  case info
  case warning
  case danger

  var fill: Color {
    switch self {
    case .info: .ryco.card
    case .warning: .ryco.warningBg
    case .danger: .ryco.danger
    }
  }

  var text: Color {
    switch self {
    case .info: .ryco.foregroundMuted
    case .warning: .ryco.warning
    case .danger: .ryco.dangerForeground
    }
  }
}

/// A notice about the whole screen, with what can be done about it.
public struct RycoNotice<Actions: View>: View {
  private let tone: RycoNoticeTone
  private let title: String?
  private let text: String
  private let hint: String?
  private let error: String?
  private let actions: Actions

  /// - Parameters:
  ///   - hint: a smaller line under the text.
  ///   - error: why the last action did not work.
  ///   - actions: buttons, usually `.rycoNotice(isPrimary:)`.
  public init(
    _ text: String, title: String? = nil, tone: RycoNoticeTone, hint: String? = nil,
    error: String? = nil, @ViewBuilder actions: () -> Actions = { EmptyView() }
  ) {
    self.text = text
    self.title = title
    self.tone = tone
    self.hint = hint
    self.error = error
    self.actions = actions()
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if let title {
        Text(title).rycoFont(.footnote, .medium).foregroundStyle(tone.text)
      }
      if !text.isEmpty {
        Text(text)
          .rycoFont(title == nil ? .footnote : .label, title == nil ? .medium : .regular)
          .foregroundStyle(title == nil ? tone.text : .ryco.foregroundMuted)
          .lineLimit(title == nil ? nil : 4)
      }
      if let hint {
        Text(hint).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
      }
      if let error {
        Text(error).rycoFont(.label).foregroundStyle(.ryco.dangerForeground)
      }
      if Actions.self != EmptyView.self {
        RycoWrap(spacing: .ryco.x2) { actions }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, .ryco.x3_5)
    .padding(.vertical, .ryco.x3)
    // Messages scroll under it: the tint lies on the screen's own color.
    .background(tone.fill, in: .ryco(.card))
    .background(.ryco.screen, in: .ryco(.card))
  }
}

/// A small capsule inside a ``RycoNotice``.
public struct RycoNoticeButtonStyle: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled
  let isPrimary: Bool

  public func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .rycoFont(.label, .medium)
      .foregroundStyle(isPrimary ? .ryco.screen : .ryco.foreground)
      .padding(.horizontal, .ryco.x3)
      .padding(.vertical, .ryco.x1_5)
      .rycoSurface(
        isPrimary ? .ryco.foreground : .clear, border: isPrimary ? nil : .ryco.border, in: .capsule
      )
      .contentShape(Rectangle().inset(by: -8))
      .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.4)
  }
}

extension ButtonStyle where Self == RycoNoticeButtonStyle {
  public static func rycoNotice(isPrimary: Bool = false) -> RycoNoticeButtonStyle {
    RycoNoticeButtonStyle(isPrimary: isPrimary)
  }
}

/// The two answers of a prompt, side by side: a full-width capsule.
public struct RycoDecisionButtonStyle: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled
  let isPrimary: Bool

  public func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .rycoFont(.footnote, .bold)
      .foregroundStyle(isPrimary ? .ryco.primaryForeground : .ryco.foreground)
      .padding(.horizontal, .ryco.x4)
      .frame(maxWidth: .infinity, minHeight: isPrimary ? 44 : 42)
      .rycoSurface(
        isPrimary ? .ryco.primary : .clear, border: isPrimary ? nil : .ryco.border, in: .capsule
      )
      .contentShape(.capsule)
      .opacity(isEnabled ? (configuration.isPressed ? 0.7 : 1) : 0.5)
  }
}

extension ButtonStyle where Self == RycoDecisionButtonStyle {
  public static func rycoDecision(isPrimary: Bool = false) -> RycoDecisionButtonStyle {
    RycoDecisionButtonStyle(isPrimary: isPrimary)
  }
}

/// What a prompt card asks for.
public enum RycoPromptTone: CaseIterable, Sendable {
  /// A decision before something runs.
  case warning
  /// A question.
  case accent
  /// Neither, such as a proposal.
  case neutral
  /// A proposal that destroys something.
  case danger
}

extension View {
  /// The surface of a card that waits for the reader's answer.
  public func rycoPromptCard(_ tone: RycoPromptTone) -> some View {
    let (fill, border): (Color, Color?) =
      switch tone {
      case .warning: (.ryco.warningBg, nil)
      case .accent: (.ryco.accentBg, nil)
      case .neutral: (.ryco.card, .ryco.border)
      case .danger: (.ryco.card, .ryco.dangerBorder)
      }
    return frame(maxWidth: .infinity, alignment: .leading)
      .padding(.ryco.x4)
      .rycoSurface(fill, border: border)
      .background(.ryco.screen, in: .ryco(.card))
  }

  /// A small title in capitals over what it names: "PLAN", "APPROVAL NEEDED".
  public func rycoCapsLabel(_ style: RycoTextStyle = .label) -> some View {
    textCase(.uppercase).kerning(style.fontSize * 0.025).rycoFont(style, .bold)
  }
}

/// A line across the conversation with a label in the middle.
public struct RycoDividerLabel<Label: View>: View {
  private let color: Color
  private let label: Label

  public init(color: Color = .ryco.border, @ViewBuilder label: () -> Label) {
    self.color = color
    self.label = label()
  }

  public var body: some View {
    HStack(spacing: .ryco.x2) {
      line
      label.layoutPriority(1)
      line
    }
  }

  private var line: some View {
    Rectangle().fill(color).frame(minWidth: 8, maxWidth: .infinity).frame(height: 1)
  }
}

/// Lays views out in rows, starting a new row when one is full.
public struct RycoWrap: Layout {
  private let spacing: CGFloat

  public init(spacing: CGFloat = 8) { self.spacing = spacing }

  public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize
  {
    let frames = frames(in: proposal.width ?? .infinity, subviews: subviews)
    return CGSize(
      width: frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
  }

  public func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    for (subview, frame) in zip(subviews, frames(in: bounds.width, subviews: subviews)) {
      subview.place(
        at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
        proposal: ProposedViewSize(frame.size))
    }
  }

  private func frames(in width: CGFloat, subviews: Subviews) -> [CGRect] {
    var origin = CGPoint.zero
    var rowHeight: CGFloat = 0
    return subviews.map { subview in
      var size = subview.sizeThatFits(.unspecified)
      size.width = min(size.width, width)
      if origin.x > 0, origin.x + size.width > width {
        origin = CGPoint(x: 0, y: origin.y + rowHeight + spacing)
        rowHeight = 0
      }
      defer {
        origin.x += size.width + spacing
        rowHeight = max(rowHeight, size.height)
      }
      return CGRect(origin: origin, size: size)
    }
  }
}
