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

  /// A project with files of every kind (`scripts/scratchFiles.ts`) and a chat in it.
  struct FilesProject: Decodable {
    let projectId: String
    let threadId: String
    let folder: String
  }

  /// A new one for each call.
  func startFilesProject() async throws -> FilesProject {
    let answer = try await post("files-project", [String: String]())
    return try JSONDecoder().decode(FilesProject.self, from: Data(answer.utf8))
  }

  /// Writes a file of that project on the machine, or deletes it.
  func change(_ path: String, of project: FilesProject, to text: String?) async throws {
    struct Change: Encodable {
      var file: String, text: String?
      func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: Keys.self)
        try values.encode(file, forKey: .file)
        try values.encode(text, forKey: .text)
      }
      enum Keys: CodingKey { case file, text }
    }
    _ = try await post("change-file", Change(file: "\(project.folder)/\(path)", text: text))
  }

  /// Stops the node, and starts it again as it was. Every test shares it, so bring it back.
  func setOnline(_ isOnline: Bool) async throws {
    _ = try await post(isOnline ? "online" : "offline", [String: String]())
  }

  /// Suspends the app in the background as iOS does, which no simulator does by itself, or lets it
  /// go on. While it is frozen nothing may be asked of the app.
  func setFrozen(_ isFrozen: Bool) async throws {
    _ = try await post(isFrozen ? "freeze" : "thaw", [String: String]())
  }

  /// What the app wrote for the link `ryco-native://debug/connection-log`.
  func connectionLog() async throws -> String {
    try await post("connection-log", [String: String]())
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

  private func post(_ path: String, body: Data) async throws -> String {
    var request = URLRequest(url: control.appending(path: path))
    request.httpMethod = "POST"
    // Starting a second node takes a while.
    request.timeoutInterval = 180
    request.httpBody = body
    let (data, response) = try await URLSession.shared.data(for: request)
    let text = String(decoding: data, as: UTF8.self)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      throw NSError(domain: "ScratchNode", code: 1, userInfo: [NSLocalizedDescriptionKey: text])
    }
    return text
  }
}
