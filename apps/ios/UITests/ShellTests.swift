import XCTest

/// The gate, the tabs, links and what survives the end of the app.
@MainActor final class ShellTests: UITestCase {
  func testAPairingSurvivesQuittingTheApp() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)

    relaunch()
    try showChatRow(node, "The pairing was lost with the app.")
    XCTAssertFalse(app.buttons["access.add-machine"].exists)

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
    try showChatRow(node)
    screenshotInBothAppearances("chats")

    for tab in ["Tasks", "Pull requests", "Usage", "Settings"] {
      app.tabBars.buttons[tab].tap()
      // Tasks shows its title in the list until that scrolls, as Chats does.
      let title = tab == "Tasks" ? app.staticTexts[tab] : app.navigationBars[tab]
      try require(title, "The tab \(tab) did not open.")
      screenshot("tab \(tab)")
    }
    screenshotInBothAppearances("settings")
    app.tabBars.buttons["Chats"].tap()

    openLink("tasks/new")
    try require(app.navigationBars["New Task"], "The sheet did not open.")
    screenshotInBothAppearances("sheet")
    XCTAssertFalse(
      try showsBlue(app.buttons["shell.close"]), "The close button has the system's color.")
    try openUnknownLink()
    app.buttons["shell.close"].tap()

    // A link can also start the app.
    app.terminate()
    openLink("threads/\(node.environmentID)/\(node.threadID)")
    try require(app.navigationBars["First chat"], "The link did not open the chat.")
    screenshotInBothAppearances("thread")

    // The link started it in the simulator's language.
    relaunch()
    try require(app.tabBars.firstMatch, "The app did not start again.", within: 30)
    openLink("settings/about")
    try require(app.navigationBars["About"], "The link did not open About.")
    openLink("pair?pairingUrl=http://127.0.0.1:1/pair%23token=ABC")
    try require(app.navigationBars["Add a machine"], "The pairing link did not open.")
    XCTAssertEqual(app.staticTexts["pairing.host"].label, "127.0.0.1:1")
    screenshot("pairing link")

    try openUnknownLink()

    openLink("debug/design")
    try require(app.navigationBars.firstMatch, "The gallery did not open.")
    screenshot("gallery")
  }

  func testALinkWaitsForTheFirstMachine() async throws {
    let node = try ScratchNode()
    launchFresh()
    try require(app.buttons["access.add-machine"], "The first run never appeared.")

    openLink("settings/about")
    let field = try addMachine()
    field.tap()
    field.typeText(try await node.pairingLink() + "\n")
    try require(app.navigationBars["About"], "The link was forgotten.", within: 30)
  }

  /// Every topic fails until it is asked again, and the chat once more while it shows messages.
  func testAFailedTopicSaysSoAndCanBeRetried() async throws {
    let node = try ScratchNode()
    try await changeCore(of: node, with: Self.failingTopics)
    launchFresh(pairingLink: try await node.pairingLink())

    let retry = app.buttons["Try again"]
    try require(retry, "The failed gate looked like loading.")
    screenshot("failed gate")
    retry.tap()
    try require(app.tabBars.firstMatch, "The gate did not come back.", within: 30)
    try require(retry, "The failed list looked like loading.")
    screenshot("failed list")
    retry.tap()
    try showChatRow(node, "The list did not come back.")

    chatRow(node).tap()
    let reply = replies(containing: node.reply).firstMatch
    // Whether it may be shown, the header, the messages and the cards are topics of their own.
    for part in ["privacy", "header", "messages", "cards"] {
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

  /// Changes what it sends. Deltas after a failure are kept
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
}
