import Foundation

/// What the agent card and the agent widget show: `AgentActivityContentState` in
/// `packages/mobile-core/src/features/notifications/model/agentActivityModel.ts`, and what the Hub's
/// push updates carry (`docs/live-activity-push.md`), which is the counts alone.
public struct AgentActivityState: Codable, Hashable, Sendable {
  /// ActivityKit refuses a content state whose encoding is over 4 KB.
  public static let maxEncodedBytes = 4096

  public struct Counts: Codable, Hashable, Sendable {
    public let running: Int
    public let needsYou: Int
    public let failed: Int
    public let done: Int

    public init(running: Int, needsYou: Int, failed: Int, done: Int) {
      self.running = running
      self.needsYou = needsYou
      self.failed = failed
      self.done = done
    }

    public var total: Int { running + needsYou + failed + done }
  }

  public struct Row: Codable, Hashable, Sendable {
    public let title: String
    public let project: String?
    public let model: String?
    /// `approval`, `input`, `plan`, `running`, `connecting`, `failed` or `done`.
    public let phase: String
    /// Since when it is in this phase, epoch ms.
    public let since: Double?
    /// The path in Ryco that opens the chat.
    public let url: String

    public init(
      title: String, project: String?, model: String?, phase: String, since: Double?, url: String
    ) {
      self.title = title
      self.project = project
      self.model = model
      self.phase = phase
      self.since = since
      self.url = url
    }

    public var sinceDate: Date? {
      since.flatMap { $0 > 0 ? Date(timeIntervalSince1970: $0 / 1000) : nil }
    }
  }

  public let v: Int
  /// `local` for the app's own update, `remote` for one the Hub pushed.
  public let origin: String
  public let counts: Counts
  public let rows: [Row]?
  /// The path of the chats list; absent from a push update.
  public let url: String?
  /// When it was built, epoch ms.
  public let updatedAt: Double

  public init(
    v: Int = 1, origin: String = "local", counts: Counts, rows: [Row]?, url: String?,
    updatedAt: Double
  ) {
    self.v = v
    self.origin = origin
    self.counts = counts
    self.rows = rows
    self.url = url
    self.updatedAt = updatedAt
  }

  /// This state within ActivityKit's limit as Swift encodes it, which is larger than the core's
  /// JSON (`JSONEncoder` escapes every slash): rows go from the end, the counts stay.
  public func fitted() -> AgentActivityState? {
    var kept = rows
    while true {
      let state = AgentActivityState(
        v: v, origin: origin, counts: counts, rows: kept, url: url, updatedAt: updatedAt)
      if let size = try? JSONEncoder().encode(state).count, size <= Self.maxEncodedBytes {
        return state
      }
      guard let current = kept, !current.isEmpty else { return nil }
      kept = Array(current.dropLast())
    }
  }
}
