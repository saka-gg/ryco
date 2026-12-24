import Foundation
import Network
import Synchronization
import Testing

@testable import RycoRuntime

/// Runs a script against the host functions; `report(value)` ends the test.
private func run(_ script: String) async throws -> String {
  let host = CoreHost()
  defer { host.stop() }
  let (reports, continuation) = AsyncStream<String>.makeStream()
  let source = """
    const host = globalThis.__rycoHost;
    const report = (value) => host.send("report", 0, JSON.stringify(value));
    const hex = (buffer) => buffer === null ? null
      : [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const bytes = (text) => new Uint8Array(text.match(/../g).map((byte) => parseInt(byte, 16)));
    const callbacks = {};
    globalThis.__rycoCore = { callbacks, start() { \(script) }, receive() {} };
    """
  host.start(
    script: source, sourceURL: URL(filePath: "/test.js"), config: "",
    output: EngineOutput(
      message: { _, _, body in continuation.yield(body) },
      serviceCall: { _ in },
      uncaughtException: { message, _ in continuation.yield("uncaught \(message)") }),
    onFault: { _ in })
  let timeout = Task {
    try await Task.sleep(for: .seconds(10))
    continuation.yield("timed out")
  }
  defer { timeout.cancel() }
  for await report in reports { return report }
  return "cancelled"
}

struct JSEngineTests {
  @Test func aStoppedThreadEnds() async {
    let ended = Mutex(false)
    let thread = JSThread()
    thread.perform {
      Thread.current.threadDictionary["probe"] = Probe { ended.withLock { $0 = true } }
    }
    thread.stop()
    for _ in 0..<200 where !ended.withLock({ $0 }) {
      try? await Task.sleep(for: .milliseconds(10))
    }
    #expect(ended.withLock { $0 })
  }

  /// Lives in a thread's dictionary, which is emptied when the thread ends.
  private final class Probe {
    let onEnd: () -> Void
    init(onEnd: @escaping () -> Void) { self.onEnd = onEnd }
    deinit { onEnd() }
  }

  @Test func textCrossesAsUTF8() async throws {
    let result = try await run(
      """
      const text = "\\uFEFFaé😀";
      const encoded = new Uint8Array(host.utf8Encode(text));
      const padded = new Uint8Array([0x7a, ...encoded, 0x7a]);
      report([
        hex(encoded),
        host.utf8Decode(encoded, true) === text,
        host.utf8Decode(padded.subarray(1, padded.length - 1), false) === text,
        host.utf8Decode(new Uint8Array([0x61, 0xff]), true),
        host.utf8Decode(new Uint8Array([0x61, 0xff]), false),
        host.utf8Decode(new Uint8Array(0), true),
        hex(host.utf8Encode("")),
        host.domainToAscii("bücher.example"),
      ]);
      """)
    #expect(
      result
        == #"["efbbbf61c3a9f09f9880",true,true,null,"a\#u{FFFD}","","","xn--bcher-kva.example"]"#)
  }

  @Test func timersFireInOrderAndCanBeCleared() async throws {
    let result = try await run(
      """
      const fired = [];
      callbacks.timerFired = (id) => { fired.push(id); if (id === 3) report(fired); };
      host.setTimer(3, 60);
      host.setTimer(2, 10);
      host.setTimer(4, 20);
      host.setTimer(1, 0);
      host.clearTimer(4);
      """)
    #expect(result == "[1,2,3]")
  }

  @Test func anUncaughtExceptionIsReported() async throws {
    #expect(try await run(#"throw new TypeError("oops");"#) == "uncaught TypeError: oops")
  }
}

struct HostNetworkTests {
  @Test func socketsCarryHeadersProtocolsAndLargeMessages() async throws {
    let server = try await EchoServer()
    defer { server.stop() }
    let result = try await run(
      """
      const seen = [];
      callbacks.socketOpened = (id, protocol) => {
        seen.push(protocol);
        // Above URLSession's default limit of 1 MB.
        host.socketSend(1, "x".repeat(3 << 20));
        host.socketSend(1, new Uint8Array([1, 2, 3]).subarray(1));
      };
      callbacks.socketSent = () => seen.push("sent");
      callbacks.socketMessage = (id, data) => {
        seen.push(typeof data === "string" ? data.length : hex(data));
        if (typeof data !== "string") host.socketSend(1, "close");
      };
      callbacks.socketClosed = (id, code, reason, clean) =>
        report([seen.filter((item) => item !== "sent"), seen.filter((item) => item === "sent").length, code, clean]);
      host.socketOpen(1, "ws://127.0.0.1:\(server.port)", ["ryco.test"], { "x-proof": "yes" });
      """)
    #expect(result == #"[["ryco.test",3145728,"0203"],3,1000,true]"#)
    #expect(server.proof == "yes")
  }

  @Test func aSocketNobodyAnswersClosesOnceAsAbnormal() async throws {
    let result = try await run(
      """
      callbacks.socketClosed = (id, code, reason, clean) => report([id, code, reason, clean]);
      host.socketOpen(7, "ws://127.0.0.1:9", [], {});
      """)
    #expect(result == #"[7,1006,"",false]"#)
  }

  @Test func aFailedFetchSaysSo() async throws {
    let result = try await run(
      """
      callbacks.fetchFailed = (id, message) => report([id, message.length > 0]);
      host.fetchStart(5, "http://127.0.0.1:9/", "GET", {}, null);
      """)
    #expect(result == "[5,true]")
  }
}

/// A WebSocket server that sends back what it gets and closes on "close".
private final class EchoServer: Sendable {
  private let listener: NWListener
  private let upgrade: Upgrade

  private final class Upgrade: Sendable {
    let proof = Mutex<String?>(nil)
  }

  var port: UInt16 { listener.port?.rawValue ?? 0 }
  var proof: String? { upgrade.proof.withLock { $0 } }

  init() async throws {
    let options = NWProtocolWebSocket.Options()
    options.maximumMessageSize = 64 << 20
    let queue = DispatchQueue(label: "echo")
    let upgrade = Upgrade()
    self.upgrade = upgrade
    // Before the options are used: they are copied into the parameters.
    options.setClientRequestHandler(queue) { protocols, headers in
      let proof = headers.first { $0.name.lowercased() == "x-proof" }?.value
      upgrade.proof.withLock { $0 = proof }
      return .init(status: .accept, subprotocol: protocols.first)
    }
    let parameters = NWParameters.tcp
    parameters.requiredInterfaceType = .loopback
    parameters.defaultProtocolStack.applicationProtocols.insert(options, at: 0)
    listener = try NWListener(using: parameters)
    listener.newConnectionHandler = { connection in
      connection.start(queue: queue)
      Self.echo(connection)
    }
    let (states, continuation) = AsyncStream<NWListener.State>.makeStream()
    listener.stateUpdateHandler = { continuation.yield($0) }
    listener.start(queue: queue)
    for await state in states {
      if case .ready = state { return }
      if case .failed(let error) = state { throw error }
    }
  }

  func stop() { listener.cancel() }

  private static func echo(_ connection: NWConnection) {
    connection.receiveMessage { data, context, _, error in
      guard error == nil, let data, let context else { return }
      if data == Data("close".utf8) {
        let close = NWProtocolWebSocket.Metadata(opcode: .close)
        close.closeCode = .protocolCode(.normalClosure)
        connection.send(
          content: nil, contentContext: .init(identifier: "close", metadata: [close]),
          completion: .idempotent)
        return
      }
      connection.send(
        content: data, contentContext: .init(identifier: "echo", metadata: context.protocolMetadata),
        completion: .idempotent)
      echo(connection)
    }
  }
}
