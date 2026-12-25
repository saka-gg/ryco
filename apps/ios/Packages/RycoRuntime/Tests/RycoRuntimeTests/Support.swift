import Foundation
import Testing

@testable import RycoRuntime

/// Waits for something that arrives over the bridge.
@MainActor func eventually(
  _ what: Comment, within limit: Duration = .seconds(10),
  sourceLocation: SourceLocation = #_sourceLocation, _ condition: () -> Bool
) async {
  let deadline = ContinuousClock.now + limit
  while !condition() {
    guard ContinuousClock.now < deadline else {
      Issue.record(what, sourceLocation: sourceLocation)
      return
    }
    try? await Task.sleep(for: .milliseconds(5))
  }
}

extension CoreConfiguration {
  init(script: CoreScript) {
    self.init(script: script, variant: .development, appVersion: "0", deviceLabel: "Test")
  }
}

/// A core that is a few lines of JavaScript: `receive(message, send)` answers.
/// Without `contracts` it reports no fingerprints and is allowed to.
@MainActor func scriptedCore(
  protocolVersion: Int = 1, contracts: String? = nil, start: String = "", receive: String = "",
  services: PlatformServices = .inMemory(), push: CoreConfiguration.Push? = nil
) throws -> RycoCore {
  let script = """
    const host = globalThis.__rycoHost;
    const send = (kind, id, body) => host.send(kind, id, JSON.stringify(body));
    globalThis.__rycoCore = {
      callbacks: {},
      start(config) {
        \(start)
        send("ready", 0, { protocol: \(protocolVersion), epoch: "test", contracts: \(contracts ?? "{}") });
      },
      receive(json) {
        const message = JSON.parse(json);
        \(receive)
      },
    };
    """
  let file = FileManager.default.temporaryDirectory.appending(path: "core-\(UUID().uuidString).js")
  try script.write(to: file, atomically: true, encoding: .utf8)
  var configuration = CoreConfiguration(script: .file(file))
  configuration.push = push
  configuration.allowsMissingFingerprints = contracts == nil
  return RycoCore(configuration: configuration, services: services)
}

/// The core `packages/mobile-core` builds. `scripts/test-runtime.sh` builds it first.
enum BuiltCore {
  static let url: URL = {
    if let path = ProcessInfo.processInfo.environment["RYCO_CORE_SCRIPT"] {
      return URL(filePath: path)
    }
    var root = URL(filePath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    return root.appending(path: "packages/mobile-core/dist/ryco-core.js")
  }()

  static var exists: Bool { FileManager.default.fileExists(atPath: url.path) }
}
