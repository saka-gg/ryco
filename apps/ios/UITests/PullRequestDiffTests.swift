import XCTest

/// Reading and reviewing the changes of a pull request. Every test that changes something has a pull
/// request of its own, as in `PullRequestsTests`.
@MainActor final class PullRequestDiffTests: ForgeTestCase {
  func testReadsTheFilesAndMarksThemViewed() async throws {
    try await openList()
    try open(58)
    chip("Files").tap()
    let progress = element("pullrequest.progress")
    try waitUntil(progress, "does not count the files", within: 40) {
      $0.exists && $0.label.contains("0 of 4")
    }
    screenshotInBothAppearances("files")

    // From its row, and back again.
    let first = viewed("src/prices/read.ts")
    try reach(first)
    first.tap()
    try waitUntil(progress, "did not count the first one") { $0.label.contains("1 of 4") }
    first.tap()
    try waitUntil(progress, "still counts it") { $0.label.contains("0 of 4") }

    // Refused, the mark goes away again and says so.
    try await node.setForge("viewed", .refused)
    first.tap()
    try waitUntil(element("pullrequest.message"), "does not say what went wrong", within: 30) {
      $0.exists && $0.label.contains("server is busy")
    }
    try waitUntil(progress, "counts what the host refused") { $0.label.contains("0 of 4") }
    screenshotInBothAppearances("mark refused")
    try await node.setForge("viewed", nil)

    app.buttons["pullrequest.files.review"].tap()
    let advance = app.buttons["pullrequest.file.advance"]
    try showsFile("src/prices/legacyRounding.ts")
    screenshot("diff deleted")
    advance.tap()
    try showsFile("src/prices/read.ts")
    try require(line(containing: "voucherOf"), "The lines are missing.")
    screenshotInBothAppearances("diff")
    advance.tap()
    try showsFile("src/receipts/receipt.ts")
    XCTAssertTrue(header.label.contains("Renamed"), header.label)
    screenshot("diff renamed")
    advance.tap()
    // What needs no reading comes last.
    try showsFile("assets/receipt.png")
    try require(app.staticTexts["Binary file"], "A binary file does not say what it is.")
    screenshot("diff binary")
    advance.tap()
    try waitUntil(progress, "does not count all of them", within: 20) {
      $0.exists && $0.label.contains("4 of 4")
    }
    screenshotInBothAppearances("files viewed")
  }

  /// The changes somebody kept can be read without the machine, also after a new start.
  func testReadsKeptChangesWhileTheMachineIsAway() async throws {
    try await openList()
    try open(58)
    try showFiles()
    let offer = app.buttons["pullrequest.offline.action"]
    try reach(offer)
    screenshotInBothAppearances("offline offer")
    offer.tap()
    try require(app.buttons["pullrequest.offline.saved.action"], "The changes were not kept.", within: 30)
    screenshotInBothAppearances("offline saved")

    try await setForgeOnline(false)
    try waitUntil(app.buttons["pullrequest.approve"], "can still be tapped", within: 60) {
      !$0.exists || !$0.isEnabled
    }
    relaunch()
    app.tabBars.buttons["Settings"].tap()
    let storage = app.buttons["settings.storage"]
    try reach(storage)
    storage.tap()
    let kept = app.descendants(matching: .any).matching(
      NSPredicate(format: "label BEGINSWITH 'Pull requests saved for offline'")
    ).firstMatch
    try reach(kept)
    screenshotInBothAppearances("storage counts the kept one")
    back()
    app.tabBars.buttons["Pull requests"].tap()
    let kept58 = app.buttons["pullrequests.kept.58"]
    try require(kept58, "The list does not lead to the kept one.", within: 60)
    screenshotInBothAppearances("offline list")
    kept58.tap()
    try require(element("pullrequest.offline.saved"), "Nothing says that this is the kept copy.", within: 60)
    XCTAssertFalse(app.buttons["pullrequest.approve"].isEnabled, "It can be approved.")
    screenshotInBothAppearances("offline files")
    try openFile("src/prices/read.ts")
    try require(line(containing: "voucherOf"), "The kept lines are missing.")
    screenshotInBothAppearances("offline diff")
    back()

    try await setForgeOnline(true)
    let remove = app.buttons["pullrequest.offline.saved.action"]
    try waitUntil(remove, "is not offered again", within: 90) { $0.exists && $0.isEnabled }
    try reach(remove)
    remove.tap()
    try require(offer, "The changes were not removed.", within: 30)
  }

  func testReadsOneCommit() async throws {
    try await openList()
    try open(58)
    chip("Commits").tap()
    let commit = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'pullrequest.commit.' AND label CONTAINS 'receipt'")
    ).firstMatch
    try reach(commit)
    screenshotInBothAppearances("commits")
    commit.tap()
    try require(element("pullrequest.commit"), "The commit did not open.")
    let file = app.buttons["pullrequest.file.src/receipts/receipt.ts"]
    try require(file, "The commit's file is missing.", within: 30)
    XCTAssertFalse(app.buttons["pullrequest.file.src/prices/read.ts"].exists, "Another commit's.")
    screenshotInBothAppearances("commit")
    file.tap()
    try showsFile("src/receipts/receipt.ts")
    try require(lines, "The commit's lines are missing.")
    screenshot("commit diff")
    back()
    app.buttons["pullrequest.commit.all"].tap()
    try require(app.buttons["pullrequest.file.src/prices/read.ts"], "The rest did not come back.")
  }

  func testReadsALargeOne() async throws {
    try await openList()
    try open(61)
    chip("Files").tap()
    let file = app.buttons["pullrequest.file.src/prices/table.ts"]
    try reach(file)
    file.tap()
    // Not by its lines: a query asks a table for every one it has, which takes seconds here.
    try showsFile("src/prices/table.ts")
    try await Task.sleep(for: .seconds(1))
    let window = app.windows.firstMatch
    let options = XCTMeasureOptions()
    options.iterationCount = 3
    measure(metrics: [XCTOSSignpostMetric.scrollingAndDecelerationMetric], options: options) {
      for _ in 1...4 { window.swipeUp(velocity: .fast) }
      for _ in 1...2 { window.swipeDown(velocity: .fast) }
    }
    screenshotInBothAppearances("diff large")
  }

  func testSaysWhyTheFilesCannotBeRead() async throws {
    try await openList()
    try await node.setForge("diff", .refused)
    try open(51)
    chip("Files").tap()
    let file = app.buttons["pullrequest.file.src/invoices/filter.ts"]
    try reach(file)
    file.tap()
    let message = element("diff.message")
    try require(message, "Nothing says why there are no lines.", within: 40)
    screenshotInBothAppearances("diff refused")
    try await node.setForge("diff", nil)
    message.buttons.firstMatch.tap()
    try require(lines, "It did not try again.", within: 40)
  }

  private static let basket = "src/basket/store.ts"

  func testCommentsOnLines() async throws {
    try await openList()
    try open(59)
    try openFile(Self.basket)
    try reachLine(26)
    // The first one is resolved, and folded.
    let reply = app.buttons["pullrequest.thread.reply"].firstMatch
    try reachInLines(reply)
    screenshotInBothAppearances("comments")

    // A reply, and the end of the thread.
    reply.tap()
    let answer = "A week it is \(UUID().uuidString.prefix(6))"
    try write(answer)
    try require(said(answer), "The reply is not under the line.", within: 40)
    try reachInLines(app.buttons["pullrequest.thread.resolve"].firstMatch)
    let resolve = app.buttons["pullrequest.thread.resolve"].firstMatch
    try waitUntil(resolve, "is not offered again", within: 40) { $0.isEnabled }
    resolve.tap()
    try waitUntil(resolve, "does not offer the way back", within: 40) {
      $0.isEnabled && $0.label != "Resolve"
    }
    screenshotInBothAppearances("thread resolved")

    // Two lines picked, and a comment on them that stays on the phone.
    let next = app.buttons["pullrequest.file.comments"]
    XCTAssertEqual(next.label.prefix(1), "3", next.label)
    try pick(22)
    XCTAssertEqual(app.staticTexts["diff.selection"].label, "Line 22")
    try pick(24)
    XCTAssertEqual(app.staticTexts["diff.selection"].label, "Lines 22–24")
    screenshotInBothAppearances("lines picked")
    app.buttons["diff.comment"].tap()
    try require(element("diff.quote"), "The form does not show the lines.")
    let first = "Seven days or one week? \(UUID().uuidString.prefix(6))"
    element("pullrequest.sheet.text").typeText(first)
    screenshotInBothAppearances("line comment")
    app.buttons["pullrequest.sheet.submit"].tap()
    try require(draft(first), "The comment is not under its lines.")
    XCTAssertFalse(app.staticTexts["diff.selection"].exists, "The lines are still picked.")
    let review = app.buttons["pullrequest.file.review"]
    try require(review, "The review is not offered.")
    XCTAssertTrue(review.label.contains("1"), review.label)
    screenshotInBothAppearances("draft")

    // It is still there on the way back, and after the app was closed.
    back()
    let row = app.buttons["pullrequest.file.\(Self.basket)"]
    try waitUntil(row, "does not say that there is a comment") {
      $0.exists && $0.label.contains("1 in your review")
    }
    screenshot("files with comments")
    relaunch()
    app.tabBars.buttons["Pull requests"].tap()
    try require(self.row(59), "The list did not come back.", within: 60)
    try open(59)
    try openFile(Self.basket)
    try reachLine(24)
    try require(draft(first), "The comment did not survive the start.", within: 40)

    // Changed, and thrown away after a question.
    draft(first).tap()
    let text = element("pullrequest.sheet.text")
    try require(text, "The comment did not open.")
    text.typeText(" Please.")
    app.buttons["pullrequest.sheet.submit"].tap()
    try require(draft("Please."), "The change is missing.")
    draft("Please.").tap()
    let delete = app.buttons["pullrequest.sheet.discard"]
    try require(delete, "The comment cannot be deleted.")
    delete.tap()
    try require(app.alerts.firstMatch, "Deleting did not ask.")
    screenshot("delete comment")
    app.alerts.firstMatch.buttons["Delete comment"].tap()
    try waitUntil(draft("Please."), "is still there") { !$0.exists }
    XCTAssertFalse(review.exists, "An empty review is offered.")
  }

  func testSendsAReviewAfterAsking() async throws {
    try await openList()
    try open(60)
    try openFile(Self.basket)
    try pick(22)
    app.buttons["diff.comment"].tap()
    let comment = "Name the carrier \(UUID().uuidString.prefix(6))"
    try write(comment)
    try require(draft(comment), "The comment is not under its line.")

    app.buttons["pullrequest.file.review"].tap()
    let text = element("pullrequest.sheet.text")
    try require(text, "The review did not open.")
    let submit = app.buttons["pullrequest.sheet.submit"]
    try waitUntil(submit, "is not enabled") { $0.isEnabled }
    try await node.setForge("review", .refused)
    let alert = app.alerts.firstMatch
    submit.tap()
    try require(alert, "Sending did not ask first.")
    screenshotInBothAppearances("send review")
    alert.buttons["Cancel"].tap()
    try waitUntil(alert, "did not close") { !$0.exists }
    XCTAssertFalse(element("pullrequest.sheet.error").exists, "Cancel sent it.")

    submit.tap()
    try require(alert, "Sending did not ask again.")
    alert.buttons["Send"].tap()
    try require(
      element("pullrequest.sheet.error"), "Nothing says that it was refused.", within: 40)
    screenshot("review refused")
    app.navigationBars.buttons["Cancel"].tap()
    try waitUntil(text, "did not close") { !$0.exists }
    try require(draft(comment), "The refused comment is gone.")

    try await node.setForge("review", nil)
    app.buttons["pullrequest.file.review"].tap()
    try waitUntil(submit, "is not enabled", within: 40) { $0.exists && $0.isEnabled }
    submit.tap()
    try require(alert, "Sending did not ask the third time.")
    alert.buttons["Send"].tap()
    try waitUntil(text, "did not close", within: 40) { !$0.exists }
    try waitUntil(draft(comment), "is still waiting", within: 40) { !$0.exists }
    try require(said(comment), "The comment is not on the host.", within: 40)
    screenshotInBothAppearances("review sent")
  }

  func testOpensTheLinesOfAThread() async throws {
    try await openList()
    try open(61)
    let place = app.buttons["pullrequest.thread.lines"].firstMatch
    try reach(place)
    place.tap()
    try showsFile("src/prices/table.ts")
    screenshotInBothAppearances("thread lines")
    let next = app.buttons["pullrequest.file.comments"]
    try require(next, "Nothing leads to the next comment.")
    for number in 1...2 {
      next.tap()
      try await Task.sleep(for: .seconds(1))
      screenshot("next comment \(number)")
    }
  }

  func testFitsTheLargestText() async throws {
    try await openList()
    useLargestText()
    app.tabBars.buttons["Pull requests"].tap()
    try require(anyRow, "The list is missing.", within: 60)
    try open(51)
    try showFiles()
    let file = app.buttons["pullrequest.file.src/invoices/filter.ts"]
    try reach(file)
    screenshotInBothAppearances("largest files")
    file.tap()
    try showsFile("src/invoices/filter.ts")
    screenshotInBothAppearances("largest diff")
    lines.staticTexts.element(boundBy: 2).tap()
    try require(app.buttons["diff.comment"], "No comment is offered.")
    XCTAssertTrue(app.buttons["diff.comment"].isHittable)
    screenshot("largest picked")
    app.buttons["diff.comment"].tap()
    let text = element("pullrequest.sheet.text")
    try require(text, "The form did not open.")
    text.typeText("Why?")
    screenshot("largest line comment")
    app.buttons["pullrequest.sheet.submit"].tap()
    try require(draft("Why?"), "The comment is missing.")
    screenshotInBothAppearances("largest draft")
  }

  func testSpeaksGerman() async throws {
    try await openList()
    app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"]
    relaunch()
    app.tabBars.buttons["Pull requests"].tap()
    try require(anyRow, "The list is missing.", within: 60)
    try open(58)
    try showFiles()
    let file = app.buttons["pullrequest.file.src/prices/read.ts"]
    try reach(file)
    screenshot("german files")
    file.tap()
    try showsFile("src/prices/read.ts")
    try pick(22)
    try pick(23)
    screenshot("german picked")
    app.buttons["diff.comment"].tap()
    try require(element("pullrequest.sheet.text"), "The form did not open.")
    element("pullrequest.sheet.text").typeText("Warum?")
    screenshot("german line comment")
    app.buttons["pullrequest.sheet.submit"].tap()
    try require(draft("Warum?"), "The comment is missing.")
    app.buttons["pullrequest.file.review"].tap()
    let submit = app.buttons["pullrequest.sheet.submit"]
    try waitUntil(submit, "is not enabled") { $0.exists && $0.isEnabled }
    submit.tap()
    try require(app.alerts.firstMatch, "Sending did not ask.")
    screenshot("german send")
  }

  /// At a large text it is past the edge of the row it is in.
  private func showFiles() throws {
    let first = element("pullrequest.tabs").buttons.element(boundBy: 0)
    let files = element("pullrequest.tabs").buttons.element(boundBy: 3)
    try reach(first)
    var tries = 0
    while tries < 8, !files.exists || files.frame.midX > app.frame.maxX - 30 {
      let row = app.windows.firstMatch.coordinate(
        withNormalizedOffset: .init(dx: 0.8, dy: first.frame.midY / app.frame.height))
      row.press(
        forDuration: 0.05, thenDragTo: row.withOffset(.init(dx: -240, dy: 0)),
        withVelocity: .default, thenHoldForDuration: 0.1)
      tries += 1
    }
    files.tap()
  }

  private func reachInLines(_ element: XCUIElement) throws {
    var tries = 0
    while tries < 12 {
      if element.exists, element.frame.maxY < lines.frame.maxY { return }
      lines.swipeUp(velocity: .slow)
      tries += 1
    }
    screenshot("failure")
    throw Missing(errorDescription: "\(element) cannot be reached among the lines.")
  }

  private func openFile(_ path: String) throws {
    try showFiles()
    let file = app.buttons["pullrequest.file.\(path)"]
    try reach(file)
    // What is still being read above it moves it.
    var place = CGRect.null
    while file.exists, file.frame != place {
      place = file.frame
      Thread.sleep(forTimeInterval: 0.6)
    }
    try reach(file)
    file.tap()
    try showsFile(path)
    try require(lines, "The lines are missing.", within: 30)
  }

  /// A line by its number after the change.
  private func added(_ number: Int) -> XCUIElement {
    lines.staticTexts.matching(NSPredicate(format: "label BEGINSWITH '+ \(number) '")).firstMatch
  }

  private func reachLine(_ number: Int) throws {
    let line = added(number)
    try require(line, "Line \(number) is missing.", within: 30)
    try reachInLines(line)
  }

  private func pick(_ number: Int) throws {
    let line = added(number)
    try require(line, "Line \(number) is missing.", within: 30)
    var tries = 0
    while !line.isHittable, tries < 8 {
      lines.swipeDown(velocity: .slow)
      tries += 1
    }
    // Its row is as wide as the longest line: near the edge it is on screen.
    line.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 60, dy: 8)).tap()
    try require(app.staticTexts["diff.selection"], "Line \(number) was not picked.")
  }

  private func draft(_ text: String) -> XCUIElement {
    app.buttons.matching(
      NSPredicate(format: "identifier == 'pullrequest.draft' AND label CONTAINS %@", text)
    ).firstMatch
  }

  private func write(_ words: String) throws {
    let text = element("pullrequest.sheet.text")
    try require(text, "The form did not open.")
    text.typeText(words)
    let submit = app.buttons["pullrequest.sheet.submit"]
    try waitUntil(submit, "is not enabled") { $0.isEnabled }
    submit.tap()
    try waitUntil(text, "did not close", within: 40) { !$0.exists }
  }

  private var lines: XCUIElement { app.tables["diff.lines"] }
  private var header: XCUIElement { element("diff.header") }

  private func viewed(_ path: String) -> XCUIElement { element("pullrequest.viewed.\(path)") }

  private func line(containing text: String) -> XCUIElement {
    lines.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  private func showsFile(_ path: String) throws {
    try waitUntil(header, "does not show \(path)", within: 30) {
      $0.exists && $0.label.contains(path)
    }
  }

  private func back() { app.navigationBars.buttons.firstMatch.tap() }
}
