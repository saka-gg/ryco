import XCTest

/// The Hub's screens where there is no Hub: what `HubLiveTests` cannot show.
@MainActor final class HubTests: UITestCase {
  func testAHubThatDoesNotAnswer() throws {
    // Nothing listens there.
    app.launchEnvironment["RYCO_HUB_URL"] = "https://localhost:1"
    app.launchEnvironment["RYCO_HUB_RELYING_PARTY"] = "localhost"
    launchFresh()
    let start = app.buttons["access.sign-in.browser"]
    try require(start, "A build with a Hub offers no sign-in.")
    XCTAssertTrue(app.buttons["access.add-machine"].exists, "There is no way in without the Hub.")
    start.tap()
    let failure = app.descendants(matching: .any)["access.failure"].firstMatch
    try require(failure, "The failed sign-in said nothing.", within: 60)
    XCTAssertTrue(start.waitForExistence(timeout: 5), "It cannot be tried again.")
    screenshotInBothAppearances("sign-in failed")
  }

  func testABuildWithoutAHub() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)

    openLink("connections")
    try require(
      app.descendants(matching: .any)["hub.empty"].firstMatch, "Machines says nothing of the Hub.")
    XCTAssertTrue(app.buttons["machines.row.\(node.environmentID)"].exists)
    screenshotInBothAppearances("machines without a Hub")
    app.buttons["shell.close"].firstMatch.tap()

    app.tabBars.buttons["Settings"].tap()
    app.buttons["settings.account"].tap()
    try require(app.staticTexts["account.title"], "The account did not open.")
    XCTAssertFalse(app.buttons["account.sign-in"].exists, "There is nothing to sign in to.")
    XCTAssertFalse(app.buttons["account.sign-out"].exists)
    screenshotInBothAppearances("account without a Hub")
  }
}
