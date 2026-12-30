import CryptoKit
import Foundation
import Network
import Synchronization
import Testing

@testable import RycoRuntime

/// Runs a script against the host functions; `report(value)` ends the test.
/// `beforeStop` runs while the engine still lives.
private func run(
  _ script: String, reportStack: Bool = false,
  inflater: any RelayPayloadInflater = UnavailableInflater(),
  clock: DeviceClock = DeviceClock(), remoteFrames: RemoteFrames = RemoteFrames(),
  beforeStop: () async -> Void = {}
) async throws -> String {
  let host = CoreHost()
  defer { host.stop() }
  let (reports, continuation) = AsyncStream<String>.makeStream()
  let source = """
    const host = globalThis.__rycoHost;
    const report = (value) => host.send("report", 0, JSON.stringify(value));
    const hex = (buffer) => buffer === null ? null
      : [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const callbacks = {};
    globalThis.__rycoCore = { callbacks, start() { \(script) }, receive() {} };
    """
  host.start(
    script: source, sourceURL: URL(filePath: "/test.js"), config: "",
    output: EngineOutput(
      message: { _, _, body in continuation.yield(body) },
      serviceCall: { _ in },
      serviceCancel: { _ in },
      uncaughtException: { message, stack in
        continuation.yield(reportStack ? stack : "uncaught \(message)")
      }, remoteFrames: remoteFrames),
    inflater: inflater,
    clock: clock,
    onFault: { _ in })
  let timeout = Task {
    try await Task.sleep(for: .seconds(10))
    continuation.yield("timed out")
  }
  defer { timeout.cancel() }
  for await report in reports {
    await beforeStop()
    return report
  }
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

  @Test func picturesReachTheViewThatMadeUpTheirStream() async throws {
    let frames = RemoteFrames()
    let received = Mutex<[String]>([])
    frames.connect("mine") { kind, data in
      received.withLock { $0.append("\(kind.rawValue) \([UInt8](data))") }
    }
    let result = try await run(
      """
      const bytes = new Uint8Array([9, 1, 2, 9]).subarray(1, 3);
      host.showRemoteFrame("mine", "video-key", bytes);
      host.showRemoteFrame("another", "video-key", bytes);
      host.showRemoteFrame("mine", "image", "AwQ=");
      host.showRemoteFrame("mine", "clear", null);
      report("sent");
      """, remoteFrames: frames)
    #expect(result == "\"sent\"")
    #expect(received.withLock { $0 } == ["video-key [1, 2]", "image [3, 4]", "clear []"])
    frames.disconnect("mine")
    frames.show("mine", "image") {
      Issue.record("Nobody wants this picture.")
      return nil
    }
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

  @Test func timersCountTheTimeTheDeviceSlept() async throws {
    let sleep = SleepingInflater()
    let clock = DeviceClock(now: { sleep.slept.withLock { $0 } }, awake: { 0 })
    let result = try await run(
      """
      const fired = [];
      callbacks.timerFired = (id) => { fired.push(id); if (id !== 1) report(fired); };
      callbacks.fetchFailed = () => {};
      host.setTimer(1, 3_000_000);
      host.setTimer(2, 3_600_000);
      host.setTimer(3, 7_200_000);
      // The device sleeps, and an answer is the first to arrive.
      callbacks.inflated = () => host.fetchStart(4, "http://127.0.0.1:1/", "GET", {}, null);
      host.inflateStart(4, new Uint8Array(1), 1);
      """, inflater: sleep, clock: clock)
    #expect(result == "[1,2]")
  }

  @Test func payloadsAreInflatedOffTheThread() async throws {
    let result = try await run(
      """
      const seen = [];
      const note = (entry) => { seen.push(entry); if (seen.length === 2) report(seen.sort()); };
      callbacks.inflated = (id, output) => note([id, hex(output)]);
      callbacks.inflateFailed = (id, message) => note([id, message]);
      host.inflateStart(1, new Uint8Array([9, 1, 2, 9]).subarray(1, 3), 4);
      host.inflateStart(2, new Uint8Array([1, 2, 3]), 2);
      """, inflater: DoublingInflater())
    #expect(result == #"[[1,"01020102"],[2,"Too much."]]"#)
  }

  /// The device sleeps for an hour meanwhile.
  private final class SleepingInflater: RelayPayloadInflater {
    let slept = Mutex<TimeInterval>(0)

    func inflateRaw(_ body: Data, maxOutputBytes: Int) async throws -> Data {
      slept.withLock { $0 += 3_600 }
      return body
    }
  }

  /// Answers the body twice over.
  private struct DoublingInflater: RelayPayloadInflater {
    struct Failure: LocalizedError {
      let errorDescription: String? = "Too much."
    }

    func inflateRaw(_ body: Data, maxOutputBytes: Int) async throws -> Data {
      guard body.count * 2 <= maxOutputBytes else { throw Failure() }
      return body + body
    }
  }

  @Test func anUncaughtExceptionIsReported() async throws {
    #expect(try await run(#"throw new TypeError("oops");"#) == "uncaught TypeError: oops")
  }

  @Test func anUnhandledRejectionIsReportedWithItsStack() async throws {
    let reported = try await run(
      """
      Promise.reject(new Error("handled")).catch(() => {});
      (async function lose() { throw new TypeError("lost"); })();
      """)
    #expect(reported == "uncaught Unhandled rejection: TypeError: lost")
    let stack = try await run(
      #"(async function lose() { throw new TypeError("lost"); })();"#, reportStack: true)
    #expect(stack.contains("lose@"))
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

  /// What the system had not sent yet when it got a close used to be lost now and then.
  @Test func aCloseWaitsForWhatIsQueued() async throws {
    // One large message is cut off even when its sending was reported as done.
    for (count, size) in Array(repeating: (50, 20_000), count: 10)
      + Array(repeating: (1, 4 << 20), count: 10)
    {
      let server = try await SinkServer()
      defer { server.stop() }
      let result = try await run(
        """
        callbacks.socketSent = () => {};
        callbacks.socketOpened = () => {
          for (let i = 0; i < \(count); i++) host.socketSend(1, "m".repeat(\(size)));
          host.socketClose(1, 4002, "done");
          host.socketSend(1, "too late");
        };
        callbacks.socketClosed = (id, code, reason, clean) => report([code, reason, clean]);
        host.socketOpen(1, "ws://127.0.0.1:\(server.port)", [], {});
        """, beforeStop: { await server.closed() })
      #expect(result == #"[4002,"done",true]"#)
      #expect(server.received == count)
      #expect(server.closeCode == 4002)
    }
  }

  /// The system sends no close frame at all for a reason of one byte.
  @Test func aCloseReachesThePeerWhateverItsReason() async throws {
    for reason in ["", "x", "ok"] {
      let server = try await SinkServer()
      defer { server.stop() }
      let result = try await run(
        """
        callbacks.socketOpened = () => host.socketClose(1, 4002, "\(reason)");
        callbacks.socketClosed = (id, code, reason, clean) => report([code, reason, clean]);
        host.socketOpen(1, "ws://127.0.0.1:\(server.port)", [], {});
        """, beforeStop: { await server.closed() })
      #expect(result == #"[4002,"\#(reason)",true]"#)
      #expect(server.closeCode == 4002)
    }
  }

  /// The peer never reads, so the queue cannot drain; the close must not claim that it did.
  @Test func aCloseThatLosesMessagesIsNotClean() async throws {
    let server = try await SinkServer(reads: false)
    defer { server.stop() }
    let result = try await run(
      """
      callbacks.socketSent = () => {};
      callbacks.socketOpened = () => {
        for (let i = 0; i < 10; i++) host.socketSend(1, "m".repeat(4 << 20));
        host.socketClose(1, 4002, "done");
      };
      callbacks.socketClosed = (id, code, reason, clean) => report([code, reason, clean]);
      host.socketOpen(1, "ws://127.0.0.1:\(server.port)", [], {});
      """)
    #expect(result == #"[1006,"",false]"#)
  }

  @Test func urlsArriveAsJavaScriptWroteThem() async throws {
    let server = try await RequestLineServer()
    defer { server.stop() }
    for path in ["/p?q=a%20b|c", "/a%20b/[id].tsx?x[]=1^2`{}", "/%zz%7c?x='", "/plain"] {
      _ = try await run(
        """
        callbacks.fetchCompleted = callbacks.fetchFailed = () => report("done");
        host.fetchStart(1, "http://127.0.0.1:\(server.port)\(path)", "GET", {}, null);
        """)
      #expect(server.lastTarget == path)
      _ = try await run(
        """
        callbacks.socketClosed = () => report("done");
        host.socketOpen(1, "ws://127.0.0.1:\(server.port)/ws\(path)", [], {});
        """)
      #expect(server.lastTarget == "/ws\(path)")
    }
  }

  @Test func aSocketNobodyAnswersClosesOnceAsAbnormal() async throws {
    let result = try await run(
      """
      callbacks.socketClosed = (id, code, reason, clean) => report([id, code, reason, clean]);
      host.socketOpen(7, "ws://127.0.0.1:9", [], {});
      """)
    #expect(result == #"[7,1006,"",false]"#)
  }

  @Test(arguments: [301, 302, 307, 308]) func aFetchDoesNotLeaveItsOrigin(status: Int) async throws {
    let other = try await RequestLineServer()
    let server = try await RequestLineServer(
      answer: "HTTP/1.1 \(status) Moved\r\nLocation: http://127.0.0.1:\(other.port)/taken")
    defer {
      server.stop()
      other.stop()
    }
    let result = try await run(
      """
      callbacks.fetchCompleted = () => report("completed");
      callbacks.fetchFailed = (id, message) => report([id, message]);
      const headers = { Authorization: "Bearer t", DPoP: "proof" };
      host.fetchStart(5, "http://127.0.0.1:\(server.port)/", "POST", headers, null);
      """)
    #expect(result == #"[5,"The server redirected to another address."]"#)
    #expect(other.lastTarget == nil)
  }

  @Test func aFetchFollowsARedirectInsideItsOrigin() async throws {
    let server = try await RequestLineServer(
      answer: "HTTP/1.1 307 Moved\r\nLocation: /next", thenNoContent: true)
    defer { server.stop() }
    let result = try await run(
      """
      callbacks.fetchCompleted = (id, status) => report([id, status]);
      callbacks.fetchFailed = (id, message) => report([id, message]);
      host.fetchStart(5, "http://127.0.0.1:\(server.port)/", "GET", {}, null);
      """)
    #expect(result == "[5,204]")
    #expect(server.lastTarget == "/next")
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

/// Starts a listener on a free local port.
private func start(_ listener: NWListener, on queue: DispatchQueue) async throws {
  let (states, continuation) = AsyncStream<NWListener.State>.makeStream()
  listener.stateUpdateHandler = { continuation.yield($0) }
  listener.start(queue: queue)
  for await state in states {
    if case .ready = state { return }
    if case .failed(let error) = state { throw error }
  }
}

private func loopback() -> NWParameters {
  let parameters = NWParameters.tcp
  parameters.requiredInterfaceType = .loopback
  return parameters
}

/// An HTTP server that keeps the target of the last request line as it arrived.
private final class RequestLineServer: Sendable {
  private let listener: NWListener
  private let target: Target

  private final class Target: Sendable {
    let last = Mutex<String?>(nil)
  }

  var port: UInt16 { listener.port?.rawValue ?? 0 }
  var lastTarget: String? { target.last.withLock { $0 } }

  /// - Parameter thenNoContent: the answer is only the first request's.
  init(
    answer: String = "HTTP/1.1 204 No Content", thenNoContent: Bool = false
  ) async throws {
    let queue = DispatchQueue(label: "request-line")
    let target = Target()
    self.target = target
    listener = try NWListener(using: loopback())
    listener.newConnectionHandler = { connection in
      connection.start(queue: queue)
      connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 16) { data, _, _, _ in
        let line = String(decoding: data ?? Data(), as: UTF8.self).prefix { $0 != "\r\n" }
        let isFirst = target.last.withLock {
          defer { $0 = line.split(separator: " ").dropFirst().first.map(String.init) }
          return $0 == nil
        }
        let head = isFirst || !thenNoContent ? answer : "HTTP/1.1 204 No Content"
        connection.send(
          content: Data("\(head)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8),
          isComplete: true, completion: .contentProcessed { _ in connection.cancel() })
      }
    }
    try await start(listener, on: queue)
  }

  func stop() { listener.cancel() }
}

/// A WebSocket server down to the bytes: it counts the messages that arrive and
/// keeps the close code. Network.framework's own drops unread messages at a close.
private final class SinkServer: Sendable {
  private let listener: NWListener
  private let state: State

  private final class State: Sendable {
    let received = Mutex(0)
    /// 0 when the connection ended without a close frame.
    let closeCode = Mutex<Int?>(nil)
  }

  var port: UInt16 { listener.port?.rawValue ?? 0 }
  var received: Int { state.received.withLock { $0 } }
  var closeCode: Int? { state.closeCode.withLock { $0 } }

  /// `reads: false` accepts the connection and never reads from it again.
  init(reads: Bool = true) async throws {
    let queue = DispatchQueue(label: "sink")
    let state = State()
    self.state = state
    listener = try NWListener(using: loopback())
    listener.newConnectionHandler = { connection in
      connection.start(queue: queue)
      connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 16) { data, _, _, _ in
        let request = String(decoding: data ?? Data(), as: UTF8.self)
        let key = request.components(separatedBy: "\r\n")
          .first { $0.lowercased().hasPrefix("sec-websocket-key: ") }?.dropFirst(19) ?? ""
        let accept = Data(
          Insecure.SHA1.hash(data: Data("\(key)258EAFA5-E914-47DA-95CA-C5AB0DC85B11".utf8)))
        let answer = """
          HTTP/1.1 101 Switching Protocols\r
          Upgrade: websocket\r
          Connection: Upgrade\r
          Sec-WebSocket-Accept: \(accept.base64EncodedString())\r
          \r

          """
        connection.send(content: Data(answer.utf8), completion: .idempotent)
        if reads { Self.read(connection, state, Data()) }
      }
    }
    try await start(listener, on: queue)
  }

  func stop() { listener.cancel() }

  func closed() async {
    for _ in 0..<1000 where closeCode == nil { try? await Task.sleep(for: .milliseconds(5)) }
  }

  private static func read(_ connection: NWConnection, _ state: State, _ unparsed: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { data, _, ended, error in
      var rest = [UInt8](unparsed + (data ?? Data()))[...]
      while let frame = takeFrame(&rest) {
        if frame.opcode == 9 {
          connection.send(content: Data([0x8a, UInt8(frame.payload.count)] + frame.payload), completion: .idempotent)
        } else if frame.opcode == 8 {
          let code = frame.payload.prefix(2).reduce(0) { $0 << 8 | Int($1) }
          state.closeCode.withLock { $0 = code }
        } else {
          state.received.withLock { $0 += 1 }
        }
      }
      if ended || error != nil {
        state.closeCode.withLock { $0 = $0 ?? 0 }
        connection.cancel()
      } else {
        read(connection, state, Data(rest))
      }
    }
  }

  /// The next whole frame of a client, which are all masked.
  private static func takeFrame(
    _ bytes: inout ArraySlice<UInt8>
  ) -> (opcode: UInt8, payload: [UInt8])? {
    let start = bytes.startIndex
    guard bytes.count >= 2 else { return nil }
    let short = Int(bytes[start + 1] & 0x7f)
    let extended = short == 126 ? 2 : short == 127 ? 8 : 0
    guard bytes.count >= 6 + extended else { return nil }
    let mask = start + 2 + extended
    let length =
      extended == 0 ? short : bytes[(start + 2)..<mask].reduce(0) { $0 << 8 | Int($1) }
    guard bytes.count >= 6 + extended + length else { return nil }
    let payload = bytes[(mask + 4)..<(mask + 4 + length)]
    let opcode = bytes[start] & 0x0f
    defer { bytes = bytes[(mask + 4 + length)...] }
    // Only the payload of a close or a ping is looked at.
    guard opcode >= 8 else { return (opcode, []) }
    return (opcode, payload.enumerated().map { $1 ^ bytes[mask + $0 % 4] })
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
    let parameters = loopback()
    parameters.defaultProtocolStack.applicationProtocols.insert(options, at: 0)
    listener = try NWListener(using: parameters)
    listener.newConnectionHandler = { connection in
      connection.start(queue: queue)
      Self.echo(connection)
    }
    try await start(listener, on: queue)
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
