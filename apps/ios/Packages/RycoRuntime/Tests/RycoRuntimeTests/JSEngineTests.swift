import CryptoKit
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

  /// RFC 8032 (7.1, test 2), RFC 8439 (2.8.2), and an X25519 exchange computed with OpenSSL.
  @Test func cryptoMatchesKnownVectors() async throws {
    let result = try await run(
      """
      const c = host.crypto;
      const alice = bytes("77076d0a7318a57d3c16c17251b26645\
      df4c2f92ebc0992ac177fba51db92c2a".replace(/\\s/g, ""));
      const bob = bytes("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
      const edKey = bytes("3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c");
      const edSig = bytes("92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da\
      085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00".replace(/\\s/g, ""));
      const key = bytes("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f");
      const nonce = bytes("070000004041424344454647");
      const aad = bytes("50515253c0c1c2c3c4c5c6c7");
      const plain = new Uint8Array(host.utf8Encode("Ladies and Gentlemen of the class of '99: \
      If I could offer you only one tip for the future, sunscreen would be it.".replace(/ +/g, " ")));
      const sealed = new Uint8Array(c.chachaSeal(key, nonce, plain, aad));
      const broken = sealed.slice(); broken[0] ^= 1;
      report([
        hex(c.x25519PublicKey(alice)),
        hex(c.x25519SharedSecret(alice, bob)),
        c.x25519PublicKey(new Uint8Array(3)),
        c.ed25519Verify(edSig, new Uint8Array([0x72]), edKey),
        c.ed25519Verify(edSig, new Uint8Array([0x73]), edKey),
        hex(sealed.slice(-16)),
        hex(c.chachaOpen(key, nonce, sealed, aad)) === hex(plain),
        c.chachaOpen(key, nonce, broken, aad),
      ]);
      """)
    let expected: [String] = [
      #""f8a9535a2d2ff605e8e144d54f4ef5c62313a2055dbb21fddd3fd9c299eb015d""#,
      #""ec555394277877e3ef665c2af39d396d8572f112cc8ce2af0972cb6a3989406d""#,
      "null", "true", "false", #""1ae10b594f09e26a7e902ecbd0600691""#, "true", "null",
    ]
    #expect(result == "[\(expected.joined(separator: ","))]")
  }

  @Test func p256SignaturesOfTheDeviceKeyVerify() async throws {
    let signer = InMemoryDeviceKeySigner()
    let message = Data("proof".utf8)
    let signature = try signer.signature(for: message)
    func verify(_ message: Data) -> Bool {
      HostCrypto.p256Verify(signature: signature, message: message, publicKey: signer.publicKey())
    }
    #expect(verify(message))
    #expect(!verify(Data("other".utf8)))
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
