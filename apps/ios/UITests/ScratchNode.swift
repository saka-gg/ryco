import XCTest

/// The node `scripts/e2e.ts` started for this run.
struct ScratchNode {
  /// A chat titled "First chat", with one exchange in it.
  let threadID: String
  /// The node, as links name it.
  let environmentID: String
  let reply: String
  let replyEnd: String
  private let control: URL

  /// The core of this build, served over http.
  var coreURL: URL { control.appending(path: "ryco-core.js") }

  init() throws {
    let environment = ProcessInfo.processInfo.environment
    guard
      let control = environment["RYCO_E2E_CONTROL_URL"].flatMap(URL.init(string:)),
      let threadID = environment["RYCO_E2E_THREAD_ID"],
      let environmentID = environment["RYCO_E2E_ENVIRONMENT_ID"],
      let reply = environment["RYCO_E2E_REPLY"],
      let replyEnd = environment["RYCO_E2E_REPLY_END"]
    else { throw XCTSkip("Run these tests with apps/ios/scripts/e2e.ts.") }
    self.control = control
    self.threadID = threadID
    self.environmentID = environmentID
    self.reply = reply
    self.replyEnd = replyEnd
  }

  /// A new one-time link.
  func pairingLink() async throws -> String {
    try await post("pairing-link", [String: String]())
  }

  /// Sends to the chat as another device would.
  func send(_ text: String, to thread: String? = nil) async throws {
    _ = try await post("send", ["threadId": thread ?? threadID, "text": text])
  }

  /// Starts a chat of the test's own and answers with its id. `scripts/scratchAgent.ts` says what
  /// a text can ask the agent for.
  ///
  /// - Parameters:
  ///   - asksFirst: the agent asks before it runs anything.
  ///   - detached: does not wait for the turn, which may end only once the test answers.
  func startChat(
    _ title: String, _ text: String, asksFirst: Bool = false, detached: Bool = false
  ) async throws -> String {
    struct Chat: Encodable {
      var title: String, text: String, asksFirst: Bool, detached: Bool
    }
    return try await post(
      "start", Chat(title: title, text: text, asksFirst: asksFirst, detached: detached))
  }

  /// What a chat's agent does with its first message.
  enum Agent: String {
    case replies = "Say hello"
    case asks = "[ask]"
    case works = "[work]"
    case fails = "[fail]"
  }

  /// Starts a chat, and waits for the reply of an agent that replies. Returns the thread's id.
  func start(_ title: String, agent: Agent = .replies) async throws -> String {
    try await startChat(title, agent.rawValue, detached: agent != .replies)
  }

  /// Starts another node whose project is a checkout of the same repository, once per run.
  /// Returns a link to it.
  func secondNodePairingLink() async throws -> String {
    try await post("second-node", [String: String]())
  }

  /// Starts a node whose project has pull requests, once per run: `scripts/scratchForge.ts` has
  /// them. Tests share it, so each changes a pull request of its own. Returns a link to it.
  func forgeNodePairingLink() async throws -> String {
    try await post("forge-node", [String: String]())
  }

  /// Stops the node, and starts it again as it was. Every test shares it, so bring it back.
  func setOnline(_ isOnline: Bool) async throws {
    _ = try await post(isOnline ? "online" : "offline", [String: String]())
  }

  /// The same for the node of ``forgeNodePairingLink()``.
  func setForgeOnline(_ isOnline: Bool) async throws {
    _ = try await post(isOnline ? "online" : "offline", ["node": "forge"])
  }

  /// What the forge does from now on with one kind of request.
  enum Trouble: Encodable {
    case refused
    /// Answers this many seconds late.
    case late(Int)
    /// Refuses only then.
    case refusedAfter(Int)

    func encode(to encoder: any Encoder) throws {
      var container = encoder.singleValueContainer()
      switch self {
      case .refused: try container.encode("refuse")
      case .late(let seconds): try container.encode(seconds)
      case .refusedAfter(let seconds): try container.encode("refuse after \(seconds)")
      }
    }
  }

  /// Has the forge refuse something or be slow: `FORGE_TROUBLES` in `scripts/scratchForge.ts`.
  func setForge(_ what: String, _ trouble: Trouble?) async throws {
    struct Request: Encodable {
      var what: String
      var trouble: Trouble?
    }
    _ = try await post(
      "forge-trouble", body: JSONEncoder().encode(Request(what: what, trouble: trouble)),
      within: 30)
  }

  /// Where the control server answers with the approval code the node shows at that moment.
  var approvalCodeURL: URL { control.appending(path: "approval-code") }

  /// Has the simulator get this notification, as APNs would send it.
  func push(_ payload: Data) async throws {
    _ = try await post("push", body: payload)
  }

  /// The id of the approval a chat waits for.
  func pendingApproval(in thread: String) async throws -> String {
    try await post("pending-approval", ["threadId": thread])
  }

  /// Something only a run against a Hub can ask of the node, `scripts/e2e-hub.ts` says what.
  @discardableResult
  func ask(_ request: String) async throws -> String {
    try await post(request, [String: String]())
  }

  private func post(_ path: String, _ body: some Encodable) async throws -> String {
    try await post(path, body: JSONEncoder().encode(body))
  }

  private func post(_ path: String, body: Data, within seconds: Double = 180) async throws
    -> String
  {
    var request = URLRequest(url: control.appending(path: path))
    request.httpMethod = "POST"
    // Starting a second node takes a while.
    request.timeoutInterval = seconds
    request.httpBody = body
    let (data, response) = try await URLSession.shared.data(for: request)
    let text = String(decoding: data, as: UTF8.self)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      throw NSError(domain: "ScratchNode", code: 1, userInfo: [NSLocalizedDescriptionKey: text])
    }
    return text
  }
}
