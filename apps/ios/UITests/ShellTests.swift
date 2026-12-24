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
