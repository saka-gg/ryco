import XCTest

/// A chat's changed files and one file's diff, from an agent that changed files of every kind.
@MainActor final class ReviewTests: UITestCase {
  private var lines: XCUIElement { app.tables["diff.lines"] }
  private var header: XCUIElement { app.descendants(matching: .any)["diff.header"].firstMatch }

  func testShowsEveryKindOfChange() async throws {
    let (node, _) = try await openChanges("Every kind")
    try require(file("src/large.ts"), "The turn's files are missing.")
    XCTAssertTrue(file("src/large.ts").label.contains("added, "))
    XCTAssertTrue(file("docs/handbook.md").label.contains("Renamed"))
    XCTAssertTrue(file("src/removed.ts").label.contains("Deleted"))
    XCTAssertTrue(file("src/new.ts").label.contains("Added"))
    XCTAssertTrue(file("assets/picture.bin").label.contains("binary"))
    screenshotInBothAppearances("changes")

    file("src/settings.ts").tap()
    try require(line(containing: "timeout = 20"), "The diff did not open.")
    screenshotInBothAppearances("diff")
    app.descendants(matching: .any)["diff.expand"].firstMatch.tap()
    try require(line(containing: "Note 1 about"), "The hidden lines did not open.")
    screenshot("diff expanded")
    back()

    for (name, shown) in [
      ("src/removed.ts", "removed = true"), ("src/new.ts", "added = true"),
      ("src/spaces.ts", "const one = 1"), ("docs/handbook.md", "One more paragraph"),
      ("data/wide.json", "0-3"),
    ] {
      file(name).tap()
      try require(line(containing: shown), "\(name) did not open.")
      screenshotInBothAppearances("diff \(name.replacing("/", with: " "))")
      back()
    }
    file("assets/picture.bin").tap()
    try require(app.staticTexts["Binary file"], "A binary file does not say what it is.")
    screenshotInBothAppearances("diff binary")
    back()

    // Another turn is on its own, and the whole chat is both.
    try await node.send("[change 2]", to: chat)
    let scope = app.buttons["review.scope"].firstMatch
    try waitUntil(scope, "does not offer the second turn", within: 30) { $0.exists }
    scope.tap()
    let second = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Turn 2'")).firstMatch
    try require(second, "The second turn is not offered.")
    screenshot("changes scopes")
    second.tap()
    try waitUntil(file("src/large.ts"), "is still there") { !$0.exists }
    try require(file("src/settings.ts"), "The second turn's file is missing.")
    screenshot("changes of a turn")
  }

  func testTurnsToTheNextFile() async throws {
    _ = try await openChanges("Next file")
    try require(file("assets/picture.bin"), "The turn's files are missing.")
    file("assets/picture.bin").tap()
    try showsFile("assets/picture.bin")
    let screen = app.windows.firstMatch
    screen.swipeLeft()
    try showsFile("data/wide.json")
    try require(line(containing: "0-3"), "The second file's lines are missing.")

    // Unwrapped, a long line scrolls and stays; only a pull past its end turns.
    lines.swipeLeft()
    lines.swipeLeft()
    XCTAssertTrue(header.label.contains("data/wide.json"), "Scrolling sideways turned the file.")
    screenshot("diff scrolled sideways")

    app.buttons["diff.wrap"].tap()
    // Wrapped, the lines have no way to go.
    pull(from: 0.85, to: 0.15)
    try showsFile("docs/handbook.md")
    pull(from: 0.2, to: 0.9)
    try showsFile("data/wide.json")
    app.buttons["diff.wrap"].tap()

    app.buttons["diff.next"].tap()
    try showsFile("docs/handbook.md")
    try require(line(containing: "One more paragraph"), "The next file did not open.")
    app.buttons["diff.previous"].tap()
    try showsFile("data/wide.json")
  }

  func testKeepsWhatWasReadWhileTheMachineIsAway() async throws {
    let (node, repository) = try await openChanges("Away")
    let project = "projects/\(node.environmentID)/\(repository.id)"
    openLink("\(project)/git/changes")
    try require(file("src/settings.ts"), "The workspace's changes are missing.")
    file("src/settings.ts").tap()
    try require(line(containing: "timeout = 20"), "The diff did not open.")
    back()
    try await whileAway(node) {
      let notice = app.staticTexts["review.notice"]
      try require(notice, "Nothing says that the machine is away.", within: 60)
      XCTAssertTrue(notice.label.contains("Last checked"), notice.label)
      screenshotInBothAppearances("changes offline")
      file("src/settings.ts").tap()
      try require(line(containing: "timeout = 20"), "The diff that was read did not open.")
      screenshotInBothAppearances("diff offline")
      back()
    }
    try waitUntil(app.staticTexts["review.notice"], "is still there", within: 60) { !$0.exists }
  }

  /// Five thousand changed lines: how long they take to open, how they scroll, what they hold.
  func testScrollsALargeDiff() async throws {
    _ = try await openChanges("Large")
    try require(file("src/large.ts"), "The turn's files are missing.")
    // XCTest waits for the app to be idle after a tap, so this is an upper bound.
    var opened: [Double] = []
    for _ in 1...3 {
      let start = Date.now
      file("src/large.ts").tap()
      try require(line(containing: "before0 "), "The large diff did not open.")
      opened.append(Date.now.timeIntervalSince(start))
      back()
    }
    print("PERF opening 5,000 lines: \(opened.map { String(format: "%.2f s", $0) })")
    file("src/large.ts").tap()
    try require(line(containing: "before0 "), "The large diff did not open.")
    let window = app.windows.firstMatch
    let options = XCTMeasureOptions()
    options.iterationCount = 3
    measure(
      metrics: [
        XCTOSSignpostMetric.scrollingAndDecelerationMetric, XCTMemoryMetric(application: app),
      ], options: options
    ) {
      // By the window: finding the table takes longer than the scrolling.
      for _ in 1...4 { window.swipeUp(velocity: .fast) }
      for _ in 1...2 { window.swipeDown(velocity: .fast) }
    }
    app.buttons["diff.wrap"].tap()
    lines.swipeUp(velocity: .fast)
    screenshot("diff large wrapped")
  }

  /// Words are found where they are not drawn, and changes of nothing but whitespace can go.
  func testFindsAndHidesWhitespace() async throws {
    _ = try await openChanges("Find")
    try require(file("src/spaces.ts"), "The turn's files are missing.")
    file("src/spaces.ts").tap()
    try require(line(containing: "const one = 1"), "The diff did not open.")
    try choose("Hide whitespace changes")
    try require(app.staticTexts["Only whitespace changed"], "The changes still show.")
    screenshotInBothAppearances("whitespace hidden")
    try choose("Hide whitespace changes")
    try require(line(containing: "const one = 1"), "The changes did not come back.")
    back()

    file("src/large.ts").tap()
    try require(line(containing: "before0 "), "The large diff did not open.")
    try choose("Find in this file")
    let field = app.searchFields.firstMatch
    try require(field, "The find bar is missing.")
    look(for: "after2400", in: field)
    try require(line(containing: "after2400 "), "What was looked for is not on screen.")
    XCTAssertTrue(line(containing: "after2400 ").isHittable, "It is behind the keyboard.")
    screenshotInBothAppearances("found")
    back()
    try waitUntil(field, "stays when the file is left") { !$0.exists }

    // The end of a line that is drawn only in part.
    file("data/wide.json").tap()
    try require(line(containing: "0-3"), "The wide file did not open.")
    try choose("Find in this file")
    try require(field, "The find bar is missing.")
    look(for: "11-897", in: field)
    try require(app.staticTexts["1 of 1"].firstMatch, "The end of a long line is not found.")
    screenshot("found past the drawn text")
  }

  /// Comments gather in the chat's message, and nothing is sent.
  func testCommentsForTheAgent() async throws {
    _ = try await openChanges("Comments")
    try require(file("src/settings.ts"), "The turn's files are missing.")
    file("src/settings.ts").tap()
    try require(line(containing: "timeout = 20"), "The diff did not open.")
    try comment("Why twenty?", on: "timeout = 20")
    screenshotInBothAppearances("comment added")
    try comment("And this one?", on: "timeout = 20")
    let open = app.buttons["Open chat"].firstMatch
    try require(open, "Nothing leads to the chat.")
    open.tap()
    let message = app.textViews["composer.text"].firstMatch
    try waitUntil(message, "does not have the comments") {
      guard $0.exists, let text = $0.value as? String else { return false }
      return text.contains("Why twenty?") && text.contains("And this one?")
        && text.contains("src/settings.ts") && text.contains("```diff")
    }
    screenshotInBothAppearances("comments in the message")
  }

  /// The bar starts with what was looked for last.
  private func look(for words: String, in field: XCUIElement) {
    let old = (field.value as? String)?.count ?? 0
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old) + words)
  }

  private func choose(_ entry: String) throws {
    app.buttons["diff.menu"].tap()
    let button = app.buttons[entry].firstMatch
    try require(button, "The menu has no entry \(entry).")
    button.tap()
  }

  private func comment(_ text: String, on words: String) throws {
    line(containing: words).tap()
    let comment = app.buttons["diff.comment"]
    try require(comment, "No comment is offered.")
    comment.tap()
    let field = app.descendants(matching: .any)["diff.comment.text"].firstMatch
    try require(field, "The form did not open.")
    try require(app.descendants(matching: .any)["diff.quote"].firstMatch, "The lines are missing.")
    field.typeText(text)
    screenshotInBothAppearances("comment for the agent")
    app.buttons["diff.comment.add"].tap()
    try waitUntil(field, "did not close") { !$0.exists }
  }

  func testLargestText() async throws {
    _ = try await openChanges("Largest text", arguments: Self.largestText)
    try require(
      app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'review.file.'")).firstMatch,
      "The turn's files are missing.")
    screenshotInBothAppearances("largest changes")
    for _ in 1...6 where !file("src/settings.ts").isHittable { app.swipeUp() }
    file("src/settings.ts").tap()
    try require(line(containing: "timeout = 20"), "The diff did not open.")
    screenshotInBothAppearances("largest diff")
    try comment("Why twenty?", on: "timeout = 20")
    screenshot("largest comment added")
  }

  // MARK: Getting there

  private var chat = ""

  /// From a turn's reply to the files it changed.
  private func openChanges(
    _ title: String, arguments: [String] = []
  ) async throws -> (ScratchNode, ScratchNode.Repository) {
    let node = try ScratchNode()
    let repository = try await node.addRepository(title)
    chat = try await node.startChat(title, "[change]", in: repository)
    launchFresh(pairingLink: try await node.pairingLink(), arguments: arguments)
    try open(chat: chat)
    let changes = app.buttons["thread.changes"].firstMatch
    try require(changes, "The reply does not say what changed.", within: 30)
    changes.tap()
    return (node, repository)
  }

  private func file(_ path: String) -> XCUIElement {
    app.buttons["review.file.\(path)"].firstMatch
  }

  private func line(containing text: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  private func showsFile(_ path: String) throws {
    try waitUntil(header, "does not name \(path)") { $0.exists && $0.label.contains(path) }
  }

  private func pull(from: CGFloat, to: CGFloat) {
    let at = { (x: CGFloat) in
      self.app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5))
    }
    at(from).press(forDuration: 0.05, thenDragTo: at(to))
  }

  private func back() { app.navigationBars.buttons.firstMatch.tap() }
}
