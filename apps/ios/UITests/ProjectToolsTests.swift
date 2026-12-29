import XCTest

/// A project's tools, reached from a chat: its scripts on a real terminal.
@MainActor final class ProjectToolsTests: UITestCase {
  private func openTool(_ title: String, of chat: String) throws {
    try open(chat: chat)
    let menu = app.buttons["thread.menu"].firstMatch
    try require(menu, "The menu is missing.")
    menu.tap()
    let item = app.buttons[title].firstMatch
    try require(item, "The menu does not offer \(title).")
    item.tap()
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
    field.typeText("echo typed here")
    app.buttons["scripts.command.run"].tap()
    try require(line("typed here"), "The typed command printed nothing.")
    app.buttons["Close"].firstMatch.tap()
    screenshot("scripts with runs")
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
    let chat = try await node.startChat("Keys", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try require(app.staticTexts[chat].firstMatch, "The chat is not listed.")

    app.typeKey("n", modifierFlags: .command)
    try require(app.navigationBars["New Task"], "Command-N opened nothing.")
    // From the sheet: the newest chat is the first one.
    app.typeKey("1", modifierFlags: .command)
    let menu = app.buttons["thread.menu"].firstMatch
    try require(menu, "Command-1 opened no chat.")
    app.typeKey("[", modifierFlags: .command)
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
    try require(
      sent(containing: "Say hello before the move").firstMatch,
      "The chat did not open on the other machine.", within: 60)
    screenshot("moved")
  }

  func testCopiesAProjectToAnotherMachine() async throws {
    try await openMoreTool(
      "Copy project to another machine…", ofNewChat: "Copy me", "Say hello")

    let start = app.buttons["copy.start"]
    try require(start, "The copy has no screen.")
    try waitUntil(start, "cannot be tapped", within: 60) { $0.isEnabled }
    screenshotInBothAppearances("copy")

    // The suggested folder is the original's own place, so this Mac's copy needs another one.
    app.buttons["copy.folder.change"].tap()
    let parent = app.textFields["copy.folder.parent"]
    try require(parent, "The folder cannot be changed.")
    parent.tap()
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

  /// Starts a chat, pairs a second machine and picks an action behind the menu's More.
  private func openMoreTool(_ title: String, ofNewChat name: String, _ prompt: String)
    async throws
  {
    let node = try ScratchNode()
    let second = try await node.secondNodePairingLink()
    let chat = try await node.startChat(name, prompt)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    app.launchEnvironment["RYCO_PAIRING_URL"] = second
    relaunch()
    app.launchEnvironment = [:]
    try require(app.staticTexts["2 online"], "The second machine is not connected.", within: 30)
    try open(chat: chat)
    app.buttons["thread.menu"].firstMatch.tap()
    let more = app.buttons["More"].firstMatch
    try require(more, "The menu has no more actions.")
    more.tap()
    let item = app.buttons[title].firstMatch
    try require(item, "The menu does not offer \(title)")
    item.tap()
  }

  private func line(_ text: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch
  }
}
