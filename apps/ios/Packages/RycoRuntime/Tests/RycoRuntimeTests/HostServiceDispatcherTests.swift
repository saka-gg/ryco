import Foundation
import Synchronization
import Testing

@testable import RycoRuntime

/// Holds until its task is cancelled, and counts who does.
private final class HeldTime: BackgroundTime {
  let holding = Mutex(0)

  func hold() async -> HostBackgroundStayEnd {
    holding.withLock { $0 += 1 }
    for await _ in AsyncStream<Never>.makeStream().stream {}
    holding.withLock { $0 -= 1 }
    return .released
  }
}

private struct FakePasskeys: PasskeyAuthenticator {
  let isSupported = true
  func authenticate(_ request: String) -> String { "signed \(request)" }
  func register(_ request: String) throws -> String {
    throw PasskeyFailure(code: "UserCancelled")
  }
}

/// Its token never comes.
private struct SlowNotifications: UserNotifications {
  let changes = AsyncStream<Void>.makeStream()

  func isPermitted() -> Bool { true }
  func requestPermission() -> Bool { true }
  func setCategories(_ categories: [HostNotificationCategory]) {}
  func present(_ alert: HostNotificationsPresentCall) {}
  func deviceToken() async throws -> String {
    for await _ in AsyncStream<Never>.makeStream().stream {}
    throw CancellationError()
  }
  func deviceTokenChanges() -> AsyncStream<Void> { changes.stream }
  func setBadge(_ count: Int) {}
}

private actor FakePushKeys: PushKeys {
  private var key: HostPushKeyDescription?

  func ensure() -> HostPushKeyDescription {
    let made = key ?? HostPushKeyDescription(publicKey: "pub", enrollmentId: nil)
    key = made
    return made
  }
  func read() -> HostPushKeyDescription? { key }
  func setRegistration(enrollmentId: String, sound: Bool) { key?.enrollmentId = enrollmentId }
  func delete() { key = nil }
  func excerpt(environmentId: String, threadId: String) -> String? {
    "\(environmentId) \(threadId)"
  }
  func removeExcerpt(environmentId: String, threadId: String) {}
  func setBadgeCounts(live: [String: Int], listed: [String]) -> Int {
    live.values.reduce(0, +) + listed.count
  }
  func clearBadge() {}
}

@MainActor struct HostServiceDispatcherTests {
  /// Reports every service reply as one line in `globalThis.replies`, which any command returns.
  private static let replies = """
    globalThis.replies ??= [];
    if (message.type.startsWith("service"))
      replies.push(message.id + " " + JSON.stringify(message.result ?? message.message));
    if (message.type === "command")
      send("error", message.id, { error: { code: "x", message: replies.sort().join("; ") } });
    """

  private func replies(_ core: RycoCore) async -> String {
    do {
      _ = try await core.run(ConnectionRemoveCommand(environmentId: ""))
      return ""
    } catch {
      return error.message
    }
  }

  private func running(_ core: RycoCore) async {
    await core.start()
    await eventually("the core runs") { core.phase == .running }
  }

  @Test func theHubsServicesAnswer() async throws {
    var services = PlatformServices.inMemory()
    services.passkeys = FakePasskeys()
    let core = try scriptedCore(
      start: """
        const call = (id, name, payload) => host.callService(id, name, JSON.stringify(payload));
        call(1, "device-secrets.set", { key: "a", value: "secret" });
        call(2, "device-secrets.get", { key: "a" });
        call(3, "passkeys.supported", {});
        call(4, "passkeys.get", { request: "{}" });
        call(5, "passkeys.create", { request: "{}" });
        call(6, "background-stay.hold", {});
        call(7, "secrets.get", { key: "a" });
        """, receive: Self.replies, services: services)
    await running(core)
    let expected = [
      #"1 {}"#, #"2 {"value":"secret"}"#, #"3 {"supported":true}"#,
      #"4 {"error":null,"response":"signed {}"}"#, #"5 {"error":"UserCancelled","response":null}"#,
      #"6 {"end":"refused"}"#, #"7 {"value":null}"#,
    ]
    var seen: [String] = []
    for _ in 0..<200 where seen.count < expected.count {
      seen = await replies(core).components(separatedBy: "; ").filter { !$0.isEmpty }
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(seen.map(Self.sortedKeys) == expected)
  }

  /// Every call but those that wait for a person goes through its service's queue, and one without a
  /// queue fails each time, as the crash log's did.
  @Test func everyServiceOfTheContractIsAnswered() async throws {
    var contract = URL(filePath: #filePath)
    for _ in 0..<3 { contract.deleteLastPathComponent() }
    contract.append(path: "Sources/RycoRuntime/Contract/Generated/HostContract.swift")
    let calls = try String(contentsOf: contract, encoding: .utf8)
      .matches(of: /static let name = "([a-z-]+\.[A-Za-z]+)"/).map { String($0.1) }
    #expect(calls.contains("crash-log.write") && calls.count > 30)
    // Nothing they ask for is there, so each fails or answers; none may be unknown.
    let core = try scriptedCore(
      start: calls.enumerated().map { "host.callService(\($0.offset + 1), '\($0.element)', '{}');" }
        .joined(separator: "\n"), receive: Self.replies)
    await running(core)
    var seen: [String] = []
    for _ in 0..<1000 where seen.count < calls.count {
      seen = await replies(core).components(separatedBy: "; ").filter { !$0.isEmpty }
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(seen.count == calls.count)
    #expect(seen.filter { $0.contains("The app has no service") } == [])
  }

  @Test func aCrashIsWrittenAndRead() async throws {
    let core = try scriptedCore(
      start: """
        const call = (id, name, payload) => host.callService(id, name, JSON.stringify(payload));
        call(1, "crash-log.read", {});
        call(2, "crash-log.write", { text: "It crashed" });
        call(3, "crash-log.read", {});
        """, receive: Self.replies)
    await running(core)
    let expected = [#"1 {"text":null}"#, "2 {}", #"3 {"text":"It crashed"}"#]
    var seen: [String] = []
    for _ in 0..<200 where seen.count < expected.count {
      seen = await replies(core).components(separatedBy: "; ").filter { !$0.isEmpty }
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(seen == expected)
  }

  @Test func pushAnswersAndAWaitForATokenHoldsNothingUp() async throws {
    var services = PlatformServices.inMemory()
    let notifications = SlowNotifications()
    services.notifications = notifications
    services.pushKeys = FakePushKeys()
    let core = try scriptedCore(
      start: """
        const call = (id, name, payload) => host.callService(id, name, JSON.stringify(payload));
        call(1, "notifications.deviceToken", {});
        call(2, "notifications.readPermission", {});
        call(3, "push-key.read", {});
        call(4, "push-key.ensure", {});
        call(5, "push-key.setRegistration", { enrollmentId: "e", sound: true });
        call(6, "push-key.read", {});
        call(7, "push-key.readExcerpt", { environmentId: "m", threadId: "t" });
        call(8, "push-key.setBadgeCounts", { live: { m: 2 }, listed: ["m"] });
        globalThis.replies = [JSON.stringify(JSON.parse(config).push)];
        """,
      receive: """
        if (message.type === "signal" && message.name === "device-token-changed")
          replies.push("9 changed");
        \(Self.replies)
        """, services: services,
      push: .init(topic: "app", environment: .sandbox))
    await running(core)
    notifications.changes.continuation.yield()
    let expected = [
      #"2 {"granted":true}"#, #"3 {"key":null}"#, #"4 {"enrollmentId":null,"publicKey":"pub"}"#,
      "5 {}", #"6 {"key":{"enrollmentId":"e","publicKey":"pub"}}"#, #"7 {"value":"m t"}"#,
      #"8 {"total":3}"#, "9 changed",
    ]
    var seen: [String] = []
    for _ in 0..<1000 where seen.count < expected.count + 1 {
      seen = await replies(core).components(separatedBy: "; ").filter { !$0.isEmpty }
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(seen.dropLast().map(Self.sortedKeys) == expected)
    let push = try JSONDecoder().decode([String: String].self, from: Data(seen.last!.utf8))
    #expect(push == ["topic": "app", "environment": "sandbox"])
  }

  /// JSONEncoder promises no order of keys.
  private static func sortedKeys(_ reply: String) -> String {
    let parts = reply.split(separator: " ", maxSplits: 1)
    guard parts.count == 2,
      let value = try? JSONSerialization.jsonObject(with: Data(parts[1].utf8)),
      let sorted = try? JSONSerialization.data(withJSONObject: value, options: .sortedKeys)
    else { return reply }
    return "\(parts[0]) \(String(decoding: sorted, as: UTF8.self))"
  }

  @Test func aWaitingCallHoldsNothingUpAndCanBeCancelled() async throws {
    let time = HeldTime()
    var services = PlatformServices.inMemory()
    services.backgroundTime = time
    let core = try scriptedCore(
      start: """
        host.callService(1, "background-stay.hold", "{}");
        host.callService(2, "background-stay.hold", "{}");
        host.callService(3, "storage.get", '{"key":"a"}');
        """,
      receive: """
        \(Self.replies)
        if (message.type === "command") host.cancelService(1);
        """, services: services)
    await running(core)
    await eventually("both hold at once") { time.holding.withLock { $0 } == 2 }
    _ = await replies(core)
    await eventually("only the cancelled one ends") { time.holding.withLock { $0 } == 1 }
    try await Task.sleep(for: .milliseconds(20))
    #expect(await replies(core) == #"1 {"end":"released"}; 3 {"value":null}"#)
  }

  @Test func aCoreThatIsGoneWaitsForNothing() async throws {
    let time = HeldTime()
    var services = PlatformServices.inMemory()
    services.backgroundTime = time
    let core = try scriptedCore(
      start: #"host.callService(1, "background-stay.hold", "{}");"#, services: services)
    await running(core)
    await eventually("the first core holds") { time.holding.withLock { $0 } == 1 }
    await core.restart()
    await eventually("the second core runs") { core.phase == .running }
    // The new core uses the same request id, and its call is not the one that ended.
    await eventually("only the new core holds") { time.holding.withLock { $0 } == 1 }
    try await Task.sleep(for: .milliseconds(20))
    #expect(time.holding.withLock { $0 } == 1)
  }

  @Test func aStoppedCoreThatIsStillBusyCannotStartToWait() async throws {
    let time = HeldTime()
    var services = PlatformServices.inMemory()
    services.backgroundTime = time
    let core = try scriptedCore(
      receive: """
        if (message.type === "command") {
          const end = Date.now() + 300;
          while (Date.now() < end) {}
          host.callService(1, "background-stay.hold", "{}");
        }
        """, services: services)
    await running(core)
    let command = Task { try await core.run(ConnectionRemoveCommand(environmentId: "")) }
    try await Task.sleep(for: .milliseconds(50))
    await core.restart()
    _ = await command.result
    try await Task.sleep(for: .milliseconds(500))
    #expect(time.holding.withLock { $0 } == 0)
  }
}
