import SwiftUI

/// A short status word in a tinted capsule.
public struct RycoStatusPill: View {
  public enum Tone: CaseIterable, Sendable {
    case success
    case accent
    case warning
    case danger
    case neutral

    var colors: (text: Color, fill: Color, border: Color?) {
      switch self {
      case .success: (.ryco.success, .ryco.successBg, .ryco.successBorder)
      case .accent: (.ryco.accentStrong, .ryco.accentBg, .ryco.accentBorder)
      case .warning: (.ryco.warning, .ryco.warningBg, .ryco.warningBorder)
      case .danger: (.ryco.dangerForeground, .ryco.danger, .ryco.dangerBorder)
      case .neutral: (.ryco.foregroundMuted, .ryco.subtle, nil)
      }
    }
  }

  public enum Size: Sendable {
    case regular
    case compact
  }

  private let title: String
  private let tone: Tone
  private let size: Size

  public init(_ title: String, tone: Tone, size: Size = .regular) {
    self.title = title
    self.tone = tone
    self.size = size
  }

  public var body: some View {
    let colors = tone.colors
    Text(title)
      .rycoFont(size == .compact ? .caption : .label, .bold)
      .foregroundStyle(colors.text)
      .padding(.horizontal, size == .compact ? .ryco.x2_5 : .ryco.x3)
      .padding(.vertical, size == .compact ? .ryco.x1 : .ryco.x1_5)
      .rycoSurface(colors.fill, border: colors.border, in: .capsule)
  }
}

/// The pull request, issue or work item a thread belongs to. It is outlined, not filled, because
/// it shows the last known state rather than a live one.
public struct RycoChangeRequestBadge: View {
  public enum Kind: CaseIterable, Sendable {
    case pullRequest
    case issue
    case workItem
  }

  public enum Tone: CaseIterable, Sendable {
    case open
    case draft
    case merged
    case closed
    case neutral

    var color: Color {
      switch self {
      case .open: .ryco.success
      case .draft, .neutral: .ryco.foregroundTertiary
      case .merged: .ryco.merged
      case .closed: .ryco.dangerForeground
      }
    }

    var border: Color {
      switch self {
      case .open, .draft, .closed: color.opacity(0.4)
      case .merged: color.opacity(0.3)
      case .neutral: .ryco.border
      }
    }
  }

  private let label: String
  private let kind: Kind
  private let tone: Tone
  private let accessibilityLabel: String

  /// - Parameters:
  ///   - label: `#42`, or a key such as `RYC-8`.
  ///   - accessibilityLabel: the whole sentence, ending in "Last known state."
  public init(_ label: String, kind: Kind, tone: Tone, accessibilityLabel: String) {
    self.label = label
    self.kind = kind
    self.tone = tone
    self.accessibilityLabel = accessibilityLabel
  }

  public var body: some View {
    HStack(spacing: .ryco.x1) {
      RycoGlyphIcon(glyph, size: 11)
      Text(label)
        .rycoMono(.caption)
        .lineLimit(1)
    }
    .foregroundStyle(tone.color)
    .padding(.horizontal, .ryco.x2)
    .padding(.vertical, .ryco.x0_5)
    .rycoSurface(
      tone == .merged ? tone.color.opacity(0.1) : .clear, border: tone.border, in: .capsule)
    .fixedSize()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityLabel)
  }

  private var glyph: RycoGlyph {
    switch kind {
    case .pullRequest: tone == .merged ? .gitMerge : .gitPullRequest
    case .issue: .circleDot
    case .workItem: .ticket
    }
  }
}

/// The CI summary beside a pull request badge: a state dot and "3/9".
public struct RycoCheckSummaryBadge: View {
  public enum State: CaseIterable, Sendable {
    case passed
    case failed
    case running
    case queued
    /// The pull request has no checks: the badge draws nothing.
    case none
    /// The checks could not be read. It must not look like "passed" or "none".
    case unknown

    var textColor: Color {
      switch self {
      case .passed: .ryco.success
      case .failed: .ryco.dangerForeground
      case .running: .ryco.accentStrong
      case .queued, .none, .unknown: .ryco.foregroundTertiary
      }
    }
  }

  private let state: State
  private let count: String?
  private let accessibilityLabel: String

  /// - Parameter count: "3/9"; nil shows "?".
  public init(_ state: State, count: String?, accessibilityLabel: String) {
    self.state = state
    self.count = count
    self.accessibilityLabel = accessibilityLabel
  }

  public var body: some View {
    if state != .none {
      HStack(spacing: .ryco.x1) {
        dot.frame(width: 8, height: 8)
        Text(count ?? "?")
          .rycoMono(.caption)
          .foregroundStyle(state.textColor)
          .lineLimit(1)
      }
      .fixedSize()
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(accessibilityLabel)
    }
  }

  @ViewBuilder private var dot: some View {
    switch state {
    case .unknown:
      Circle()
        .strokeBorder(.ryco.foregroundTertiary, style: StrokeStyle(lineWidth: 1, dash: [2, 1.5]))
    case .running: Circle().fill(.ryco.accent)
    default: Circle().fill(state.textColor)
    }
  }
}

/// A thread row's mark for queued follow-ups: "2 queued", or "2 held" in the warning color when
/// nothing goes out without the person.
public struct RycoFollowUpQueueMark: View {
  private let title: String
  private let isHeld: Bool

  public init(_ title: String, isHeld: Bool) {
    self.title = title
    self.isHeld = isHeld
  }

  public var body: some View {
    Text(title)
      .rycoFont(.caption, .medium)
      .foregroundStyle(isHeld ? .ryco.warning : .ryco.foregroundTertiary)
      .padding(.horizontal, .ryco.x1_5)
      .rycoSurface(.clear, border: isHeld ? .ryco.warning : .ryco.border, in: .capsule)
      .fixedSize()
  }
}

/// A project's own icon, or a folder while it has none. The app loads the image.
public struct RycoProjectIcon: View {
  private let image: Image?
  private let size: CGFloat
  private let radius: CGFloat?

  /// - Parameter radius: a sixth of the size when nil.
  public init(_ image: Image?, size: CGFloat = 42, radius: CGFloat? = nil) {
    self.image = image
    self.size = size
    self.radius = radius
  }

  public var body: some View {
    Group {
      if let image {
        image
          .resizable()
          .scaledToFit()
          .frame(width: size, height: size)
          .clipShape(RoundedRectangle(cornerRadius: radius ?? size * 0.16, style: .circular))
      } else {
        RycoSymbol("folder.fill", size: size * 0.78)
          .foregroundStyle(.ryco.iconSubtle)
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

/// A project's badge: its own icon when it has one, else its initial on a color that stays the
/// same for the project wherever it shows.
public struct RycoProjectBadge: View {
  private let name: String
  private let key: String
  private let image: Image?
  private let size: CGFloat

  /// - Parameter id: the project's id, which picks the color; nil uses the name.
  public init(_ name: String, id: String?, image: Image? = nil, size: CGFloat) {
    self.name = name
    key = id ?? name
    self.image = image
    self.size = size
  }

  public var body: some View {
    if let image {
      RycoProjectIcon(image, size: size, radius: RycoRadius.badge.rawValue)
    } else {
      Text(Self.initial(of: name))
        .font(.dmSans(.bold, size: (size * 0.42).rounded()))
        .foregroundStyle(.white)
        .frame(width: size, height: size)
        .background(Self.color(for: key), in: .ryco(.badge))
        .accessibilityHidden(true)
    }
  }

  nonisolated static let palette = [
    "#5b7cfa", "#8b5cf6", "#d9488f", "#e2733a", "#1f9e8f",
    "#2f9e5b", "#d94a4f", "#2a8fd0", "#c08a1e", "#6b63e6",
  ].compactMap(Color.init(css:))

  nonisolated static func color(for key: String) -> Color { palette[colorIndex(for: key)] }

  /// FNV-1a over UTF-16, as the web and the old phone app compute it, so a project keeps its color.
  nonisolated static func colorIndex(for key: String) -> Int {
    let hash = key.utf16.reduce(0x811c_9dc5 as UInt32) { ($0 ^ UInt32($1)) &* 0x0100_0193 }
    return Int(hash % UInt32(palette.count))
  }

  /// The first letter or digit, in upper case; "#" when there is none.
  nonisolated static func initial(of name: String) -> String {
    name.first { $0.isLetter || $0.isNumber }?.uppercased() ?? "#"
  }
}

/// A provider's brand mark.
public struct RycoProviderIcon: View {
  /// The drivers with a mark of their own. The raw values are the driver ids.
  public enum Provider: String, CaseIterable, Sendable {
    case claude = "claudeAgent"
    case codex
    case copilot
    case cursor
    case grok
    case pi
    case antigravity
    case devin
    case opencode

    /// Grok Build kept the id of the driver it replaced.
    var mark: String { self == .cursor ? Provider.grok.rawValue : rawValue }
  }

  private let provider: Provider?
  private let size: CGFloat

  /// - Parameters:
  ///   - driver: the driver id; an unknown one gets a neutral mark, never another brand's.
  ///   - size: the height. Some marks are wider or narrower than they are tall.
  public init(driver: String?, size: CGFloat = 16) {
    provider = driver.flatMap(Provider.init(rawValue:))
    self.size = size
  }

  public init(_ provider: Provider, size: CGFloat = 16) {
    self.provider = provider
    self.size = size
  }

  public var body: some View {
    Image("Provider/\(provider?.mark ?? "unknown")", bundle: .module)
      .resizable()
      .scaledToFit()
      .frame(height: size)
      .accessibilityHidden(true)
  }
}

/// A forge's brand mark. GitHub's takes the surrounding foreground style, the others keep their
/// own colors.
public struct RycoSourceControlIcon: View {
  /// The raw values are the ids the node sends.
  public enum Forge: String, CaseIterable, Sendable {
    case github
    case gitlab
    case bitbucket
    case azureDevOps = "azure-devops"
  }

  private let forge: Forge
  private let size: CGFloat

  public init(_ forge: Forge, size: CGFloat = 18) {
    self.forge = forge
    self.size = size
  }

  public var body: some View {
    Image("SourceControl/\(forge.rawValue)", bundle: .module)
      .resizable()
      .scaledToFit()
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }
}
