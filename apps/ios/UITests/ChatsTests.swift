import XCTest

/// The Chats tab against a real node. Each test brings its own chats, because the node is shared.
@MainActor final class ChatsTests: UITestCase {
  func testGroupsAndFiltersChatsByWhatTheyNeed() async throws {
    let node = try ScratchNode()
    let asking = try await node.start("Which database", agent: .asks)
    let working = try await node.start("Port the importer", agent: .works)
    let failed = try await node.start("Rename the flags", agent: .fails)
    try await launch(node)

    for (thread, status) in [(asking, "Needs input"), (working, "Working"), (failed, "")] {
      try require(row(thread), "The chat is missing: \(status)")
      let says = NSPredicate(format: "label CONTAINS[c] %@", status)
      if !status.isEmpty {
        await fulfillment(of: [expectation(for: says, evaluatedWith: row(thread))], timeout: 20)
      }
    }
    screenshotInBothAppearances("list")

    chip("Needs you").tap()
    try requireGone(row(working), "A working chat is listed under Needs you.")
    XCTAssertTrue(row(asking).exists)
    screenshot("needs you")

    chip("Working").tap()
    try require(row(working), "The working chat is missing under Working.")
    try requireGone(row(asking), "A waiting chat is listed under Working.")
    screenshot("working")

    chip("Done").tap()
    try requireGone(row(working), "A working chat is listed under Done.")
    screenshotInBothAppearances("done")

    chip("By project").tap()
    let project = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chats.project.'"))
    try require(project.firstMatch, "The project is missing.")
    // Its picture comes from the machine.
    try await Task.sleep(for: .seconds(2))
    screenshotInBothAppearances("by project")
    project.firstMatch.tap()
    try require(app.navigationBars["Project"], "The project did not open.")
    app.navigationBars.buttons.firstMatch.tap()
    chip("All").tap()
    try require(row(asking), "The whole list did not come back.")
  }

  func testShowsTheListChosenBeforeTheRelaunch() async throws {
    let node = try ScratchNode()
    try await launch(node)
    // Any chat will do: the later tests look for theirs near the top of the same node's list.
    let chats = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chats.row.'"))
    try require(chats.firstMatch, "No chat is listed.")
    XCTAssertTrue(chip("All").isSelected)
    chip("By project").tap()
    let project = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chats.project.'"))
    try require(project.firstMatch, "The projects are missing.")

    // At once: a person may swipe the app away right after the tap.
    relaunch()
    try require(project.firstMatch, "The projects chosen before are not shown.", within: 30)
    XCTAssertTrue(chip("By project").isSelected)
    XCTAssertFalse(chats.firstMatch.exists)
    screenshot("projects after the relaunch")

    chip("All").tap()
    try require(chats.firstMatch, "The whole list did not come back.")
    relaunch()
    try require(chats.firstMatch, "The whole list is not shown after the relaunch.", within: 30)
    XCTAssertTrue(chip("All").isSelected)
  }

  func testArchivesWithASwipeAndTakesItBack() async throws {
    let node = try ScratchNode()
    let thread = try await node.start("Archive me")
    try await launch(node)
    let row = row(thread)
    try reach(row)

    // Part of the way shows what there is, and a tap on the row closes it again.
    drag(row, by: -130)
    let archive = app.buttons["Archive Archive me"]
    try require(archive, "The swipe showed no Archive.")
    XCTAssertTrue(app.buttons["Choose when to snooze Archive me"].exists)
    screenshotInBothAppearances("swiped left")
    row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    try requireGone(archive, "The row did not close.")
    XCTAssertTrue(app.buttons["chats.new"].exists, "Swiping or closing the row opened the chat.")

    // The button archives, and the archive has it.
    drag(row, by: -130)
    archive.tap()
    try requireGone(row, "The button did not archive.")
    let archived = app.buttons["chats.archived"]
    for _ in 0..<8 where !archived.isHittable { app.swipeUp() }
    archived.tap()
    try require(app.navigationBars["Archived tasks"], "The archive did not open.")
    let archivedRow = app.buttons["chats.archived.row.\(thread)"]
    try require(archivedRow, "The archive does not have the chat.")
    screenshotInBothAppearances("archive")

    let search = app.textFields["chats.archived.search"]
    search.tap()
    search.typeText("nothing like this")
    try requireGone(archivedRow, "The search did not narrow the archive.")
    screenshot("archive without results")
    app.buttons["Clear text"].tap()
    try require(archivedRow, "The archive did not come back.")
    drag(archivedRow, by: -330)
    try requireGone(archivedRow, "The chat was not restored.")
    app.navigationBars.buttons.firstMatch.tap()
    try reach(row)

    // All the way does the same at once. This comes second because the first time ends the agent's
    // session, and a node takes no archiving back that did.
    drag(row, by: -330)
    let undo = app.buttons["Undo archive Archive me"]
    try require(undo, "There is no way back.")
    // At once: the notice goes after five seconds, and pictures take most of them.
    undo.tap()
    try requireGone(undo, "The notice stayed after Undo.")
    try require(row, "Undo did not bring the chat back.")

    drag(row, by: -330)
    try require(undo, "The second time offers no way back.")
    screenshotInBothAppearances("undo")
    try requireGone(row, "The archived chat is still listed.")
  }

  func testFitsTheArchiveAtTheLargestText() async throws {
    let node = try ScratchNode()
    let thread = try await node.start("Archived with a rather long title")
    try await launch(node)
    let row = row(thread)
    try reach(row)
    drag(row, by: -330)
    try requireGone(row, "The swipe did not archive.")
    useLargestText()
    openLink("settings/archived")
    let archived = app.buttons["chats.archived.row.\(thread)"]
    try require(archived, "The archive does not have the chat.", within: 60)
    screenshot("archive largest text")
    XCTAssertGreaterThanOrEqual(archived.frame.minX, 0)
    XCTAssertLessThanOrEqual(archived.frame.maxX, app.frame.maxX)
    try require(
      app.buttons["Restore Archived with a rather long title"], "The chat cannot be restored.")
  }

  func testPinsWithASwipeAndFromTheMenu() async throws {
    let node = try ScratchNode()
    let thread = try await node.start("Keep me on top")
    try await launch(node)
    let row = row(thread)
    try reach(row)

    drag(row, by: 90)
    try require(app.buttons["Pin Keep me on top"], "The swipe showed no Pin.")
    screenshotInBothAppearances("swiped right")
    app.buttons["Pin Keep me on top"].tap()
    let pinned = app.staticTexts["Pinned · 1"]
    try require(pinned, "The chat was not pinned.")
    XCTAssertFalse(app.navigationBars["Keep me on top"].exists)
    screenshot("pinned")

    row.press(forDuration: 1)
    try require(app.buttons["Unpin task"], "The menu did not open.")
    for entry in ["Settle task", "Custom…", "Hide task", "Archive task", "Copy task ID"] {
      XCTAssertTrue(app.buttons[entry].exists, "The menu lacks \(entry).")
    }
    screenshotInBothAppearances("menu")
    app.buttons["Unpin task"].tap()
    try requireGone(pinned, "The chat is still pinned.")
  }

  func testSnoozesUntilATimeOfItsOwn() async throws {
    let node = try ScratchNode()
    let thread = try await node.start("Snooze me")
    try await launch(node)
    let row = row(thread)
    try reach(row)

    drag(row, by: -130)
    app.buttons["Choose when to snooze Snooze me"].tap()
    try require(app.buttons["Custom…"], "The snooze menu did not open.")
    screenshot("snooze menu")
    app.buttons["Custom…"].tap()
    try require(app.buttons["Later day"], "The form did not open.")
    XCTAssertFalse(app.buttons["Earlier day"].isEnabled && app.staticTexts["Today"].exists)
    app.buttons["Later day"].tap()
    screenshotInBothAppearances("custom snooze")

    app.buttons["Duration"].tap()
    let amount = app.textFields["chats.snooze.amount"]
    try require(amount, "The duration has no field.")
    amount.tap()
    amount.typeText(XCUIKeyboardKey.delete.rawValue + "0")
    app.buttons["chats.snooze.submit"].tap()
    try require(app.staticTexts["chats.snooze.error"], "A bad duration went unnoticed.")
    screenshotInBothAppearances("custom snooze error")
    amount.typeText(XCUIKeyboardKey.delete.rawValue + "3")
    app.buttons["chats.snooze.submit"].tap()
    try requireGone(row, "The snoozed chat is still listed.")

    let shelf = app.buttons["chats.shelf.snoozed"]
    try reach(shelf)
    shelf.tap()
    try reach(row)
    screenshot("snoozed")
    row.press(forDuration: 1)
    try require(app.buttons["Unsnooze"], "A snoozed chat cannot wake.")
    app.buttons["Unsnooze"].tap()
    try requireGone(shelf, "The chat is still snoozed.")
  }

  func testLeadsToChatsAndTheOtherScreens() async throws {
    let node = try ScratchNode()
    for number in 1...4 { _ = try await node.start("Filler \(number)") }
    try await launch(node)

    // The title moves into the bar once it has scrolled away.
    XCTAssertFalse(app.navigationBars["Chats"].exists)
    app.swipeUp()
    try require(app.navigationBars["Chats"], "The bar has no title.")
    screenshotInBothAppearances("scrolled")
    app.tabBars.buttons["Chats"].tap()
    try requireGone(app.navigationBars["Chats"], "A tap on the tab did not scroll up.")

    let chat = chatRow(node)
    try reach(chat)
    chat.tap()
    try require(app.navigationBars["First chat"], "The chat did not open.")
    app.navigationBars.buttons.firstMatch.tap()

    app.buttons["chats.machines"].tap()
    try require(app.staticTexts["Show work from"], "The machine picker did not open.")
    screenshotInBothAppearances("machines")
    app.buttons.matching(NSPredicate(format: "label CONTAINS 'Manage machines'")).firstMatch.tap()
    try require(app.navigationBars["Machines"], "Manage machines leads nowhere.")
    try require(
      app.buttons["machines.row.\(node.environmentID)"], "Manage machines does not list the machine.")
    screenshotInBothAppearances("manage machines")
    app.navigationBars.buttons.firstMatch.tap()

    try require(app.buttons["chats.filter-project"], "The project filter is missing.")
    app.buttons["chats.filter-project"].tap()
    try require(app.buttons["Demo project"], "The project filter has no project.")
    screenshot("project filter")
    app.buttons["Demo project"].tap()
    try require(app.buttons["Filter, one project"], "The filter does not say it is on.")
    screenshotInBothAppearances("one project")
    app.buttons["chats.filter-project"].tap()
    app.buttons["All projects"].tap()

    app.buttons["chats.search"].tap()
    try require(app.navigationBars["Search"], "Search did not open.")
    app.navigationBars.buttons.firstMatch.tap()

    try require(app.buttons["chats.new"], "The New task button is missing.")
    app.buttons["chats.new"].press(forDuration: 1)
    let newChat = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'New chat'"))
    try require(newChat.firstMatch, "New task has no menu.")
    screenshotInBothAppearances("new task menu")
    newChat.firstMatch.tap()
    try require(app.navigationBars["New Chat"], "New chat did not open.")
  }

  func testKeepsTheChatsOfAMachineThatIsOffline() async throws {
    let node = try ScratchNode()
    let thread = try await node.start("Still here")
    try await launch(node)
    let row = row(thread)
    try reach(row)

    try await node.setOnline(false)
    do {
      let offline = NSPredicate(format: "label CONTAINS 'Offline' OR label CONTAINS 'Reconnecting'")
      await fulfillment(of: [expectation(for: offline, evaluatedWith: row)], timeout: 60)
      app.tabBars.buttons["Chats"].tap()
      screenshotInBothAppearances("offline")
      // Nothing that would need the machine is offered; a pin is this phone's own.
      drag(row, by: 90)
      try require(app.buttons["Pin Still here"], "A chat cannot be pinned offline.")
      XCTAssertFalse(app.buttons["Archive Still here"].exists)
      row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
      try requireGone(app.buttons["Pin Still here"], "The row did not close.")
      drag(row, by: -330)
      XCTAssertTrue(row.isHittable, "A swipe archived or opened an offline machine's chat.")
    } catch {
      try await node.setOnline(true)
      throw error
    }
    try await node.setOnline(true)

    let archive = app.buttons["Archive Still here"]
    for _ in 0..<20 where !archive.exists {
      drag(row, by: -130)
      _ = archive.waitForExistence(timeout: 2)
    }
    XCTAssertTrue(archive.exists, "The machine did not come back.")
    screenshot("online again")
  }

  func testComesBackAfterTheSystemFrozeIt() async throws {
    let node = try ScratchNode()
    try await launch(node)
    try reach(chatRow(node))
    try await leaveAndComeBack(node) { away in
      // Told to this phone over the new connection.
      let row = row(try await node.start("After \(away)"))
      try require(row, "The list is not live again.")
    }
  }

  // MARK: Helpers

  private func launch(_ node: ScratchNode) async throws {
    launchFresh(pairingLink: try await node.pairingLink())
    try require(app.buttons["chats.new"], "The chats list never appeared.", within: 30)
  }

  private func row(_ thread: String) -> XCUIElement { app.buttons["chats.row.\(thread)"] }

  private func chip(_ title: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", title, title + ","))
      .firstMatch
  }

  /// Scrolls until the element can be used, clear of the floating button.
  private func reach(_ element: XCUIElement) throws {
    _ = element.waitForExistence(timeout: 10)
    for _ in 0..<8 {
      if element.exists, element.isHittable, element.frame.maxY < app.frame.maxY - 190 { return }
      let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.6))
      start.press(
        forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -200)),
        withVelocity: .default, thenHoldForDuration: 0.2)
    }
    try require(element, "\(element) cannot be reached.", within: 1)
  }

  /// A finger that goes sideways and lifts at rest.
  private func drag(_ row: XCUIElement, by distance: CGFloat) {
    let start = row.coordinate(
      withNormalizedOffset: CGVector(dx: distance < 0 ? 0.95 : 0.05, dy: 0.5))
    start.press(
      forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: distance, dy: 0)),
      withVelocity: .default, thenHoldForDuration: 0.3)
  }

  private func requireGone(_ element: XCUIElement, _ message: String) throws {
    if element.waitForNonExistence(timeout: 10) { return }
    screenshot("failure")
    throw Missing(errorDescription: message)
  }
}
