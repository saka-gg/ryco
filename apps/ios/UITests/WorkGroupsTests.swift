import XCTest

/// Chats that work together, as one row of the Chats tab: `scripts/groupDays.ts` has them.
@MainActor final class WorkGroupsTests: HomeTestCase {
  private let iPhone = "Native iPhone app"
  private let photos = "Import the photo library"
  private let checkout = "Sort out the checkout errors"

  func testOpensAndClosesAGroup() async throws {
    let node = try ScratchNode()
    try await launch(.groups, on: node, machines: 3)
    let group = groupRow(iPhone)
    let member = chatRow(titled: "Port the composer")
    try reachRow(group)
    XCTAssertFalse(member.exists, "The group starts open.")
    XCTAssertEqual(group.value as? String, "Collapsed")
    for words in ["1 needs approval", "3 working", "2 done", "6 chats", "Project: mobile"] {
      XCTAssertTrue(group.label.contains(words), "It does not say \(words): \(group.label)")
    }
    measure("closed")
    screenshotInBothAppearances("closed")

    tapTitle(of: group)
    try require(member, "The group did not open.")
    try reachRow(chatRow(titled: "Share sheet"))
    XCTAssertEqual(group.value as? String, "Expanded")
    // As they started.
    let wanted = [
      "Rewrite the app in native Swift", "Build the home screen", "Port the composer",
      "Dictation and read aloud", "Files and previews", "Share sheet",
    ]
    let listed = titles
    let first = try XCTUnwrap(listed.firstIndex { $0.hasPrefix("Group \(iPhone)") })
    XCTAssertEqual(
      zip(listed.dropFirst(first + 1), wanted).filter { $0.hasPrefix($1) }.count, wanted.count,
      "Not in their order: \(listed)")
    XCTAssertTrue(listed[first + 1].contains("Coordinator"), listed[first + 1])
    XCTAssertGreaterThan(member.frame.height, 43.5)
    measure("open")
    screenshotInBothAppearances("open")

    tapTitle(of: group)
    try requireGone(member, "The group did not close.")
    try require(group, "The group left with its chats.")
  }

  func testTheButtonOpensTheChatThatWaits() async throws {
    let node = try ScratchNode()
    try await launch(.groups, on: node, machines: 3)
    let two = groupRow(photos)
    try reachRow(two)
    XCTAssertTrue(two.label.contains("2 have a question"), two.label)
    screenshotInBothAppearances("waiting")
    tapCapsule(of: two)
    // The longest wait of the two.
    try require(app.navigationBars["Choose the photo format"], "The button opened no chat.")
    let answer = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS 'HEIC or JPEG?'")).firstMatch
    try waitUntil(answer, "is not on the screen") { $0.exists && $0.isHittable }
    screenshot("opened at its request")
    app.navigationBars.buttons.firstMatch.tap()

    try require(two, "The list did not come back.")
    XCTAssertEqual(two.value as? String, "Collapsed", "The button opened the group as well.")
    let one = groupRow(iPhone)
    for _ in 0..<4 where !one.exists || !one.isHittable { app.swipeDown() }
    tapCapsule(of: one)
    try require(app.navigationBars["Build the home screen"], "The button opened no chat.")
  }

  func testRenamesAGroup() async throws {
    let node = try ScratchNode()
    try await launch(.groups, on: node, machines: 3)
    try reachRow(groupRow(iPhone))
    groupRow(iPhone).press(forDuration: 1)
    let rename = app.buttons["panel.rename"]
    try require(rename, "Holding the group shows nothing.")
    for fact in ["mobile", "MacBook M5", "2 h"] {
      XCTAssertTrue(
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", fact)).firstMatch.exists,
        "The details lack \(fact).")
    }
    measure("details")
    screenshotInBothAppearances("details")
    rename.tap()

    let field = app.textFields["chats.group-name.field"]
    let save = app.buttons["chats.group-name.confirm"]
    try require(field, "The dialog did not open.")
    XCTAssertEqual(field.value as? String, iPhone)
    try waitUntil(field, "does not have the keyboard") {
      $0.value(forKey: "hasKeyboardFocus") as? Bool == true
    }
    measure("rename")
    screenshotInBothAppearances("rename")
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 40))
    XCTAssertFalse(save.isEnabled, "A blank name can be saved.")
    field.typeText("Phone rewrite")
    // The keyboard leaves while a test types; the dialog moves when it comes back.
    try await Task.sleep(for: .seconds(1))
    save.tap()
    try requireGone(field, "The dialog stayed.")
    try require(groupRow("Phone rewrite"), "The group has no new name.")

    groupRow("Phone rewrite").press(forDuration: 1)
    try require(rename, "Holding the group shows nothing.")
    rename.tap()
    try require(app.buttons["chats.group-name.default"], "There is no way back to its own title.")
    app.buttons["chats.group-name.default"].tap()
    try require(groupRow("Rewrite the app in native Swift"), "The default title did not return.")
    groupRow("Rewrite the app in native Swift").press(forDuration: 1)
    try require(rename, "Holding the group shows nothing.")
    XCTAssertFalse(app.buttons["panel.default-title"].exists, "It offers what it already has.")
  }

  func testSettlesAndArchivesWhatIsFinished() async throws {
    let node = try ScratchNode()
    try await launch(.groups, on: node, machines: 3)
    let group = groupRow(iPhone)
    try reachRow(group)
    drag(group, by: -150)
    let settle = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Settle 2'")).firstMatch
    try require(settle, "The swipe shows no Settle.")
    measure("swiped")
    screenshotInBothAppearances("swiped")
    settle.tap()
    let undo = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Undo'")).firstMatch
    try require(undo, "Nothing offers the way back.")
    screenshotInBothAppearances("settled")
    undo.tap()
    try await Task.sleep(for: .seconds(2))
    drag(group, by: -150)
    try require(settle, "Undo did not bring them back.")
    settle.tap()
    try require(undo, "Nothing offers the way back.")
    // They stay in the group, and there is nothing left to settle.
    XCTAssertTrue(group.label.contains("6 chats"), group.label)
    drag(group, by: -80)
    let archive = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Archive 2'"))
      .firstMatch
    try require(archive, "The swipe shows no Archive.")
    XCTAssertFalse(settle.exists, "It offers to settle them again.")
    group.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).tap()
    try waitUntil(archive, "did not close") { !$0.exists }

    drag(group, by: 90)
    let pin = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Pin'")).firstMatch
    try require(pin, "The swipe shows no Pin.")
    screenshotInBothAppearances("swiped right")
    group.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5)).tap()

    // A full swipe asks, and the row springs back.
    drag(group, by: -330)
    let cancel = app.buttons["chats.group-archive.cancel"]
    try require(cancel, "Archive did not ask.")
    for words in ["Files and previews", "Share sheet"] {
      XCTAssertTrue(
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.exists,
        "The question does not name \(words).")
    }
    measure("archive")
    screenshotInBothAppearances("archive question")
    cancel.tap()
    try requireGone(cancel, "The question stayed.")
    XCTAssertTrue(group.label.contains("6 chats"), "Cancel archived them.")
    XCTAssertEqual(group.frame.minX, 0, "The row did not close.")

    drag(group, by: -330)
    app.buttons["chats.group-archive.confirm"].tap()
    try waitUntil(group, "still has them") { $0.label.contains("4 chats") }
    try require(undo, "Nothing offers the way back.")
    screenshotInBothAppearances("archived")
    undo.tap()
    try waitUntil(group, "did not get them back") { $0.label.contains("6 chats") }
  }

  func testChipsProjectsAndSearch() async throws {
    let node = try ScratchNode()
    try await launch(.groups, on: node, machines: 3)
    for title in ["Needs you", "Working"] {
      let count = try XCTUnwrap(count(of: title))
      chip(title).tap()
      // As many rows as it says, each a chat.
      try waitUntil(app, "does not list \(count) chats under \(title)") { _ in
        self.titles.count == count && self.chatTitles.count == count
      }
      XCTAssertTrue(
        titles.contains { $0.contains("group \(self.iPhone)") }, "No chat names its group.")
      screenshotInBothAppearances("chip \(title)")
    }

    chip("By project").tap()
    let mobile = groupRow(iPhone)
    try require(mobile, "The projects have no groups.")
    XCTAssertTrue(mobile.label.contains("6 chats"))
    // The chat of the other project is not one of this one's.
    XCTAssertTrue(groupRow(photos).label.contains("3 chats"), groupRow(photos).label)
    screenshotInBothAppearances("by project")
    tapTitle(of: mobile)
    try require(chatRow(titled: "Port the composer"), "The group did not open.")
    screenshotInBothAppearances("by project open")
    chip("All").tap()

    app.buttons["chats.search"].tap()
    let field = app.textFields["chats.search.field"]
    try require(field, "The field did not appear.")
    field.typeText("iphone")
    let found = groupRow(iPhone)
    try require(found, "The group is not found by its name.")
    XCTAssertEqual(found.value as? String, "Collapsed")
    XCTAssertTrue(titles[0].hasPrefix("Group \(iPhone)"), "The group is not first: \(titles)")
    screenshotInBothAppearances("search")
    tapTitle(of: found)
    try require(chatRow(titled: "Port the composer"), "The found group did not open.")
    screenshotInBothAppearances("search open")
    app.buttons["Clear text"].tap()
    field.typeText("composer")
    try waitUntil(chatRow(titled: "Port the composer"), "does not name its group") {
      $0.exists && $0.label.contains(self.iPhone)
    }
  }

  func testShowsAPartOfALargeGroupAndItsLimits() async throws {
    let node = try ScratchNode()
    try await launch(.groupEdges, on: node, machines: 2)
    let large = groupRow("Port the Expo app screen by screen")
    try reachRow(large)
    XCTAssertTrue(large.label.contains("25 chats"), large.label)
    tapTitle(of: large)
    let last = chatRow(titled: "Model picker")
    let more = app.buttons["inbox.group.more"]
    try reachRow(more)
    XCTAssertEqual(more.label, "Show 15 finished")
    XCTAssertFalse(last.exists)
    measure("many")
    screenshotInBothAppearances("many")
    more.tap()
    try requireGone(more, "It still offers more.")
    let close = app.buttons["inbox.group.close"]
    try reachRow(close)
    XCTAssertTrue(last.exists, "Not all of them show.")
    screenshotInBothAppearances("many end")
    close.tap()
    try requireGone(last, "The group did not close.")
    try waitUntil(large, "is not back in view") {
      $0.exists && $0.isHittable && $0.frame.minY >= self.chip("All").frame.maxY - 8
    }
    screenshot("many closed")

    let long = groupRow("Move the whole build pipeline")
    try reachRow(long)
    try await node.setSceneMachine(1, online: false)
    do {
      try waitUntil(long, "does not count the machine out", within: 90) {
        $0.label.contains("1 offline")
      }
      tapTitle(of: long)
      let temporary = chatRow(titled: "Compare the two outputs")
      try reachRow(temporary)
      XCTAssertTrue(temporary.label.contains("Temporary"), temporary.label)
      let away = chatRow(titled: "Copy the build cache")
      XCTAssertTrue(away.label.contains("Was working when"), away.label)
      XCTAssertFalse(away.label.contains("Working for"), away.label)
      screenshotInBothAppearances("edges")
      for _ in 0..<4 where !long.exists || long.frame.minY < 200 { app.swipeDown() }
      long.press(forDuration: 1)
      try require(app.buttons["panel.rename"], "Holding the group shows nothing.")
      screenshotInBothAppearances("edges details")
    } catch {
      try await node.setSceneMachine(1, online: true)
      throw error
    }
    try await node.setSceneMachine(1, online: true)
  }

  func testFitsTheLargestText() async throws {
    let node = try ScratchNode()
    try await launch(.groups, on: node, machines: 3, largestText: true)
    let group = groupRow(iPhone)
    for _ in 0..<12 where !group.exists || !group.isHittable { app.swipeUp(velocity: .slow) }
    try require(group, "The group is missing.")
    measure("largest closed")
    screenshotInBothAppearances("largest closed")
    tapTitle(of: group)
    let member = chatRow(titled: "Build the home screen")
    // The one in Needs you comes first and is scrolled away.
    try require(chatRow(titled: "Rewrite the app in native Swift"), "The group did not open.")
    app.swipeUp(velocity: .slow)
    try require(member, "Its chats are missing.")
    screenshotInBothAppearances("largest open")
    for _ in 0..<6 where !group.exists || !group.isHittable { app.swipeDown(velocity: .slow) }
    group.press(forDuration: 1)
    try require(app.buttons["panel.rename"], "Holding the group shows nothing.")
    screenshot("largest details")
    app.buttons["panel.rename"].tap()
    try require(app.buttons["chats.group-name.confirm"], "The dialog did not open.")
    try await Task.sleep(for: .seconds(1))
    screenshot("largest rename")
    let save = app.buttons["chats.group-name.confirm"]
    // Over the keyboard the dialog scrolls.
    if !save.isHittable { app.textFields["chats.group-name.field"].swipeUp() }
    XCTAssertTrue(save.isHittable, "Save is not in reach.")
  }

  func testSpeaksGerman() async throws {
    let node = try ScratchNode()
    try await launch(.groups, on: node, machines: 3)
    app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"]
    relaunch()
    let group = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'chats.group:' AND label CONTAINS %@", iPhone)
    ).firstMatch
    try waitUntil(group, "did not come back", within: 60) { $0.exists }
    try await Task.sleep(for: .seconds(3))
    try reachRow(group)
    XCTAssertTrue(group.label.hasPrefix("Gruppe"), group.label)
    tapTitle(of: group)
    try await Task.sleep(for: .seconds(1))
    screenshotInBothAppearances("german")
    group.press(forDuration: 1)
    try require(app.buttons["panel.archive-finished"], "Holding the group shows nothing.")
    screenshot("german details")
    app.buttons["panel.archive-finished"].tap()
    try require(app.buttons["chats.group-archive.cancel"], "Archive did not ask.")
    screenshot("german archive")
  }

  func testScrollsThroughACrowd() async throws {
    let node = try ScratchNode()
    try await launch(.crowd, on: node, machines: 7)
    try waitUntil(app, "does not have the groups", within: 60) { _ in
      self.titles.count { $0.hasPrefix("Group Group work") } > 5
    }
    let group = groupRow("Group work 1.")
    try reachRow(group)
    tapTitle(of: group)
    try require(chatRow(titled: "Read part 1"), "The group did not open.")
    screenshot("crowd")
    tapTitle(of: group)
    try requireGone(chatRow(titled: "Read part 1"), "The group did not close.")
    let last = app.buttons["chats.archived"]
    for _ in 0..<20 where !last.exists { app.swipeUp(velocity: .fast) }
    try require(last, "The list has no end.")
    for _ in 0..<10 { app.swipeDown(velocity: .fast) }
    try require(group, "The top did not come back.")
  }

  // MARK: Helpers

  /// The row's middle may be its button.
  private func tapTitle(of group: XCUIElement) {
    group.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0)).withOffset(
      CGVector(dx: 0, dy: 20)
    ).tap()
  }

  /// VoiceOver does not stop at it, so it is found by its place: left of the arrow.
  private func tapCapsule(of group: XCUIElement) {
    group.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0)).withOffset(
      CGVector(dx: -75, dy: 17)
    ).tap()
  }
}
