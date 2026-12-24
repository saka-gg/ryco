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
    try await post("pairing-link", [:])
  }

  /// Sends to the chat as another device would.
  func send(_ text: String) async throws {
    _ = try await post("send", ["threadId": threadID, "text": text])
  }

  /// How a chat's agent takes its prompt.
  enum Agent: String {
    case replies, asks, works, fails
  }

  /// Starts a chat, and waits for the reply of an agent that replies. Returns the thread's id.
  func start(_ title: String, agent: Agent = .replies) async throws -> String {
    try await post("start", ["title": title, "agent": agent.rawValue])
  }

  /// Stops the node, and starts it again as it was. Every test shares it, so bring it back.
  func setOnline(_ isOnline: Bool) async throws {
    _ = try await post(isOnline ? "online" : "offline", [:])
  }

  private func post(_ path: String, _ body: [String: String]) async throws -> String {
    var request = URLRequest(url: control.appending(path: path))
    request.httpMethod = "POST"
    request.httpBody = try JSONEncoder().encode(body)
    let (data, response) = try await URLSession.shared.data(for: request)
    let text = String(decoding: data, as: UTF8.self)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      throw NSError(domain: "ScratchNode", code: 1, userInfo: [NSLocalizedDescriptionKey: text])
    }
    return text
  }
}
