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

  @Test func aFailureIsNotMistakenForLoading() {
    let store = TopicStore(topic: ConnectionStatusTopic())
    let error = BridgeError(code: "internal", message: "No.")
    #expect(store.status == .loading)
    store.apply(.failed(error))
    #expect(store.status == .failed(error))
    store.coreDidRestart()
    #expect(store.status == .loading)
    let state = ConnectionStatusTopic.State(phase: .ready, online: true)
    store.apply(.snapshot(.init(seq: 0, state: state, lists: .init(machines: []))))
    store.apply(.failed(error))
    #expect(store.status == .showing(state, failure: error))
  }

  /// `machines` in turn: what the core answers to the subscription and each resync.
  private func core(answering answers: String...) throws -> RycoCore {
    try scriptedCore(
      receive: """
        \(Self.machine)
        if (message.type === "command") {
          send("delta", globalThis.topic, { seq: 1, state: { phase: "ready", online: false } });
          send("result", message.id, { value: {} });
        }
        if (message.type !== "subscribe" && message.type !== "resync") return;
        globalThis.topic = message.id;
        const answers = [\(answers.joined(separator: ", "))];
        const answer = answers[globalThis.asked = (globalThis.asked ?? -1) + 1];
        if (answer === undefined) return;
        if (answer.error) send("failed", message.id, answer);
        else send("snapshot", message.id,
          { seq: 0, state: { phase: "ready", online: true }, lists: { machines: answer } });
        """)
  }

  @Test func anUnreadableRowIsNamedAndTheTopicComesBack() async throws {
    let core = try core(
      answering: #"[machine("a", "A"), { ...machine("b", "B"), status: "asleep" }]"#,
      #"[machine("a", "A"), { id: "b" }]"#, #"[machine("a", "A")]"#)
    let store = core.subscribe(to: ConnectionStatusTopic())
    await running(core)
    await eventually("the failure") { store.failure != nil }
    // A case this app does not know, as a newer core might send.
    #expect(store.failure?.detail?.hasPrefix(#"lists.machines["b"].status: "#) == true)
    #expect(store.status == .failed(store.failure!))

    store.retry()
    #expect(store.isRetrying)
    await eventually("the second failure") { !store.isRetrying }
    #expect(store.failure?.detail == #"lists.machines["b"].label: is missing"#)

    // A change in the core asks again by itself.
    _ = try await core.run(ConnectionRemoveCommand(environmentId: ""))
    await eventually("the value") { store.failure == nil }
    #expect(store.lists.machines.rows.map(\.id) == ["a"])
    #expect(store.status == .showing(.init(phase: .ready, online: true), failure: nil))
  }

  @Test func aTopicTheCoreCouldNotReadComesBackWithARetry() async throws {
    let core = try core(
      answering: #"{ error: { code: "internal", message: "No." } }"#, #"[machine("a", "A")]"#)
    let store = core.subscribe(to: ConnectionStatusTopic())
    // Nobody to ask yet, so nothing to wait for either.
    store.retry()
    #expect(!store.isRetrying)
    await running(core)
    await eventually("the failure") { store.failure?.message == "No." }
    store.retry()
    await eventually("the value") { store.lists.machines["a"] != nil }
    #expect(store.failure == nil)
  }

  @Test func aStoppedCoreThatIsStillBusyChangesNothing() async throws {
    let core = try scriptedCore(
      receive: """
        \(Self.machine)
        if (message.type === "command") { globalThis.old = true; send("result", message.id, { value: {} }); }
        if (message.type !== "subscribe") return;
        if (globalThis.old) { const until = host.now() + 600; while (host.now() < until); }
        send("snapshot", message.id, { seq: 0, state: { phase: "ready", online: !globalThis.old },
          lists: { machines: [machine(globalThis.old ? "old" : "new", "")] } });
        """)
    await running(core)
    _ = try await core.run(ConnectionRemoveCommand(environmentId: ""))
    let store = core.subscribe(to: ConnectionStatusTopic())
    try await Task.sleep(for: .milliseconds(50))
    await core.restart()
    await eventually("the new core's value") { store.lists.machines["new"] != nil }
    try await Task.sleep(for: .milliseconds(900))
    #expect(store.lists.machines.rows.map(\.id) == ["new"])
    #expect(store.state?.online == true)
  }

  /// A command as the generator writes one, with a number that may be anything.
  private struct SetVolumeCommand: BridgeCommand {
    typealias Result = EmptyResult
    typealias Failure = NoFailure
    static let name = "test.setVolume"
    let volume: Double
  }

  @Test func aNumberJSONCannotHoldFailsTheCommandAndNotTheApp() async throws {
    let core = try scriptedCore(
      receive: #"if (message.type === "command") send("result", message.id, { value: {} });"#)
    await running(core)
    for volume in [Double.nan, .infinity] {
      await #expect(
        throws: CommandError<NoFailure>.unexpected(message: "Something went wrong. Try again.")
      ) { try await core.run(SetVolumeCommand(volume: volume)) }
    }
    _ = try await core.run(SetVolumeCommand(volume: 0.5))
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

  /// Each core answers a subscription with the standing commands it heard before it.
  @Test func everyCoreHearsTheLastStandingCommandBeforeItShowsAnything() async throws {
    let core = try scriptedCore(
      receive: """
        \(Self.machine)
        if (message.type === "command")
          globalThis.heard = [...(globalThis.heard ?? []), `${message.name}:${message.payload.focused}`];
        if (message.type === "subscribe")
          send("snapshot", message.id, { seq: 1, state: { phase: "ready", online: true },
            lists: { machines: (globalThis.heard ?? []).map((text) => machine(text, "")) } });
        """)
    func heard() async -> [String] {
      let store = core.subscribe(to: ConnectionStatusTopic())
      await eventually("a snapshot") { store.state != nil }
      return store.lists.machines.rows.map(\.id.string)
    }
    core.keep(ChatsSetFocusedCommand(focused: true))
    core.keep(ChatsSetFocusedCommand(focused: false))
    let early = core.subscribe(to: ConnectionStatusTopic())
    await running(core)
    await eventually("the early subscription") { early.state != nil }
    #expect(early.lists.machines.rows.map(\.id) == ["chats.setFocused:false"])

    core.keep(ChatsSetFocusedCommand(focused: true))
    #expect(await heard() == ["chats.setFocused:false", "chats.setFocused:true"])

    await core.restart()
    await eventually("the core runs again") { core.phase == .running }
    #expect(await heard() == ["chats.setFocused:true"])
    #expect(early.lists.machines.rows.map(\.id) == ["chats.setFocused:true"])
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

  @Test func aCoreWithoutFingerprintsDoesNotRunUnlessATestAllowsIt() async throws {
    let core = try scriptedCore(contracts: "{}")
    await core.start()
    let all = BridgeContracts.fingerprints.keys.sorted()
    await eventually("the core is refused") {
      core.phase == .failed(.incompatible(features: all))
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
    let chats = core.subscribe(to: ChatsListTopic())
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
