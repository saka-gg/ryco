import XCTest

/// The conversation against a real node: what it shows, and how it scrolls.
@MainActor final class ThreadFeedTests: UITestCase {
  func testShowsWorkAndOpensAStep() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Steps", "[steps]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try require(replies(containing: "The tests pass now").firstMatch, "The reply is missing.")

    let work = app.buttons["thread.work"].firstMatch
    try require(work, "The work row is missing.")
    XCTAssertFalse(app.buttons["thread.step"].exists, "The work was open from the start.")
    work.tap()
    let failed = app.buttons.matching(identifier: "thread.step")
      .matching(NSPredicate(format: "label CONTAINS 'exit 1'")).firstMatch
    try require(failed, "The failed command is missing.")
    failed.tap()
    let output = app.staticTexts.matching(NSPredicate(format: "label CONTAINS '1 failing'"))
    try require(output.firstMatch, "The command's output is missing.")
    screenshotInBothAppearances("thread steps")

    // Files the agent names lead to the file.
    app.links.matching(NSPredicate(format: "label CONTAINS 'README.md'")).firstMatch.tap()
    try require(app.staticTexts["Not built yet"], "The file link led nowhere.")
  }

  func testShowsAPlan() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("A plan", "[plan]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let more = app.buttons["Show full plan"]
    try require(more, "The plan is missing.")
    screenshotInBothAppearances("thread plan")
    app.buttons["thread.plan.menu"].tap()
    let save = app.buttons["Save to workspace…"]
    try require(save, "The plan's menu is missing.")
    screenshot("thread plan menu")
    save.tap()
    try require(app.alerts["Save to workspace"], "Saving asked nothing.")
    app.alerts.buttons["Save"].tap()
    try require(app.alerts["Plan saved"], "The plan was not saved.")
    app.alerts.buttons.firstMatch.tap()

    more.tap()
    try require(app.buttons["Show less"], "The plan did not open.")
    app.buttons["thread.plan.implement"].firstMatch.tap()
    try require(sent(containing: "Step 24 of the plan").firstMatch, "The plan did not start.")
  }

  func testSaysThatATurnFailed() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Fails", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try require(replies(containing: node.reply).firstMatch, "The reply is missing.")
    try await node.send("[fail]", to: chat)
    let again = app.buttons["Continue"]
    try require(again, "The failure went unnoticed.")
    screenshotInBothAppearances("thread failed turn")
    again.tap()
    XCTAssertTrue(again.waitForNonExistence(timeout: 20), "The failure stayed after a new turn.")
  }

  func testFollowsAReplyUntilTheReaderScrollsBack() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Streams", "[long 30]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try require(replies(containing: "Part 30.").firstMatch, "The chat did not open at its end.")
    let jump = app.buttons["chat.jump-to-latest"]
    XCTAssertFalse(jump.exists)

    try await node.send("[stream 250]", to: chat)
    try require(app.buttons["chat.floating-status"], "It never said that the agent works.")
    let piece = replies(containing: "piece 30").firstMatch
    try require(piece, "The reply did not stream.")
    XCTAssertFalse(jump.exists, "It stopped following by itself.")
    let end = try XCTUnwrap(textsOnScreen().map(\.frame.maxY).max())
    let status = app.buttons["chat.floating-status"].frame.minY
    XCTAssertLessThanOrEqual(end, status, "The end went under the status.")
    XCTAssertGreaterThan(end, status - 80, "The end ran away.")
    screenshotInBothAppearances("thread streaming")

    // Scrolled back, the reader's place stands still while the reply goes on.
    app.collectionViews["thread.timeline"].swipeDown()
    try require(jump, "There is no way back to the end.")
    try await Task.sleep(for: .seconds(1))
    let before = textsOnScreen()
    XCTAssertFalse(before.isEmpty)
    try await Task.sleep(for: .seconds(3))
    expectSamePlaces(before)
    screenshot("thread scrolled back while streaming")

    jump.tap()
    XCTAssertTrue(jump.waitForNonExistence(timeout: 5), "It does not follow again.")
    try require(
      replies(containing: "End of the stream").firstMatch, "The reply never ended.", within: 60)
    XCTAssertFalse(jump.exists)
  }

  func testReadsBackThroughALongChat() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Long", "[long 240]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try require(replies(containing: "Part 240.").firstMatch, "The chat did not open at its end.")
    screenshot("thread long")

    let list = app.collectionViews["thread.timeline"]
    var oldest = 240
    for _ in 0..<90 where oldest > 1 {
      list.swipeDown(velocity: .fast)
      let first = textsOnScreen().compactMap(\.part).min() ?? oldest
      // Older messages push nothing: each swipe goes back, never forth.
      XCTAssertLessThanOrEqual(first, oldest, "The list jumped.")
      XCTAssertLessThan(oldest - first, 80, "The list jumped to the top.")
      oldest = first
    }
    XCTAssertEqual(oldest, 1, "The oldest message was never reached.")
    screenshot("thread start of a long chat")
    let before = textsOnScreen()
    try await Task.sleep(for: .seconds(2))
    expectSamePlaces(before)

    app.buttons["chat.jump-to-latest"].tap()
    try require(replies(containing: "Part 240.").firstMatch, "The way back to the end is broken.")
  }

  private struct Text {
    let label: String
    let frame: CGRect
    /// The number of a reply of `[long]`.
    var part: Int? {
      label.hasPrefix("Part ") ? Int(label.dropFirst(5).prefix { $0.isNumber }) : nil
    }
  }

  /// What the agent wrote and where it is, all from the same moment.
  private func textsOnScreen() -> [Text] {
    guard let snapshot = try? app.collectionViews["thread.timeline"].snapshot() else { return [] }
    var texts: [Text] = []
    func visit(_ element: any XCUIElementSnapshot) {
      if element.elementType == .textView, element.frame.maxY > 120, element.frame.minY < 800 {
        texts.append(Text(label: element.label, frame: element.frame))
      }
      element.children.forEach(visit)
    }
    visit(snapshot)
    return texts
  }

  private func expectSamePlaces(_ before: [Text]) {
    let after = textsOnScreen()
    for text in before {
      // The last one may have grown.
      let start = text.label.prefix(30)
      let stayed = after.contains {
        $0.label.hasPrefix(start) && abs($0.frame.minY - text.frame.minY) <= 1
      }
      XCTAssertTrue(stayed, "\(start) moved.")
    }
  }
}
