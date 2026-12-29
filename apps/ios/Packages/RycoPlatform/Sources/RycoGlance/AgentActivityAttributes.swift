#if os(iOS)
  import ActivityKit

  /// The Live Activity of the running agents. The Hub's push that starts a card names this type, so
  /// it keeps its name. Everything a card shows is in its state, which every update replaces.
  public struct AgentActivityAttributes: ActivityAttributes, Sendable {
    public typealias ContentState = AgentActivityState

    public let v: Int

    public init(v: Int = 1) { self.v = v }
  }
#endif
