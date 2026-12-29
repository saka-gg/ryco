import XCTest

/// What the tests of settings pages share: scripts that answer for the core, and reaching rows.
@MainActor class SettingsTestCase: UITestCase {
  /// Answers some topics and commands itself. `answers[topic]` is what a subscription gets,
  /// `commands[name]` runs instead of the core's, may show more,
  /// and answers with what it returns, or fails with the `{ code, message }` it throws.
  static func answering(page: String? = nil, _ script: String) -> String {
    """
    (() => {
      const host = globalThis.__rycoHost;
      const core = globalThis.__rycoCore;
      const { receive } = core;
      const open = {};
      const answers = {};
      const commands = {};
      const show = (name, value) => {
        answers[name] = value;
        const topic = open[name];
        if (!topic) return;
        topic.seq += 1;
        host.send("snapshot", topic.id, JSON.stringify({ seq: topic.seq, ...value }));
      };
      core.receive = (json) => {
        const message = JSON.parse(json);
        const isOurs = message.params?.page === undefined || message.params.page === "\(page ?? "")";
        if (message.type === "subscribe" && answers[message.topic] && isOurs) {
          open[message.topic] = { id: message.id, seq: 0 };
          return show(message.topic, answers[message.topic]);
        }
        const run = commands[message.name];
        if (!run) return receive(json);
        try {
          const value = run(message.payload) ?? {};
          host.send("result", message.id, JSON.stringify({ value }));
        } catch ({ code, message: text }) {
          host.send("error", message.id, JSON.stringify({ error: { code, message: text } }));
        }
      };
      \(script)
    })();
    """
  }

  /// Launch arguments for the largest text iOS has.
  static let largestText = [
    "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
  ]

  func control(_ id: String) -> XCUIElement { app.buttons["settings.\(id)"].firstMatch }

  /// Scrolls the page until the element can be tapped.
  func reach(_ element: XCUIElement, swipes: Int = 24) throws {
    let tabs = app.tabBars.firstMatch
    // Under a sheet the bar exists too.
    let bottom = tabs.exists && tabs.isHittable ? tabs.frame.minY : app.frame.maxY - 40
    for swipe in 0..<swipes {
      if element.exists, element.isHittable, element.frame.maxY < bottom { return }
      if swipe < swipes / 2 { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
    }
    screenshot("failure")
    throw Missing(errorDescription: "\(element) cannot be reached.")
  }

  /// A tap in the middle of a switch's row does nothing.
  func flip(_ element: XCUIElement) {
    let inner = element.switches.firstMatch
    (inner.exists ? inner : element).tap()
  }

  func eventually(_ message: String, _ holds: () throws -> Bool) async throws {
    let end = Date.now.addingTimeInterval(20)
    while Date.now < end {
      if try holds() { return }
      try await Task.sleep(for: .milliseconds(200))
    }
    screenshot("failure")
    throw Missing(errorDescription: message)
  }

  /// The texts the core would send, as its own tests wrote them.
  static func fixture(_ name: String) throws -> String {
    let file = Bundle(for: SettingsTestCase.self).url(forResource: name, withExtension: "snap")
    let found = try XCTUnwrap(file, "\(name) is not in the test bundle.")
    return try String(contentsOf: found, encoding: .utf8)
  }
}
