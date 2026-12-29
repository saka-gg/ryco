import XCTest

/// The Usage tab over what `scripts/scratchUsage.ts` gives the node: two subscriptions of a hub
/// and the transcripts of a few days.
@MainActor final class UsageTests: UITestCase {
  func testShowsLimitsUsageAndActivity() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    app.tabBars.buttons["Usage"].tap()

    try require(app.staticTexts["Account 2"], "The limits never came.", within: 60)
    XCTAssertFalse(text(containing: "@example.test").exists, "An account shows its address.")
    XCTAssertTrue(text(containing: "8% left").exists)
    XCTAssertTrue(text(containing: "60% left").exists)
    XCTAssertTrue(text(containing: "Pooled").exists)
    screenshotInBothAppearances("limits")
    app.swipeUp()
    screenshot("limits further down")
    XCTAssertTrue(app.navigationBars["Usage"].exists, "The bar has no title once the large one left.")

    // A tap on the open tab goes back to the top.
    app.tabBars.buttons["Usage"].tap()
    try view("Usage").tap()
    let cost = app.staticTexts["usage.cost"]
    try require(cost, "What the providers recorded never came.", within: 60)
    screenshotInBothAppearances("usage")
    scroll(to: app.otherElements["usage.chart"].firstMatch)
    app.otherElements["usage.chart"].firstMatch.tap()
    try require(app.staticTexts["usage.chart.day"], "The chart does not say what a day has.")
    screenshotInBothAppearances("usage chart")
    let day = app.buttons["Day"]
    scroll(to: day)
    day.tap()
    try waitUntil(day, "is not selected") { $0.isSelected }
    let total = text(containing: "Total tokens")
    XCTAssertTrue(total.waitForExistence(timeout: 5), "The totals are missing.")
    app.swipeUp()
    screenshotInBothAppearances("usage breakdown")

    openLink("usage?tab=activity")
    try require(
      app.descendants(matching: .any)["usage.fact.turns"].firstMatch,
      "The link did not open Activity.", within: 60)
    screenshotInBothAppearances("activity")
    let files = app.buttons["Files"]
    scroll(to: files)
    files.tap()
    try waitUntil(files, "is not selected") { $0.isSelected }
    screenshotInBothAppearances("activity rhythm")
    app.swipeUp()
    app.swipeUp()
    screenshotInBothAppearances("activity further down")

    // The same link again, after another view was chosen.
    app.tabBars.buttons["Usage"].tap()
    try view("Limits").tap()
    try require(text(containing: "8% left"), "The limits did not come back.")
    openLink("usage?tab=activity")
    try waitUntil(try view("Activity"), "was not opened by the same link again") { $0.isSelected }
  }

  func testKeepsTheLimitsOfAMachineThatIsAway() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    app.tabBars.buttons["Usage"].tap()
    try require(text(containing: "8% left"), "The limits never came.", within: 60)

    try await node.setOnline(false)
    addTeardownBlock { try? await node.setOnline(true) }
    let away = text(containing: "Connect this device to load current data.")
    try require(away, "The tab does not say that the machine is away.", within: 60)
    XCTAssertTrue(text(containing: "8% left").exists, "The last limits are gone.")
    screenshotInBothAppearances("usage offline")
    try await node.setOnline(true)
    XCTAssertTrue(away.waitForNonExistence(timeout: 90), "The machine never came back.")
    XCTAssertTrue(text(containing: "8% left").exists)
  }

  func testFitsTheLargestText() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    useLargestText()
    app.tabBars.buttons["Usage"].tap()
    // The accounts are too far down to be there yet.
    try require(text(containing: "Account limits reported"), "The limits never came.", within: 60)
    for page in 1...5 {
      screenshot("limits largest text \(page)")
      app.swipeUp()
    }
    app.tabBars.buttons["Usage"].tap()
    for name in ["Usage", "Activity"] {
      try view(name).tap()
      try await Task.sleep(for: .seconds(3))
      for page in 1...7 {
        screenshot("\(name) largest text \(page)")
        app.swipeUp()
      }
      app.tabBars.buttons["Usage"].tap()
      try await Task.sleep(for: .seconds(1))
    }
  }

  private func view(_ name: String) throws -> XCUIElement {
    let button = app.segmentedControls.firstMatch.buttons[name]
    try require(button, "There is no view \(name).")
    try waitUntil(button, "cannot be tapped") { $0.isHittable }
    return button
  }

  private func text(containing text: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  private func scroll(to element: XCUIElement) {
    for _ in 1...8 where !(element.exists && element.isHittable) { app.swipeUp(velocity: .slow) }
  }
}
