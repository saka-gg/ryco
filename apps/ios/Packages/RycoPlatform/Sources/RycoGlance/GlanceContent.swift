import Foundation

/// The kinds of `packages/mobile-core/src/features/widgets/model/widgetKinds.ts`.
public enum GlanceKind {
  public static let agents = "agent-activity"
  public static let usage = "subscription-usage"
}

/// One entry of the agent widget: the card's own state, and whether it is out of date by then.
public struct AgentGlance: Codable, Hashable, Sendable {
  public let state: AgentActivityState
  public let stale: Bool

  public init(state: AgentActivityState, stale: Bool) {
    self.state = state
    self.stale = stale
  }
}

/// One entry of the usage widget: percentages, reset times, plans and account names that are not
/// email-like (`subscriptionUsageSnapshot.ts`).
public struct UsageGlance: Codable, Hashable, Sendable {
  public struct Row: Codable, Hashable, Sendable {
    /// The account, when the view lists more than one.
    public let account: String?
    public let label: String
    /// `session`, `weekly` or `other`.
    public let kind: String
    /// Whole percent left.
    public let remaining: Int
    /// Epoch ms.
    public let resetsAt: Double?

    public init(account: String?, label: String, kind: String, remaining: Int, resetsAt: Double?) {
      self.account = account
      self.label = label
      self.kind = kind
      self.remaining = remaining
      self.resetsAt = resetsAt
    }

    public var resetDate: Date? { resetsAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
  }

  public struct Rows: Codable, Hashable, Sendable {
    /// Tightest first.
    public let rows: [Row]

    public init(rows: [Row]) { self.rows = rows }

    /// The tightest session and weekly window first, then the rest.
    public func first(_ limit: Int) -> [Row] {
      let leading = ["session", "weekly"].compactMap { kind in
        rows.firstIndex { $0.kind == kind }
      }
      let rest = rows.indices.filter { !leading.contains($0) }
      return (leading + rest).prefix(limit).map { rows[$0] }
    }
  }

  public struct Provider: Codable, Hashable, Sendable {
    /// `claude`, `codex`, …
    public let provider: String
    public let name: String
    /// False once every number is too old to show.
    public let fresh: Bool
    public let pooled: Rows
    public let accounts: Rows

    public init(provider: String, name: String, fresh: Bool, pooled: Rows, accounts: Rows) {
      self.provider = provider
      self.name = name
      self.fresh = fresh
      self.pooled = pooled
      self.accounts = accounts
    }
  }

  public let url: String
  /// When the oldest number shown was read, epoch ms; 0 when none is shown.
  public let observedAt: Double
  public let providers: [Provider]

  public init(url: String, observedAt: Double, providers: [Provider]) {
    self.url = url
    self.observedAt = observedAt
    self.providers = providers
  }
}

/// A widget's tap: always this app, at a path the core wrote.
public enum GlanceLink {
  public static func url(_ path: String?) -> URL? {
    guard let path,
      let scheme = Bundle.main.object(forInfoDictionaryKey: "RycoURLScheme") as? String,
      !scheme.isEmpty
    else { return nil }
    return url(path, scheme: scheme)
  }

  static func url(_ path: String, scheme: String) -> URL? { URL(string: "\(scheme):///\(path)") }
}
