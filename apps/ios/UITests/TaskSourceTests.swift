import XCTest

/// Starting a task from a pull request, a branch or an issue, against a node whose project has them
/// and whose Git makes the worktree for real.
@MainActor final class TaskSourceTests: ForgeTestCase {
  func testStartsAChatFromAPullRequest() async throws {
    try await openList()
    try open(51)
    let start = app.buttons["pullrequest.start-chat"]
    try reach(start)
    start.tap()
    try require(location, "The task did not open.")
    try waitUntil(location, "does not name the pull request") { $0.label.contains("#51") }
    XCTAssertTrue(self.text(of: field).isEmpty, "The task has a text nobody wrote.")
    screenshotInBothAppearances("task from a pull request")
    try chooseAgentOfTheNode()

    let task = unique("Say hello")
    type(task)
    screenshot("task from a pull request keyboard")
    try await node.setForge("fetch", .late(6))
    app.buttons["composer.send"].tap()
    let creating = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS 'Creating the worktree' OR value CONTAINS 'Creating the worktree'")
    ).firstMatch
    try require(creating, "Nothing says that the worktree is being made.", within: 10)
    screenshotInBothAppearances("creating the worktree")
    XCTAssertEqual(self.text(of: field), task, "The text is gone before the task is safe.")
    try require(sent(containing: task).firstMatch, "The chat does not show the task.", within: 90)
    try require(replies(containing: "Hello from").firstMatch, "The agent never replied.", within: 90)
    screenshotInBothAppearances("chat from a pull request")

    // The pull request knows the chat now.
    app.navigationBars.buttons.firstMatch.tap()
    if !element("pullrequest.detail").waitForExistence(timeout: 5) {
      app.tabBars.buttons["Pull requests"].tap()
    }
    let linked = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'pullrequest.chat.'")
    ).firstMatch
    try reach(linked)
    screenshotInBothAppearances("chats of a pull request")
  }

  func testStartsFromTheMenuOfAListRow() async throws {
    try await openList()
    try reach(row(54))
    row(54).press(forDuration: 1)
    let start = app.buttons["Start a chat"]
    try require(start, "The menu did not open.")
    screenshotInBothAppearances("list menu")
    start.tap()
    try require(location, "The task did not open.")
    try waitUntil(location, "does not name the pull request") { $0.label.contains("#54") }
  }

  func testKeepsTheTaskWhenItsWorktreeCannotBeMade() async throws {
    try await openTask()
    try openPicker()
    try choose("pr:53")
    try chooseAgentOfTheNode()
    let task = unique("Say hello")
    type(task)
    try await node.setForge("fetch", .refused)
    app.buttons["composer.send"].tap()
    let failure = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS 'server is busy'")
    ).firstMatch
    let failed = failure.waitForExistence(timeout: 60)
    screenshotInBothAppearances("worktree failed")
    XCTAssertTrue(failed, "Nothing says why the task was not started.")
    XCTAssertEqual(self.text(of: field), task, "The task's text is gone.")
    XCTAssertTrue(location.label.contains("#53"), "The task lost its pull request.")

    try await node.setForge("fetch", nil)
    try waitUntil(app.buttons["composer.send"], "cannot send it again") { $0.isEnabled }
    app.buttons["composer.send"].tap()
    try require(sent(containing: task).firstMatch, "The chat does not show the task.", within: 90)
  }

  func testAsksWhatToDoWhenItFailsAfterTheScreenWasClosed() async throws {
    try await openTask()
    try openPicker()
    try choose("pr:55")
    try chooseAgentOfTheNode()
    let task = unique("Say hello")
    type(task)
    try await node.setForge("fetch", .late(8))
    app.buttons["composer.send"].tap()
    try waitUntil(location, "does not say that it is being made") {
      ($0.value as? String ?? "").contains("Creating")
    }
    app.navigationBars.buttons.firstMatch.tap()
    try require(app.buttons["chats.new"], "The screen cannot be left meanwhile.")
    screenshot("left while the worktree is made")
    // The machine names the chat after the pull request.
    try require(
      chatRow(titled: "Read prices from the new table"), "The list does not show the chat.",
      within: 90)

    // The same with a worktree that cannot be made.
    app.buttons["chats.new"].tap()
    try openPicker()
    try choose("pr:56")
    try chooseAgentOfTheNode()
    let other = unique("Say hello")
    type(other)
    try await node.setForge("fetch", .refusedAfter(5))
    app.buttons["composer.send"].tap()
    try waitUntil(location, "does not say that it is being made") {
      ($0.value as? String ?? "").contains("Creating")
    }
    app.navigationBars.buttons.firstMatch.tap()
    let question = app.alerts.firstMatch
    try require(question, "Nothing asks what to do with the task.", within: 60)
    screenshotInBothAppearances("worktree failed after leaving")
    try await node.setForge("fetch", nil)
    question.buttons["Try again"].tap()
    try require(
      chatRow(titled: "Show prices per region"), "The list does not show the chat.", within: 90)
    chatRow(titled: "Show prices per region").tap()
    try require(sent(containing: other).firstMatch, "The chat does not show the task.", within: 90)
  }

  func testChoosesASource() async throws {
    try await openTask()
    location.tap()
    try require(app.buttons["newtask.location.source"], "The sheet did not open.")
    screenshotInBothAppearances("workspace")
    app.buttons["newtask.location.source"].tap()
    try require(source("pr:51"), "The pull requests are missing.", within: 60)
    screenshotInBothAppearances("source pull requests")

    try search("voucher")
    try require(source("pr:57"), "The search does not find it.")
    try waitUntil(source("pr:51"), "matches the search") { !$0.exists }
    screenshot("source search")
    try search("nothing like this")
    let nothing = element("newtask.source.empty")
    try require(nothing, "Nothing says that there is none.", within: 40)
    screenshotInBothAppearances("source without a match")

    kind("Branch").tap()
    try require(source("branch:main"), "The branches are missing.", within: 60)
    screenshotInBothAppearances("source branches")

    kind("Issue").tap()
    try require(source("issue:500"), "The issues are missing.", within: 60)
    screenshotInBothAppearances("source issues")
    // Older than what the list holds: the host is asked.
    try search("very first order")
    let old = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'newtask.source.issue:' AND label CONTAINS 'very first'")
    ).firstMatch
    try require(old, "The host was not asked for an old one.", within: 40)
    screenshot("source issue from the host")

    kind("Jira").tap()
    let empty = element("newtask.source.empty")
    try require(empty, "Nothing says why there are no Jira items.", within: 60)
    screenshotInBothAppearances("source without Jira")

    kind("Issue").tap()
    try require(source("issue:499"), "The issues went away.", within: 40)
    source("issue:499").tap()
    try waitUntil(location, "does not name the issue") { $0.isHittable && $0.label.contains("#499") }
    screenshotInBothAppearances("task from an issue")
    // Another place takes its place.
    location.tap()
    try require(app.buttons["newtask.location.source"], "The sheet did not open.")
    screenshot("workspace with a source")
    app.buttons["newtask.location.root"].tap()
    try waitUntil(location, "still names the issue") { !$0.label.contains("#499") }
  }

  func testShowsTheLastKnownListAndWhyItCannotStart() async throws {
    try await openTask()
    try openPicker()
    try require(source("pr:51"), "The pull requests are missing.", within: 60)
    app.navigationBars.buttons.firstMatch.tap()

    // Opened again, it shows what it knows while it reads.
    try await node.setForge("pulls", .late(8))
    app.buttons["newtask.location.source"].tap()
    try require(source("pr:51"), "The known list does not show at once.", within: 3)
    screenshotInBothAppearances("source reading again")
    let note = app.staticTexts["newtask.source.note"]
    // A pull while it still reads would join that read, which succeeds.
    try waitUntil(note, "stays after the list was read", within: 60) { !$0.exists }
    try await node.setForge("pulls", .refused)
    let list = element("newtask.source.list")
    list.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.1))
      .press(
        forDuration: 0.1,
        thenDragTo: list.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.9)))
    let said = note.waitForExistence(timeout: 40)
    screenshotInBothAppearances("source refused")
    XCTAssertTrue(said, "Nothing says that the list is an old one.")
    XCTAssertTrue(source("pr:51").exists, "The known list went away.")
    try await node.setForge("pulls", nil)

    kind("Jira").tap()
    try require(
      app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'link'")).firstMatch,
      "Nothing says that the project has no Jira.", within: 60)
    screenshotInBothAppearances("source without jira")
    kind("Pull request").tap()

    try await setForgeOnline(false)
    try waitUntil(note, "does not say that the machine is away", within: 60) {
      $0.exists && $0.label.contains("Reconnect")
    }
    screenshotInBothAppearances("source offline")
    kind("Issue").tap()
    try require(element("newtask.source.empty"), "Nothing says why there are no issues.")
    screenshotInBothAppearances("source offline and unknown")
    kind("Pull request").tap()
    try choose("pr:51")
    type("Look at it")
    let why = app.staticTexts["composer.note"]
    let blocked = why.waitForExistence(timeout: 20)
    screenshotInBothAppearances("task blocked offline")
    XCTAssertTrue(blocked, "Nothing says why it cannot start.")
    XCTAssertFalse(app.buttons["composer.send"].isEnabled, "It can be sent without its machine.")
    try await setForgeOnline(true)
    try waitUntil(app.buttons["composer.send"], "stays disabled", within: 90) { $0.isEnabled }
  }

  func testSaysThatFilesComeLater() async throws {
    // Pictures go along with the first message; other files need a chat to be put into.
    let notes = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).txt")
    try "Look at the login first.".write(to: notes, atomically: true, encoding: .utf8)
    app.launchEnvironment["RYCO_PICKED_FILES"] = notes.path
    try await openTask()
    try openPicker()
    try choose("pr:51")
    type("Look at it")
    app.buttons["composer.attach"].tap()
    let files = app.buttons["Choose Files"]
    try require(files, "The attach menu did not open.")
    files.tap()
    try require(app.buttons["composer.attachment.remove"].firstMatch, "The file is missing.")
    let why = app.staticTexts["composer.note"]
    let blocked = why.waitForExistence(timeout: 20)
    screenshotInBothAppearances("task blocked by a file")
    XCTAssertTrue(blocked, "Nothing says why it cannot start.")
    XCTAssertFalse(app.buttons["composer.send"].isEnabled)
    app.buttons["composer.attachment.remove"].firstMatch.tap()
    try waitUntil(why, "still names the file") { !$0.exists || !$0.label.contains("files") }
  }

  func testFitsTheLargestText() async throws {
    try await launchPaired()
    try require(app.buttons["chats.new"], "The chats list never appeared.", within: 40)
    app.terminate()
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launch()
    try require(app.buttons["chats.new"], "The app did not start again.", within: 40)
    app.buttons["chats.new"].tap()
    try reach(location)
    location.tap()
    try require(app.buttons["newtask.location.source"], "The sheet did not open.")
    screenshotInBothAppearances("largest text workspace")
    try reach(app.buttons["newtask.location.source"])
    app.buttons["newtask.location.source"].tap()
    try require(source("pr:51"), "The pull requests are missing.", within: 60)
    screenshotInBothAppearances("largest text source")
    kind("Branch").tap()
    try require(source("branch:main"), "The branches are missing.", within: 60)
    app.scrollViews["newtask.source.list"].swipeUp()
    screenshot("largest text source branches")
    kind("Pull request").tap()
    try choose("pr:57")
    try reach(location)
    screenshotInBothAppearances("largest text task")
  }

  // MARK: Helpers

  private var field: XCUIElement { app.textViews["composer.text"] }
  private var location: XCUIElement { app.buttons["newtask.location"] }

  private func source(_ id: String) -> XCUIElement { app.buttons["newtask.source.\(id)"] }

  private func kind(_ label: String) -> XCUIElement {
    element("newtask.source.kinds").buttons[label].firstMatch
  }

  private func openTask() async throws {
    try await launchPaired()
    try require(app.buttons["chats.new"], "The chats list never appeared.", within: 40)
    app.buttons["chats.new"].tap()
    try require(location, "The task did not open.", within: 40)
  }

  private func openPicker() throws {
    try waitUntil(location, "is not enabled", within: 40) { $0.exists && $0.isEnabled }
    location.tap()
    let entry = app.buttons["newtask.location.source"]
    try require(entry, "The sheet did not open.")
    entry.tap()
  }

  private func choose(_ id: String) throws {
    let list = app.scrollViews["newtask.source.list"]
    try require(list, "The list is missing.", within: 60)
    let end = Date.now.addingTimeInterval(60)
    // The rows below the screen are not made before they are needed.
    while !(source(id).exists && source(id).isHittable), Date.now < end {
      if !source(id).waitForExistence(timeout: 3) || !source(id).isHittable { list.swipeUp() }
    }
    try require(source(id), "\(id) is not listed.", within: 1)
    source(id).tap()
    try waitUntil(location, "is still covered") { $0.isHittable }
  }

  private func type(_ text: String) {
    if !field.hasFocus { field.tap() }
    field.typeText(text)
  }

  private func search(_ words: String) throws {
    let search = app.textFields["newtask.source.search"].firstMatch
    try require(search, "There is nothing to search with.")
    if !search.hasFocus { search.tap() }
    let held = self.text(of: search)
    search.typeText(
      String(repeating: XCUIKeyboardKey.delete.rawValue, count: held.count) + words)
  }
}
