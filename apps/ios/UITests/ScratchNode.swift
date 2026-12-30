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

  /// A new one-time link: an owner's, or that of a client, who may not change the machine.
  func pairingLink(role: String = "owner") async throws -> String {
    try await post("pairing-link", ["role": role])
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
  ///   - repository: the project to work in instead of the node's first.
  ///   - provider: who works in it, once `setProvider` added it, instead of the test agent.
  func startChat(
    _ title: String, _ text: String, asksFirst: Bool = false, detached: Bool = false,
    in repository: Repository? = nil, with provider: Provider? = nil
  ) async throws -> String {
    struct Chat: Encodable {
      var title: String, text: String, asksFirst: Bool, detached: Bool, project: String?,
        provider: String?
    }
    return try await post(
      "start",
      Chat(
        title: title, text: text, asksFirst: asksFirst, detached: detached,
        project: repository?.folder, provider: provider?.rawValue))
  }

  struct Repository: Decodable {
    let id: String
    let folder: String
  }

  /// Adds a project with a history and a remote on disk, on a branch that is pushed.
  /// `scripts/scratchRepository.ts` says what is in it. An empty one has no commit.
  func addRepository(_ title: String, isEmpty: Bool = false) async throws -> Repository {
    struct Request: Encodable { var title: String, empty: Bool }
    let added = try await post("repository", Request(title: title, empty: isEmpty))
    return try JSONDecoder().decode(Repository.self, from: Data(added.utf8))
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

  /// One of the person's own tasks, as an agent on the node adds it.
  struct NewTask: Encodable {
    struct Link: Encodable {
      var kind = "url"
      var url: String
    }

    var title: String
    var notes: String?
    var priority: String?
    var dueAt: String?
    var links: [Link]?
    /// In the node's project.
    var inProject: Bool?
    /// So many of them, numbered.
    var count: Int?
  }

  func addTask(_ task: NewTask) async throws {
    let task = String(decoding: try JSONEncoder().encode(task), as: UTF8.self)
    _ = try await startChat("Adds a task", "[todo] \(task)")
  }

  /// Starts another node whose project is a checkout of the same repository, once per run.
  /// Returns a link to it.
  func secondNodePairingLink() async throws -> String {
    try await post("second-node", [String: String]())
  }

  /// The days `scripts/busyDay.ts` can bring about.
  enum Scene: String {
    case busy, quiet, one, empty, many, groups, crowd
    case groupEdges = "group-edges"
  }

  /// Starts the machines of a day. A link to each: the MacBook M5, the MacBook Pro M4, the Desktop,
  /// and on a crowded one four more.
  func startScene(_ scene: Scene) async throws -> [String] {
    try await post("scene", ["scene": scene.rawValue]).split(separator: "\n").map(String.init)
  }

  /// Stops one of the scene's machines, or starts it again.
  func setSceneMachine(_ machine: Int, online: Bool) async throws {
    _ = try await post(online ? "scene-online" : "scene-offline", ["machine": machine])
  }

  /// Starts a node whose project has pull requests, once per run: `scripts/scratchForge.ts` has
  /// them. Tests share it, so each changes a pull request of its own. Returns a link to it.
  func forgeNodePairingLink() async throws -> String {
    try await post("forge-node", [String: String]())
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

  /// Starts another node without a project, once per run. Returns a link to it.
  func emptyNodePairingLink() async throws -> String {
    try await post("empty-node", [String: String]())
  }

  /// Starts a chat on that node whose workspace has this pull request, as an app outside Ryco would
  /// if one is named. The node starts again for it, so this comes before the app does.
  func startForgeChat(_ title: String, pull: Int, startedBy: String? = nil) async throws -> String {
    struct Request: Encodable {
      var title: String
      var pull: Int
      var startedBy: String?
    }
    return try await post("forge-chat", Request(title: title, pull: pull, startedBy: startedBy))
  }

  /// Stops the node, and starts it again as it was. Every test shares it, so bring it back.
  func setOnline(_ isOnline: Bool) async throws {
    _ = try await post(isOnline ? "online" : "offline", [String: String]())
  }

  /// The node answers nothing more and loses what it is told, until it is stopped and started.
  func stall() async throws { _ = try await post("stall", [String: String]()) }

  /// Suspends the app in the background as iOS does, which no simulator does by itself, or lets it
  /// go on. While it is frozen nothing may be asked of the app.
  func setFrozen(_ isFrozen: Bool) async throws {
    _ = try await post(isFrozen ? "freeze" : "thaw", [String: String]())
  }

  /// What the app wrote for the link `ryco-native://debug/connection-log`.
  func connectionLog() async throws -> String {
    try await post("connection-log", [String: String]())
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

  /// A web page to share.
  var pageURL: URL { control.appending(path: "page") }

  /// Puts "Report.pdf" and the large "Holiday.mov" into the folder "Ryco tests" of the Files app.
  func putFiles() async throws { _ = try await post("files", [String: String]()) }

  /// The most memory the open share sheet used, in bytes.
  func shareMemory() async throws -> Int {
    Int(try await post("share-memory", [String: String]())) ?? .max
  }

  /// The text size of the whole simulator, as `simctl ui content_size` names it.
  func setTextSize(_ size: String) async throws { _ = try await post("text-size", size) }

  /// Where the control server answers with the approval code the node shows at that moment.
  var approvalCodeURL: URL { control.appending(path: "approval-code") }

  /// Has the simulator get this notification, as APNs would send it.
  func push(_ payload: Data) async throws {
    _ = try await post("push", body: payload)
  }

  /// What the node's simulators ("devices") or its agents' page ("page") were asked to do.
  func record(of remote: String) async throws -> String {
    try await post("record", ["of": remote])
  }

  /// The id of the approval a chat waits for.
  func pendingApproval(in thread: String) async throws -> String {
    try await post("pending-approval", ["threadId": thread])
  }

  /// Puts the automations of `scripts/scratchAutomations.ts` back as they were, or only some of
  /// them. The node starts again for it, so this comes before the app does.
  func resetAutomations(only ids: [String] = []) async throws {
    _ = try await post("automations", ["only": ids])
  }

  /// Turns the machine's token saving on or off. The node starts again for it.
  func setTokenSaving(_ isOn: Bool) async throws {
    _ = try await post("token-saving", ["isOn": isOn])
  }

  /// Codex or Claude beside the test agent, or gone again; the node starts again for it.
  /// `scripts/scratchProviders.ts` says where to read what each can do.
  func setProvider(_ provider: Provider, isOn: Bool) async throws {
    _ = try await post(provider == .codex ? "codex" : "claude", ["isOn": isOn])
  }

  enum Provider: String {
    case codex
    case claude = "claudeAgent"
  }

  /// Changes an automation behind the phone's back: the machine refuses the next change of it.
  func moveAutomation(_ id: String) async throws {
    _ = try await post("automation-moved", ["id": id])
  }

  /// What deletes a temporary chat; with none of it only the person does.
  struct TemporaryRule {
    var afterMinutes: Int?
    var onClose = false
    var onSettle = false
    /// The temporary chat whose agent started it.
    var parent: String?
  }

  /// Makes a chat temporary. The node starts again for it, so this comes before the app does.
  func makeTemporary(_ thread: String, _ rule: TemporaryRule = .init()) async throws {
    struct Request: Encodable {
      var threadId: String, afterMinutes: Int?, onClose: Bool, onSettle: Bool
      var parentThreadId: String?
    }
    _ = try await post(
      "temporary",
      Request(
        threadId: thread, afterMinutes: rule.afterMinutes, onClose: rule.onClose,
        onSettle: rule.onSettle, parentThreadId: rule.parent))
  }

  /// The files of the app that hold this text, in its own folder and those it shares.
  func savedFiles(with text: String) async throws -> [String] {
    try await post("saved-with", ["text": text]).split(separator: "\n").map(String.init)
  }

  /// Calls the webhook of an automation with a wrong signature.
  func callWebhookUnsigned(of id: String) async throws {
    _ = try await post("automation-called", ["id": id])
  }

  /// Something only a run against a Hub can ask of the node, `scripts/e2e-hub.ts` says what.
  @discardableResult
  func ask(_ request: String) async throws -> String {
    try await post(request, [String: String]())
  }

  private func post(_ path: String, _ body: some Encodable) async throws -> String {
    try await post(path, body: JSONEncoder().encode(body))
  }

  private func post(_ path: String, body: Data, within seconds: Double = 300) async throws
    -> String
  {
    var request = URLRequest(url: control.appending(path: path))
    request.httpMethod = "POST"
    // Starting other nodes takes a while.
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
