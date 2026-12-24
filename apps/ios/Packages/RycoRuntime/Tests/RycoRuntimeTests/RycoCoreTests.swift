import Foundation
import Testing

@testable import RycoRuntime

@MainActor struct RycoCoreTests {
  private static let machine = """
    const machine = (id, label) => ({ id, label, address: "", status: "connected",
      statusLabel: "Connected", statusDetail: null, needsPairing: false, switchedOff: false,
      role: null });
    """

  private func running(_ core: RycoCore) async {
    await core.start()
    await eventually("the core runs") { core.phase == .running }
  }

  @Test func commandsAnswerWithTheirTypes() async throws {
    let core = try scriptedCore(
      receive: """
        if (message.type !== "command") return;
        if (message.payload.link === "good") {
          send("result", message.id, { value: { environmentId: "e1", label: message.payload.label } });
        } else {
          send("error", message.id, { error: { code: message.payload.link, message: "No." } });
        }
        """)
    await running(core)
    let paired = try await core.run(ConnectionPairCommand(link: "good", label: "Mac"))
    #expect(paired == .init(environmentId: "e1", label: "Mac"))
    await #expect(throws: CommandError<ConnectionPairCommand.Failure>.failed(.refused, message: "No.")) {
      try await core.run(ConnectionPairCommand(link: "refused", label: ""))
    }
    await #expect(throws: CommandError<ConnectionPairCommand.Failure>.unexpected(message: "No.")) {
      try await core.run(ConnectionPairCommand(link: "internal", label: ""))
    }
  }

  @Test func aCommandWaitsForACoreThatIsStarting() async throws {
    let core = try scriptedCore(
      receive: #"if (message.type === "command") send("result", message.id, { value: {} });"#)
    await core.start()
    // Started, and not yet heard from: `ready` needs a turn of the main actor.
    #expect(core.phase == .starting)
    _ = try await core.run(ConnectionRemoveCommand(environmentId: "e1"))
  }

  @Test func aCommandForACoreThatCannotStartFails() async throws {
    let core = try scriptedCore(start: #"throw new Error("no");"#)
    await core.start()
    await #expect(throws: CommandError<NoFailure>.notRunning) {
      try await core.run(ConnectionRemoveCommand(environmentId: "e1"))
    }
  }

  @Test func aCommandCanBeCancelledWhileTheCoreStarts() async throws {
    // Never says `ready`.
    let core = try scriptedCore(start: "return;")
    await core.start()
    let command = Task { try await core.run(ConnectionRemoveCommand(environmentId: "e1")) }
    try await Task.sleep(for: .milliseconds(20))
    command.cancel()
    await #expect(throws: CommandError<NoFailure>.cancelled) { try await command.value }
  }

  @Test func aRestartRevivesASubscriptionThatFailed() {
    let store = TopicStore(topic: ConnectionStatusTopic())
    #expect(store.apply(.failed(BridgeError(code: "internal", message: "No."))))
    #expect(store.failure != nil)
    store.coreDidRestart()
    #expect(store.failure == nil)
  }

  @Test func cancellingTheTaskCancelsTheCommand() async throws {
    let core = try scriptedCore(
      receive: """
        if (message.type === "cancel")
          send("error", message.id, { error: { code: "cancelled", message: "Cancelled." } });
        """)
    await running(core)
    let command = Task { try await core.run(ConnectionRemoveCommand(environmentId: "e1")) }
    try await Task.sleep(for: .milliseconds(20))
    command.cancel()
    await #expect(throws: CommandError<NoFailure>.cancelled) { try await command.value }
  }

  @Test func aMissedDeltaAsksForASnapshot() async throws {
    let core = try scriptedCore(
      receive: """
        \(Self.machine)
        const state = (online) => ({ phase: "ready", online });
        if (message.type === "subscribe") {
          send("snapshot", message.id,
            { seq: 1, state: state(false), lists: { machines: [machine("a", "A")] } });
          send("delta", message.id, { seq: 2,
            lists: { machines: { upsert: [machine("b", "B")], splice: { at: 1, remove: 0, insert: ["b"] } } } });
          // 3 is lost.
          send("delta", message.id, { seq: 4, lists: { machines: { upsert: [machine("a", "lost")] } } });
        } else if (message.type === "resync") {
          send("snapshot", message.id,
            { seq: 9, state: state(true), lists: { machines: [machine("c", "C")] } });
          send("delta", message.id, { seq: 10, lists: { machines: { upsert: [machine("c", "C2")] } } });
        }
        """)
    let store = core.subscribe(to: ConnectionStatusTopic())
    await running(core)
    await eventually("the resynced value") { store.lists.machines["c"]?.label == "C2" }
    #expect(store.state?.online == true)
    #expect(store.lists.machines.rows.map(\.id) == ["c"])
  }

  @Test func aRestartCarriesSubscriptionsOnAndEndsCommands() async throws {
    let core = try scriptedCore(
      receive: """
        \(Self.machine)
        if (message.type === "subscribe")
          send("snapshot", message.id,
            { seq: 1, state: { phase: "ready", online: true }, lists: { machines: [machine("a", "A")] } });
        """)
    await running(core)
    let store = core.subscribe(to: ConnectionStatusTopic())
    await eventually("the first snapshot") { store.lists.machines.rows.count == 1 }
    let row = store.lists.machines.rows[0]
    let command = Task { try await core.run(ConnectionRemoveCommand(environmentId: "e1")) }
    try await Task.sleep(for: .milliseconds(20))
    await core.restart()
    await #expect(throws: CommandError<NoFailure>.notRunning) { try await command.value }
    await eventually("the core runs again") { core.phase == .running }
    // The new core's snapshot has the same number; it is still taken, into the same row.
    #expect(store.lists.machines.rows[0] === row)
    #expect(store.failure == nil)
  }

  @Test func lettingGoOfAStoreEndsItsSubscription() async throws {
    let core = try scriptedCore(
      receive: """
        globalThis.log = [...(globalThis.log ?? []), message.type];
        if (message.type === "command")
          send("error", message.id, { error: { code: "x", message: globalThis.log.join(" ") } });
        """)
    await running(core)
    var store: TopicStore<ConnectionStatusTopic>? = core.subscribe(to: ConnectionStatusTopic())
    #expect(store?.failure == nil)
    store = nil
    try await Task.sleep(for: .milliseconds(20))
    do {
      _ = try await core.run(ConnectionRemoveCommand(environmentId: ""))
      Issue.record("The script answers with an error.")
    } catch {
      #expect(error.message.hasSuffix("subscribe unsubscribe command"))
      // Both signals, which every core hears before anything else.
      #expect(error.message.hasPrefix("signal signal"))
    }
  }

  @Test func aCoreWithAnotherContractDoesNotRun() async throws {
    let core = try scriptedCore(contracts: #"{ "chats": "other" }"#)
    await core.start()
    await eventually("the core is refused") {
      if case .failed(.incompatible(let features)) = core.phase { features.contains("chats") }
      else { false }
    }
  }

  @Test func aCoreThatThrowsWhileStartingFails() async throws {
    let core = try scriptedCore(start: #"throw new Error("no");"#)
    await core.start()
    await eventually("the fault") { core.phase == .failed(.couldNotStart("Error: no")) }
    let missing = RycoCore(
      configuration: .init(script: .file(URL(filePath: "/nowhere.js"))), services: .inMemory())
    await missing.start()
    guard case .failed(.scriptUnavailable) = missing.phase else {
      Issue.record("Expected a missing script, got \(missing.phase).")
      return
    }
  }
}

@MainActor @Suite(.enabled(if: BuiltCore.exists, "Build packages/mobile-core first."))
struct BuiltCoreTests {
  @Test func bootsWithoutMachines() async throws {
    let core = RycoCore(
      configuration: .init(script: .file(BuiltCore.url)), services: .inMemory())
    let status = core.subscribe(to: ConnectionStatusTopic())
    let chats = core.subscribe(
      to: ChatsListTopic(filter: .all, environmentId: nil, projectKey: nil))
    await core.start()
    await eventually("the saved machines are read") { status.state?.phase == .noMachines }
    await eventually("the chats list") { chats.state != nil }
    #expect(core.phase == .running)
    #expect(chats.lists.rows.rows.isEmpty)
    await #expect(throws: CommandError<ConnectionPairCommand.Failure>.self) {
      try await core.run(ConnectionPairCommand(link: "not a link", label: ""))
    }
    do {
      _ = try await core.run(
        ConnectionPairCommand(link: "http://127.0.0.1:9/pair#token=ABCDEFGHJKLM", label: ""))
      Issue.record("Nothing listens there.")
    } catch {
      guard case .failed(.unreachable, _) = error else {
        Issue.record("Expected an unreachable node, got \(error).")
        return
      }
    }
  }
}
