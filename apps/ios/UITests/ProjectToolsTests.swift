import XCTest

/// A project's tools, reached from a chat: its scripts on a real terminal.
@MainActor final class ProjectToolsTests: UITestCase {
  private func openTool(_ title: String, of chat: String) throws {
    try open(chat: chat)
    try chooseFromMenu(title)
  }

  private func chooseFromMenu(_ titles: String...) throws {
    let menu = app.buttons["thread.menu"].firstMatch
    try require(menu, "The menu is missing.")
    menu.tap()
    for title in titles {
      let item = app.buttons[title].firstMatch
      // At the largest text the menu scrolls, and what is not on screen does not exist.
      for _ in 0..<8 where !item.waitForExistence(timeout: 2) || !item.isHittable {
        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.3))
        middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: 0, dy: -150)))
      }
      try require(item, "The menu does not offer \(title).")
      item.tap()
    }
  }

  func testRunsAScriptAndStopsAnother() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Scripts", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try openTool("Run script", of: chat)

    let check = app.buttons["scripts.script.Check"]
    try require(check, "The project's scripts are missing.")
    screenshotInBothAppearances("scripts")
    try waitUntil(check, "cannot be run") { $0.isEnabled }
    check.tap()
    let status = app.staticTexts["scripts.output.status"]
    try require(status, "Running a script opened nothing.")
    try require(line("all good"), "The script printed nothing.")
    try waitUntil(status, "does not say that it ended") { $0.label.hasPrefix("Finished") }
    screenshotInBothAppearances("script output")
    app.buttons["scripts.output.close"].tap()
    try waitUntil(status, "is still there") { !$0.exists }

    app.buttons["scripts.script.Serve"].tap()
    try require(line("listening on port 4000"), "The server printed nothing.")
    screenshot("script running")
    app.buttons["scripts.output.stop"].tap()
    try waitUntil(status, "does not say that it stopped") { $0.label.hasPrefix("Finished") }
    app.buttons["Close"].firstMatch.tap()

    let run = app.buttons["scripts.run.Serve"]
    try require(run, "The run is not listed.")
    let field = app.textFields["scripts.command"]
    field.tap()
    field.typeText("echo typed here\n")
    try require(line("typed here"), "The typed command printed nothing.")
    app.buttons["Close"].firstMatch.tap()
    screenshot("scripts with runs")
  }

  func testFollowsAScriptInItsTerminal() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Serving", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try openTool("Run script", of: chat)
    let serve = app.buttons["scripts.script.Serve"]
    try require(serve, "The project's scripts are missing.")
    try waitUntil(serve, "cannot be run") { $0.isEnabled }
    serve.tap()
    try require(line("listening on port 4000"), "The server printed nothing.")
    screenshotInBothAppearances("script running with terminal")

    app.buttons["scripts.output.terminal"].tap()
    let output = app.descendants(matching: .any)["terminal.output"].firstMatch
    try require(output, "The script's terminal did not open.")
    try waitUntil(output, "is not the script's", within: 30) {
      ($0.value as? String)?.contains("listening on port 4000") == true
    }
    screenshot("script in its terminal")
    app.buttons["terminal.key.interrupt"].tap()
    try waitUntil(output, "did not stop the script", within: 30) {
      ($0.value as? String)?.contains("^C") == true
    }

    // What was stopped there is known here.
    app.navigationBars.buttons.firstMatch.tap()
    try chooseFromMenu("Run script")
    let run = app.buttons["scripts.run.Serve"]
    try require(run, "The run is not listed.")
    try waitUntil(run, "does not say that it ended") { $0.label.contains("Finished") }
  }

  func testWritesNotesAndKeepsThemWithoutTheMachine() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Notes", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try openTool("Notes", of: chat)

    let text = app.textViews["notes.text"]
    let status = app.staticTexts["notes.status"]
    try require(text, "The notes cannot be written.")
    text.tap()
    text.typeText("Ship on Friday. ")
    try waitUntil(status, "does not say that it saved") { $0.label == "Saved" }
    screenshotInBothAppearances("notes")

    try await node.setOnline(false)
    text.typeText("Ask Ann first.")
    // Leaving the app at once must not lose what was typed last.
    XCUIDevice.shared.press(.home)
    _ = app.wait(for: .runningBackground, timeout: 5)
    relaunch()
    try await node.setOnline(true)
    try openTool("Notes", of: chat)
    try require(text, "The notes are gone.")
    try waitUntil(text, "lost what was typed without the machine") {
      ($0.value as? String)?.contains("Ship on Friday. Ask Ann first.") == true
    }
    try waitUntil(status, "does not say that it saved") { $0.label == "Saved" }
  }

  func testHardwareKeyboardGoesPlaces() async throws {
    let node = try ScratchNode()
    _ = try await node.startChat("Keys", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try require(chatRow(titled: "Keys"), "The chat is not listed.")

    app.typeKey("n", modifierFlags: .command)
    try require(app.navigationBars["New Task"], "Command-N opened nothing.")
    // From the sheet: the newest chat is the first one.
    app.typeKey("1", modifierFlags: .command)
    let menu = app.buttons["thread.menu"].firstMatch
    try require(menu, "Command-1 opened no chat.")
    app.typeKey("t", modifierFlags: [.command, .shift])
    try require(app.buttons["Start terminal"], "Command-Shift-T opened no terminal.")
    app.navigationBars.buttons.firstMatch.tap()
    try require(menu, "Back from the terminal is not the chat.")
    app.typeKey("f", modifierFlags: [.command, .shift])
    let files = app.descendants(matching: .any)["files.list"].firstMatch
    try require(files, "Command-Shift-F opened no files.")
    app.navigationBars.buttons.firstMatch.tap()
    try require(menu, "Back from the files is not the chat.")
    app.typeKey("[", modifierFlags: .command)
    // A German keyboard has no such key: iOS moves the shortcut to the one in its place.
    if menu.exists { app.typeKey("ö", modifierFlags: .command) }
    try waitUntil(menu, "is still there after Command-[") { !$0.exists }
  }

  func testMovesAChatToAnotherMachine() async throws {
    try await openMoreTool(
      "Continue on another computer…", ofNewChat: "Move me", "Say hello before the move")

    let start = app.buttons["move.start"]
    try require(start, "The move has no screen.")
    screenshotInBothAppearances("move")
    try waitUntil(start, "cannot be tapped") { $0.isEnabled }
    start.tap()
    screenshot("moving")
    try waitUntil(start, "is still there", within: 90) { !$0.exists }
    let failure = app.alerts.firstMatch
    XCTAssertFalse(
      failure.waitForExistence(timeout: 2), "The move did not end well: \(failure.label)")
    try require(
      sent(containing: "Say hello before the move").firstMatch,
      "The chat did not open on the other machine.", within: 60)
    screenshot("moved")
  }

  func testCopiesAProjectToAnotherMachine() async throws {
    try await openMoreTool(
      "Copy project to another machine…", ofNewChat: "Copy me", "Say hello", withEmptyNode: true)

    let start = app.buttons["copy.start"]
    try require(start, "The copy has no screen.")
    // Nobody reaches the scratch project's remote.
    let send = app.buttons["copy.mode.Send the files"]
    try require(send, "The files cannot be sent.", within: 60)
    if !send.isHittable { app.swipeUp() }
    send.tap()
    try waitUntil(start, "cannot be tapped", within: 60) { $0.isEnabled }
    screenshotInBothAppearances("copy")

    app.swipeDown()
    app.buttons["copy.folder.change"].tap()
    let parent = app.textFields["copy.folder.parent"]
    try require(parent, "The folder cannot be changed.")
    // The field has the focus and its caret at the end; a tap would move it.
    parent.typeText("/copies")
    app.buttons["copy.folder.use"].tap()
    let path = app.staticTexts["copy.folder.path"]
    try waitUntil(path, "does not follow what was typed", within: 30) {
      $0.label.contains("/copies/")
    }
    try waitUntil(start, "cannot be tapped", within: 30) { $0.isEnabled }
    start.tap()

    try require(app.staticTexts["copy.progress"], "The copy shows no progress.", within: 30)
    screenshot("copying")
    let task = app.buttons["copy.startTask"]
    try require(task, "The copy did not end well.", within: 120)
    screenshotInBothAppearances("copied")
    task.tap()
    try waitUntil(task, "is still there") { !$0.exists }
  }

  /// Whatever ends each screen is still reached and says its words at the largest text.
  func testFitsTheLargestText() async throws {
    let node = try ScratchNode()
    let second = try await node.secondNodePairingLink()
    let chat = try await node.startChat("Large", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launchEnvironment["RYCO_PAIRING_URL"] = second
    relaunch()
    app.launchEnvironment = [:]

    try openTool("Run script", of: chat)
    let check = app.buttons["scripts.script.Check"]
    try reach(check)
    try waitUntil(check, "cannot be run") { $0.isEnabled }
    screenshot("scripts large")
    check.tap()
    try require(line("all good"), "The script printed nothing.")
    screenshot("script output large")
    let close = app.buttons["scripts.output.close"]
    try waitUntil(close, "cannot be tapped") { $0.isHittable }

    relaunch()
    try openTool("Notes", of: chat)
    try require(app.textViews["notes.text"], "The notes cannot be written.")
    screenshot("notes large")

    for (title, start) in [
      ("Continue on another computer…", "move.start"),
      ("Copy project to another machine…", "copy.start"),
    ] {
      relaunch()
      try openMore(title, of: chat)
      try require(app.buttons[start], "\(title) has no screen.", within: 30)
      screenshot("\(start) large top")
      try reach(app.buttons[start])
      screenshot("\(start) large")
    }
  }

  private func reach(_ element: XCUIElement) throws {
    try require(element, "It is missing.", within: 30)
    for _ in 0..<12 where !element.isHittable { app.swipeUp() }
    XCTAssertTrue(element.isHittable, "\(element) cannot be reached.")
  }

  /// Starts a chat, pairs a second machine and picks an action behind the menu's More.
  private func openMoreTool(_ title: String, ofNewChat name: String, _ prompt: String, withEmptyNode isEmpty: Bool = false
  ) async throws {
    let node = try ScratchNode()
    let second = try await isEmpty ? node.emptyNodePairingLink() : node.secondNodePairingLink()
    let chat = try await node.startChat(name, prompt)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    app.launchEnvironment["RYCO_PAIRING_URL"] = second
    relaunch()
    app.launchEnvironment = [:]
    try waitUntil(app.buttons["chats.machines"], "does not count both machines", within: 30) {
      $0.exists && $0.label.contains("2 machines") && $0.label.contains("All online")
    }
    try openMore(title, of: chat)
  }

  private func openMore(_ title: String, of chat: String) throws {
    try open(chat: chat)
    try chooseFromMenu("More", title)
  }

  private func line(_ text: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch
  }
}
