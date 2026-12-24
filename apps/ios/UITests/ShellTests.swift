import XCTest

/// The gate, the tabs, links and what survives the end of the app.
@MainActor final class ShellTests: UITestCase {
  func testAPairingSurvivesQuittingTheApp() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try require(chatRow(node), "The chats list never showed the chat.", within: 30)

    relaunch()
    try require(chatRow(node), "The pairing was lost with the app.", within: 30)
    XCTAssertFalse(app.textFields["pairing.link"].exists)

    // Not only remembered: connected again.
    chatRow(node).tap()
    let question = "Still paired? \(UUID().uuidString.prefix(8))"
    try await node.send(question)
    let message = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", question))
    try require(message.firstMatch, "The app did not connect again.", within: 30)
  }

  func testTabsSheetsAndLinks() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try require(chatRow(node), "The chats list never showed the chat.", within: 30)
    screenshotInBothAppearances("chats")

    for tab in ["Tasks", "Pull requests", "Usage", "Settings"] {
      app.tabBars.buttons[tab].tap()
      try require(app.navigationBars[tab], "The tab \(tab) did not open.")
      screenshot("tab \(tab)")
    }
    screenshotInBothAppearances("settings")
    app.tabBars.buttons["Chats"].tap()

    openLink("tasks/new")
    try require(app.navigationBars["New Task"], "The sheet did not open.")
    screenshotInBothAppearances("sheet")
    try openUnknownLink()
    app.buttons["shell.close"].tap()

    // A link can also start the app.
    app.terminate()
    openLink("threads/\(node.environmentID)/\(node.threadID)")
    try require(app.navigationBars["First chat"], "The link did not open the chat.")
    screenshotInBothAppearances("thread")

    openLink("settings/about")
    try require(app.navigationBars["About"], "The link did not open About.")
    openLink("pair?pairingUrl=http://127.0.0.1:1/pair%23token=ABC")
    try require(app.navigationBars["Add a machine"], "The pairing link did not open.")
    XCTAssertEqual(
      app.textFields["pairing.link"].value as? String, "http://127.0.0.1:1/pair#token=ABC")
    screenshot("pairing link")

    try openUnknownLink()

    openLink("debug/design")
    try require(app.navigationBars.firstMatch, "The gallery did not open.")
    screenshot("gallery")
  }

  func testALinkWaitsForTheFirstMachine() async throws {
    let node = try ScratchNode()
    launchFresh()
    try require(app.textFields["pairing.link"], "The first run never appeared.")
    screenshotInBothAppearances("first run")

    openLink("settings/about")
    let field = app.textFields["pairing.link"]
    field.tap()
    field.typeText(try await node.pairingLink() + "\n")
    try require(app.navigationBars["About"], "The link was forgotten.", within: 30)
  }

  /// Every topic fails until it is asked again, and the chat once more while it shows messages.
  func testAFailedTopicSaysSoAndCanBeRetried() async throws {
    let node = try ScratchNode()
    let (built, _) = try await URLSession.shared.data(from: node.coreURL)
    let core = FileManager.default.temporaryDirectory.appending(path: "failing-core.js")
    try (Data(Self.failingTopics.utf8) + built).write(to: core)
    app.launchEnvironment["RYCO_CORE_URL"] = core.absoluteString
    launchFresh(pairingLink: try await node.pairingLink())

    let retry = app.buttons["Try again"]
    try require(retry, "The failed gate looked like loading.")
    screenshot("failed gate")
    retry.tap()
    try require(app.tabBars.firstMatch, "The gate did not come back.", within: 30)
    try require(retry, "The failed list looked like loading.")
    screenshot("failed list")
    retry.tap()
    try require(chatRow(node), "The list did not come back.", within: 30)

    chatRow(node).tap()
    let reply = replies(containing: node.reply).firstMatch
    // The header, the messages and the cards are topics of their own.
    for part in ["header", "messages", "cards"] {
      try require(retry.firstMatch, "The failed \(part) looked like loading.")
      retry.firstMatch.tap()
      XCTAssertTrue(app.buttons["Trying again…"].waitForNonExistence(timeout: 20))
    }
    try require(reply, "The chat did not come back.")

    let question = "Fail here \(UUID().uuidString.prefix(8))"
    try await node.send(question)
    try require(retry, "The later failure went unnoticed.")
    XCTAssertTrue(reply.exists, "The failure took the messages off the screen.")
    screenshotInBothAppearances("failure over content")
    retry.tap()
    let message = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", question))
    try require(message.firstMatch, "The chat did not catch up.")
    XCTAssertFalse(retry.exists)
  }

  /// Runs before the core and changes what it sends. Deltas after a failure are kept
  /// back, because one would make the app ask again by itself.
  private static let failingTopics = """
    (() => {
      const host = globalThis.__rycoHost;
      const send = host.send;
      const failed = new Map();
      const fail = (id) => {
        failed.set(id, true);
        send("failed", id, JSON.stringify({ error: { code: "internal", message: "Something went wrong." } }));
      };
      let failedLater = false;
      host.send = (kind, id, body) => {
        if (kind === "snapshot") {
          if (!failed.has(id)) return fail(id);
          failed.set(id, false);
        } else if (kind === "delta") {
          if (failed.get(id)) return;
          if (!failedLater && body.includes("Fail here")) {
            failedLater = true;
            return fail(id);
          }
        }
        send(kind, id, body);
      };
    })();

    """

  private func openUnknownLink() throws {
    openLink("nowhere")
    let alert = app.alerts["Ryco does not know this link"]
    try require(alert, "The unknown link went unnoticed.")
    alert.buttons.firstMatch.tap()
    XCTAssertTrue(alert.waitForNonExistence(timeout: 5))
  }

  /// As from another app; `app.open` would start the app again.
  private func openLink(_ path: String) {
    XCUIDevice.shared.system.open(URL(string: "ryco-native://\(path)")!)
    let confirm = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Open"]
    if confirm.waitForExistence(timeout: 2) { confirm.tap() }
  }
}
