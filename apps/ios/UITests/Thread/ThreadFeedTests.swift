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
    try require(app.navigationBars["README.md"], "The file link led nowhere.")
  }

  func testOffersToCopyOnlyTheLastReplyOfATurn() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Notes", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    // One on the message that was sent, one on its reply.
    let copies = app.buttons.matching(identifier: "thread.copy")
    try waitUntil(copies.firstMatch, "is not on both messages") { _ in copies.count == 2 }

    try await node.send("[notes 3]", to: chat)
    try require(replies(containing: "Note 2.").firstMatch, "The notes never came.")
    let list = app.collectionViews["thread.timeline"]
    let note = replies(containing: "Note 1.").firstMatch
    /// From one snapshot, as the list moves while the agent works.
    func copiesAfterTheNote() throws -> Int {
      var elements = [try list.snapshot()]
      var copies: [CGFloat] = []
      var noteTop = CGFloat.infinity
      while let element = elements.popLast() {
        elements += element.children
        if element.identifier == "thread.copy" { copies.append(element.frame.minY) }
        if (element.value as? String ?? element.label).contains("Note 1.") {
          noteTop = min(noteTop, element.frame.minY)
        }
      }
      XCTAssertNotEqual(noteTop, .infinity, "The first note is not on the screen.")
      return copies.filter { $0 > noteTop }.count
    }
    // The note is finished, and so is its step: the agent works on without a word.
    for _ in 1...3 {
      XCTAssertEqual(try copiesAfterTheNote(), 0, "A turn that runs offers to copy a note.")
    }
    XCTAssertTrue(app.buttons["composer.stop"].exists, "The turn was over before it was looked at.")
    screenshotInBothAppearances("thread notes while working")

    let final = replies(containing: "All of it is done").firstMatch
    try require(final, "The final reply is missing.")
    XCTAssertTrue(app.buttons["composer.stop"].waitForNonExistence(timeout: 20))
    try waitUntil(final, "cannot be copied") { _ in
      (try? copiesAfterTheNote()) == 1
    }
    screenshotInBothAppearances("thread notes")
    let copy = try XCTUnwrap(copies.allElementsBoundByIndex.last)
    XCTAssertGreaterThan(copy.frame.minY, final.frame.minY, "The button is on another reply.")
    copy.tap()
    try paste(expecting: "All of it is **done**, and the tests pass.")

    // A note is copied by selecting its text: a long press takes the word under it.
    // Under the bar it counts as touchable, and the bar takes the press.
    if note.frame.minY < app.navigationBars.firstMatch.frame.maxY + 20 {
      let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.2))
      start.press(
        forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 130)),
        withVelocity: .default, thenHoldForDuration: 0.2)
    }
    note.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5)).press(forDuration: 1.2)
    let copyItem = app.menuItems["Copy"]
    try require(copyItem, "A note cannot be copied.")
    screenshot("thread note selected")
    copyItem.tap()
    try paste(expecting: "Note")
  }

  func testShortensTheSummaryOfWorkByWholeParts() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Recap", "[recap]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let work = app.buttons["thread.work"].firstMatch
    try require(work, "The work row is missing.")
    // The row reads out all of it, whatever fits.
    XCTAssertTrue(work.label.hasPrefix("Ran 1 command · edited 1 file · read 1 file"), work.label)
    screenshotInBothAppearances("thread work recap")
    // A single step is named by its command.
    try await node.send("[script]", to: chat)
    try require(replies(containing: "The script ran.").firstMatch, "The script never ran.")
    screenshotInBothAppearances("thread work summary")
    app.terminate()
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launch()
    try open(chat: chat)
    try require(work, "The work row is missing at the largest text size.")
    screenshotInBothAppearances("thread work summary largest text")
  }

  /// Pastes into the empty composer, as the runner may not read the pasteboard, and empties it.
  private func paste(expecting text: String) throws {
    let field = app.textViews["composer.text"]
    if !field.isHittable { app.buttons["composer.bubble"].tap() }
    field.tap()
    field.press(forDuration: 1.2)
    let item = app.menuItems["Paste"]
    try require(item, "Nothing can be pasted.")
    item.tap()
    try waitUntil(field, "does not hold “\(text)”") { self.text(of: $0).contains(text) }
    let count = self.text(of: field).count
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: count))
    XCTAssertEqual(self.text(of: field), "")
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
