import XCTest

/// Starting tasks and chats, against a real node.
@MainActor final class NewTaskTests: UITestCase {
  func testStartsATaskInAProjectAndOpensItsChat() async throws {
    try await launchPaired()
    app.buttons["chats.new"].tap()
    try require(app.navigationBars["New Task"], "The screen did not open.")
    try waitUntil(project, "does not show the project") { $0.label.contains("Demo project") }
    XCTAssertTrue(machine.exists)
    XCTAssertTrue(location.label.contains("Project root"), location.label)
    try waitUntil(app.buttons["composer.model"], "is not enabled") { $0.exists && $0.isEnabled }
    XCTAssertFalse(app.buttons["composer.send"].isEnabled, "An empty task can be sent.")
    screenshotInBothAppearances("new task")
    try chooseAgentOfTheNode()

    let task = unique("Say hello")
    type(task)
    // The keyboard is up: everything that can be chosen is still in reach.
    for control in [project, machine, location, app.buttons["composer.model"], send] {
      XCTAssertTrue(control.isHittable, "\(control) is out of reach over the keyboard.")
      XCTAssertGreaterThanOrEqual(control.frame.minY, app.navigationBars.firstMatch.frame.maxY)
    }
    screenshotInBothAppearances("new task keyboard")
    try tapSend(within: 40)
    try require(sent(containing: task).firstMatch, "The chat does not show the task.", within: 60)
    XCTAssertFalse(app.navigationBars["New Task"].exists, "The screen stayed open.")
    try require(replies(containing: "Hello from").firstMatch, "The agent never replied.", within: 60)
    screenshot("new task started")
    app.navigationBars.buttons.firstMatch.tap()
    try require(chatRow(titled: task), "The list does not show the task.")
  }

  /// Codex, the default, is turned off on this machine: a task that opened on it never got a reply.
  func testOpensOnAModelWhoseAgentIsTurnedOn() async throws {
    try await launchPaired()
    app.buttons["chats.new"].tap()
    let model = app.buttons["composer.model"]
    try waitUntil(model, "is not enabled", within: 40) { $0.exists && $0.isEnabled }
    screenshot("new task default model")
    model.tap()
    let tabs = app.buttons.matching(identifier: "composer.models.tab")
    try require(
      tabs.matching(NSPredicate(format: "label CONTAINS 'Cursor'")).firstMatch,
      "The picker does not offer the node's agent.")
    XCTAssertFalse(
      tabs.matching(NSPredicate(format: "label CONTAINS[c] 'codex'")).firstMatch.exists,
      "An agent that is turned off is offered.")
    tapTitle()
    let task = unique("Say hello")
    type(task)
    try tapSend(within: 40)
    try require(replies(containing: "Hello from").firstMatch, "The agent never replied.", within: 60)
  }

  func testChoosesTheMachineATaskRunsOn() async throws {
    let node = try await launchPaired()
    app.launchEnvironment["RYCO_PAIRING_URL"] = try await node.secondNodePairingLink()
    relaunch()
    app.launchEnvironment = [:]
    try waitUntil(app.buttons["chats.machines"], "does not count both machines", within: 40) {
      $0.exists && $0.label.contains("2 machines") && $0.label.contains("All online")
    }
    app.buttons["chats.new"].tap()
    try waitUntil(project, "does not show the project") {
      $0.exists && $0.label.contains("Demo project")
    }
    let task = unique("Say hello")
    type(task)
    machine.tap()
    // Both have this Mac's name.
    let rows = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Direct'"))
    try waitUntil(rows.element(boundBy: 1), "is not offered") { $0.exists }
    screenshotInBothAppearances("new task machines")
    let other = rows.element(boundBy: 0).isSelected ? 1 : 0
    XCTAssertFalse(rows.element(boundBy: other).isSelected)
    rows.element(boundBy: other).tap()
    try requireGone(rows.firstMatch, "The machines stayed open.")
    XCTAssertTrue(text(of: field).contains(task), "What was written went away.")
    machine.tap()
    try waitUntil(rows.element(boundBy: other), "was not chosen") { $0.exists && $0.isSelected }
    rows.element(boundBy: 1 - other).tap()
    try requireGone(rows.firstMatch, "The machines stayed open.")

    // One that is away says so, and takes the task once it is back.
    try await node.setOnline(false)
    addTeardownBlock { try? await node.setOnline(true) }
    machine.tap()
    let online = rows.firstMatch
    try require(online, "The machine that is there is not offered.")
    let away = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Offline'")).firstMatch
    try waitUntil(away, "is not listed as away", within: 60) { $0.exists }
    XCTAssertLessThan(online.frame.minY, away.frame.minY, "The machine that is away comes first.")
    screenshotInBothAppearances("new task machine away")
    away.tap()
    try waitUntil(machine, "does not say that it is away") {
      ($0.value as? String).map { $0 != "Connected" } ?? false
    }
  }

  func testStartsAChatWithoutAProject() async throws {
    try await launchPaired()
    app.buttons["chats.new"].press(forDuration: 1)
    let newChat = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'New chat'")).firstMatch
    try require(newChat, "The menu did not open.")
    newChat.tap()
    try require(app.navigationBars["New Chat"], "The screen did not open.")
    try waitUntil(project, "does not say that there is none") { $0.label.contains("No project") }
    XCTAssertFalse(location.exists, "A chat without a project has no checkout to choose.")
    screenshotInBothAppearances("new chat")
    try chooseAgentOfTheNode()
    let message = unique("Say hello")
    type(message)
    try tapSend(within: 40)
    try require(sent(containing: message).firstMatch, "The chat does not show it.", within: 60)
    try require(replies(containing: "Hello from").firstMatch, "The agent never replied.", within: 60)
  }

  func testChoosesWhereATaskWorks() async throws {
    try await launchPaired()
    app.buttons["chats.new"].tap()
    try waitUntil(project, "does not show the project") {
      $0.exists && $0.label.contains("Demo project")
    }

    project.tap()
    let search = app.textFields["Search projects"]
    try require(search, "The projects did not open.")
    screenshotInBothAppearances("new task projects")
    let demo = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Demo project'"))
      .firstMatch
    XCTAssertTrue(demo.exists, "The project is not listed.")
    app.buttons["New project"].tap()
    let path = app.textFields["newtask.field.project-path"]
    try require(path, "There is nowhere to name the new project's folder.")
    XCTAssertFalse(send.isEnabled)
    XCTAssertTrue(search.waitForNonExistence(timeout: 10), "The projects stayed open.")
    // It is what has to be written next, in sight over the keyboard and the composer.
    try waitUntil(path, "does not take the text") {
      $0.value(forKey: "hasKeyboardFocus") as? Bool == true
    }
    XCTAssertLessThan(path.frame.maxY, field.frame.minY, "The composer covers the folder.")
    path.typeText("/tmp/somewhere")
    try waitUntil(app.textFields["newtask.field.project-title"], "does not propose a name") {
      $0.placeholderValue == "somewhere"
    }
    screenshotInBothAppearances("new task new project")

    project.tap()
    try require(demo, "The projects did not open again.")
    demo.tap()
    try waitUntil(project, "did not change back") { $0.label.contains("Demo project") }

    machine.tap()
    try require(app.buttons["Manage machines…"], "The machines did not open.")
    screenshotInBothAppearances("new task machines")
    tapTitle()
    try waitUntil(location, "is covered") { $0.exists && $0.isHittable }

    location.tap()
    let worktree = app.buttons["newtask.location.new-worktree"]
    try require(worktree, "The workspace did not open.")
    worktree.tap()
    let branch = app.textFields["newtask.field.new-branch"]
    try waitUntil(branch, "has no proposal") { ($0.value as? String)?.isEmpty == false }
    let base = app.textFields["newtask.field.base-branch"]
    // The sheet grows for the two names.
    try waitUntil(base, "stays at the bottom") { $0.exists && $0.frame.maxY < 600 }
    base.tap()
    base.typeText("develop")
    XCTAssertTrue(base.isHittable, "The keyboard hides the field.")
    screenshotInBothAppearances("new task workspace")
    app.buttons["shell.done"].tap()
    try waitUntil(location, "does not show the worktree") {
      $0.label.contains("New worktree") && ($0.value as? String)?.contains("develop") == true
    }
    screenshotInBothAppearances("new task worktree")
  }

  func testKeepsATaskWhileTheMachineIsAwayAndSendsWhatItWasChangedTo() async throws {
    let node = try await launchPaired()
    try await node.setOnline(false)
    addTeardownBlock { try? await node.setOnline(true) }
    app.buttons["chats.new"].tap()
    try waitUntil(app.staticTexts["composer.note"], "does not say that the task waits", within: 60) {
      $0.exists && $0.label.contains("is not connected")
    }
    try chooseAgentOfTheNode()
    let first = unique("Before")
    type(first)
    screenshotInBothAppearances("new task offline")
    try tapSend(within: 40)
    let card = app.staticTexts["launch.status"]
    try require(card, "The waiting task is not shown.")
    XCTAssertTrue(card.label.contains("Queued"), card.label)
    XCTAssertTrue(app.staticTexts["launch.prompt"].label.contains(first))
    screenshotInBothAppearances("new task queued")

    // It is there after the app was ended, and on the list.
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    relaunch()
    let waiting = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'chats.waiting.'")
    ).firstMatch
    try require(waiting, "The list does not show the waiting task.", within: 60)
    screenshotInBothAppearances("new task waiting")
    waiting.tap()
    let edit = app.buttons["launch.edit"]
    try require(edit, "The waiting task cannot be changed.")
    edit.tap()
    try waitUntil(field, "does not hold the task") { $0.exists && $0.value as? String == first }
    let changed = unique(" and after")
    type(changed)
    try tapSend(within: 40)
    try waitUntil(app.staticTexts["launch.prompt"], "does not show the change") {
      $0.exists && $0.label.contains(changed)
    }

    try await node.setOnline(true)
    try require(sent(containing: changed).firstMatch, "The task never went out.", within: 90)
    XCTAssertEqual(sent(containing: first).count, 1, "The task was sent twice.")
    try require(replies(containing: "Hello from").firstMatch, "The agent never replied.", within: 60)
    app.navigationBars.buttons.firstMatch.tap()
    try require(app.buttons["chats.new"], "The list did not come back.")
    XCTAssertTrue(waiting.waitForNonExistence(timeout: 10), "The list still says it waits.")
  }

  func testALinkFillsTheTaskIn() async throws {
    let node = try await launchPaired()
    openLink(
      "tasks/new?environmentId=\(node.environmentID)&prompt=Write%20a%20test&provider=cursor"
        + "&model=gpt-5.4")
    try waitUntil(field, "does not hold the link's prompt", within: 40) {
      $0.exists && $0.value as? String == "Write a test"
    }
    try waitUntil(app.buttons["composer.model"], "does not show the link's model") {
      $0.label.contains("GPT-5.4")
    }
    let dismiss = app.buttons["newtask.notice.dismiss"]
    try require(dismiss, "Nothing says that this came from a link.")
    screenshotInBothAppearances("new task link")
    dismiss.tap()
    XCTAssertTrue(dismiss.waitForNonExistence(timeout: 10), "The notice stayed.")
    XCTAssertTrue(send.isEnabled)
    app.buttons["shell.close"].tap()
    try require(app.buttons["chats.new"], "The screen did not close.")
    XCTAssertTrue(field.waitForNonExistence(timeout: 10))
  }

  /// At the largest size the choices scroll, and the composer stays.
  func testFitsTheLargestText() async throws {
    app.launchEnvironment = [:]
    let node = try ScratchNode()
    let link = try await node.pairingLink()
    launchFresh(pairingLink: link)
    try require(app.buttons["chats.new"], "The chats list never appeared.", within: 30)
    app.terminate()
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL",
    ]
    app.launch()
    try require(app.buttons["chats.new"], "The chats list never appeared.", within: 30)
    app.buttons["chats.new"].tap()
    try waitUntil(project, "does not show the project") {
      $0.exists && $0.label.contains("Demo project")
    }
    screenshot("new task largest text")
    type("Hello")
    XCTAssertTrue(send.isHittable)
    screenshot("new task largest text keyboard")

    try await node.setOnline(false)
    addTeardownBlock { try? await node.setOnline(true) }
    try waitUntil(app.staticTexts["composer.note"], "does not say that the task waits", within: 60) {
      $0.exists && $0.label.contains("is not connected")
    }
    screenshot("new task largest text offline")
    try tapSend(within: 40)
    try require(app.buttons["launch.remove"], "The waiting task is not shown.")
    screenshot("new task largest text queued")
    app.navigationBars.buttons.firstMatch.tap()
    let waiting = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'chats.waiting.'")
    ).firstMatch
    try require(waiting, "The list does not show the waiting task.")
    screenshot("new task largest text waiting")
  }

  // MARK: Helpers

  private var field: XCUIElement { app.textViews["composer.text"] }
  private var send: XCUIElement { app.buttons["composer.send"] }
  private var project: XCUIElement { app.buttons["newtask.project"] }
  private var machine: XCUIElement { app.buttons["newtask.machine"] }
  private var location: XCUIElement { app.buttons["newtask.location"] }

  @discardableResult
  private func launchPaired() async throws -> ScratchNode {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try require(app.buttons["chats.new"], "The chats list never appeared.", within: 30)
    // Not scrolled to: a new chat appears at the top.
    let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chats.row.'"))
    try require(row.firstMatch, "The list shows no chats.", within: 30)
    return node
  }

  private func type(_ text: String) {
    if !field.hasFocus { field.tap() }
    field.typeText(text)
  }
}
