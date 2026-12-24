import Foundation
@testable import RycoRuntime
import SwiftUI
import Testing
import UIKit

@testable import Ryco

/// A core that is a few lines of JavaScript. `asked` has every subscription and command by name;
/// `answer[name]` is the function a command of that name is answered by, given its payload, `refuse[name]` an
/// error, and `topics[name]` what a subscription is sent first. A test runs more of it with `play`.
@MainActor final class ScriptedCore {
  let core: RycoCore

  init(_ setup: String = "") throws {
    core = RycoCore(
      configuration: Self.configuration(try Self.script(setup)), services: .inMemory())
  }

  static func configuration(_ file: URL) -> CoreConfiguration {
    var configuration = CoreConfiguration(
      script: .file(file), variant: .development, appVersion: "0", deviceLabel: "Test")
    configuration.allowsMissingFingerprints = true
    return configuration
  }

  static func script(_ setup: String = "") throws -> URL {
    let script = """
      const send = (kind, id, body) => globalThis.__rycoHost.send(kind, id, JSON.stringify(body));
      const asked = [];
      const ids = {};
      const sequence = {};
      const topics = {};
      const answer = {};
      const refuse = {};
      const snapshot = (name, value) => {
        sequence[name] = 1;
        send("snapshot", ids[name], { seq: 1, ...value });
      };
      const delta = (name, value) => {
        sequence[name] += 1;
        send("delta", ids[name], { seq: sequence[name], ...value });
      };
      \(setup)
      globalThis.__rycoCore = {
        callbacks: {},
        start() { send("ready", 0, { protocol: 1, epoch: "test", contracts: {} }); },
        receive(json) {
          const message = JSON.parse(json);
          if (message.type === "subscribe") {
            asked.push(message.topic);
            ids[message.topic] = message.id;
            if (topics[message.topic]) snapshot(message.topic, topics[message.topic]);
          } else if (message.type === "command" && message.name === "connection.pair") {
            const value = String(eval(message.payload.link));
            send("result", message.id, { value: { environmentId: value, label: "" } });
          } else if (message.type === "command") {
            asked.push(message.name);
            const give = (value) => send("result", message.id, { value });
            const error = refuse[message.name];
            if (error) send("error", message.id, { error });
            answer[message.name]?.(message.payload, give);
          }
        },
      };
      """
    let file = FileManager.default.temporaryDirectory
      .appending(path: "scripted-core-\(UUID().uuidString).js")
    try script.write(to: file, atomically: true, encoding: .utf8)
    return file
  }

  /// Runs JavaScript in the core and answers with its value.
  @discardableResult func play(_ line: String) async throws -> String {
    try await core.run(ConnectionPairCommand(link: line, label: "")).environmentId
  }

  func count(of name: String) async throws -> Int {
    try #require(Int(try await play("asked.filter((name) => name === '\(name)').length")))
  }
}

/// Waits for something that takes a few turns of the run loop.
@MainActor func eventually(
  _ what: Comment, sourceLocation: SourceLocation = #_sourceLocation, _ condition: () -> Bool
) async throws {
  for _ in 0..<250 {
    if condition() { return }
    try await Task.sleep(for: .milliseconds(20))
  }
  Issue.record(what, sourceLocation: sourceLocation)
}

/// Puts a view on screen until the test lets go of it: without a scene nothing is drawn.
@MainActor final class TestWindow {
  let window: UIWindow

  init(_ view: some View) throws {
    let scene = try #require(UIApplication.shared.connectedScenes.first as? UIWindowScene)
    window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 400, height: 800)
    window.rootViewController = UIHostingController(rootView: view)
    window.isHidden = false
  }

  func close() { window.isHidden = true }

  func first<Found: UIView>(_ type: Found.Type) -> Found? {
    var views: [UIView] = [window]
    while let view = views.popLast() {
      if let found = view as? Found { return found }
      views += view.subviews
    }
    return nil
  }
}
