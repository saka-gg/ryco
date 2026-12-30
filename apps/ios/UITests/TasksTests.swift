import XCTest

/// The person's own tasks, against a real node. Tests share it, so each names its tasks.
@MainActor final class TasksTests: UITestCase {
  func testShowsTheTasksByDueDayAndFiltersThem() async throws {
    let node = try ScratchNode()
    let (late, soon, loose) = (unique("Pay the bill"), unique("Review the draft"), unique("Tidy up"))
    try await node.addTask(
      .init(
        title: late, priority: "urgent", dueAt: day(-2),
        links: [.init(url: "https://github.com/demo/demo/pull/12")], inProject: true))
    try await node.addTask(.init(title: soon, priority: "high", dueAt: day(3), inProject: true))
    try await node.addTask(.init(title: loose))
    try await openTasks(of: node)

    try require(row(late), "The overdue task is not listed.", within: 40)
    XCTAssertTrue(row(late).label.contains("urgent"), row(late).label)
    XCTAssertTrue(row(late).label.contains("Overdue"), row(late).label)
    XCTAssertTrue(row(late).label.contains("Demo project"), row(late).label)
    try show(row(soon))
    XCTAssertTrue(row(soon).label.contains("high priority"), row(soon).label)
    try show(row(loose))
    let headings = ["Today", "Upcoming", "No date"].map { app.staticTexts[$0].firstMatch }
    scrollToTop()
    for heading in headings { try show(heading) }
    scrollToTop()
    screenshotInBothAppearances("tasks list")

    // Only what is in the project.
    app.buttons["tasks.filter-project"].tap()
    let project = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Demo project'"))
      .firstMatch
    try require(project, "The project is not offered.")
    screenshotInBothAppearances("tasks project filter")
    project.tap()
    XCTAssertTrue(row(loose).waitForNonExistence(timeout: 10), "A task without a project stayed.")
    try require(row(late), "The project's task went away.")
    // The filter is kept.
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    relaunch()
    try openTab()
    try require(row(late), "The project's task is not back.", within: 40)
    XCTAssertFalse(row(loose).exists, "The filter was forgotten.")
    app.buttons["tasks.filter-project"].tap()
    app.buttons["All projects"].firstMatch.tap()
    try show(row(loose))

    // Only what the words are in.
    app.buttons["tasks.search"].tap()
    let search = app.textFields["tasks.search.field"]
    try require(search, "There is nowhere to search.")
    search.typeText(String(soon.suffix(6)))
    XCTAssertTrue(row(late).waitForNonExistence(timeout: 10), "Another task still shows.")
    try require(row(soon), "The task was not found.")
    screenshotInBothAppearances("tasks search")
    app.buttons["tasks.search.cancel"].tap()
    try require(row(late), "The list did not come back.")
    XCTAssertTrue(app.buttons["tasks.search"].isHittable)
  }

  func testCapturesTasksOneAfterTheOtherAndOpensOne() async throws {
    let node = try ScratchNode()
    try await openTasks(of: node)
    try require(app.buttons["tasks.new"], "A task cannot be added.", within: 30)
    app.buttons["tasks.new"].tap()
    let title = field("tasks.capture.title")
    try waitUntil(title, "does not take the text") {
      $0.exists && $0.value(forKey: "hasKeyboardFocus") as? Bool == true
    }
    XCTAssertFalse(app.buttons["tasks.capture.add"].isEnabled, "An empty task can be added.")
    screenshotInBothAppearances("tasks capture")
    let (first, second) = (unique("Call the bank"), unique("Order paper"))
    title.typeText("\(first) @tomorrow")
    try waitUntil(app.buttons["tasks.capture.due"], "does not show the typed day") {
      $0.value as? String == "Tomorrow"
    }
    // Return adds it, and the field is ready for the next.
    title.typeText("\n")
    try require(app.staticTexts["tasks.capture.added"], "Nothing says that it was added.")
    // At once, so that the next one can be typed right after it.
    title.typeText(second)
    XCTAssertEqual(title.value as? String, second)
    app.buttons["tasks.capture.priority"].tap()
    let urgent = app.buttons["Urgent"]
    try require(urgent, "The priorities did not open.")
    urgent.tap()
    try waitUntil(app.buttons["tasks.capture.priority"], "does not show the choice") {
      $0.value as? String == "Urgent"
    }
    screenshotInBothAppearances("tasks capture filled")
    app.buttons["tasks.capture.details"].tap()

    let name = field("task.title")
    try waitUntil(name, "does not show the task") { $0.exists && $0.value as? String == second }
    XCTAssertFalse(title.exists, "The capture stayed open.")
    app.buttons["shell.close"].tap()
    try show(row(first))
    XCTAssertTrue(row(first).label.contains("Due tomorrow"), row(first).label)
    try show(row(second))
    XCTAssertTrue(row(second).label.contains("urgent"), row(second).label)
  }

  /// What went wrong shows over the open card and the open sheet, which stay.
  func testSaysWhatDidNotWorkWhereItWasAsked() async throws {
    let node = try ScratchNode()
    let task = unique("Water the plants")
    try await node.addTask(.init(title: task, dueAt: day(0)))
    try await openTasks(of: node)
    try show(row(task))
    row(task).tap()
    let list = app.scrollViews["task.detail"]
    let addLink = app.buttons["task.add-link"]
    try require(list, "The task did not open.")
    try show(addLink, in: list)
    addLink.tap()
    let paste = app.buttons["Paste a URL or key"]
    try require(paste, "The kinds of links did not open.")
    paste.tap()
    let link = app.alerts.textFields.firstMatch
    try require(link, "Nothing asks for the link.")
    link.typeText("no link at all")
    app.alerts.buttons["Add"].tap()
    let alert = app.alerts.firstMatch
    XCTAssertTrue(link.waitForNonExistence(timeout: 10), "The question stayed open.")
    try require(alert, "Nothing says that it is no link.")
    screenshotInBothAppearances("task link refused")
    alert.buttons.firstMatch.tap()
    XCTAssertTrue(alert.waitForNonExistence(timeout: 10))
    XCTAssertTrue(list.exists, "The message closed the sheet.")
    app.buttons["shell.close"].tap()
    XCTAssertTrue(list.waitForNonExistence(timeout: 10))

    app.buttons["tasks.new"].tap()
    let title = field("tasks.capture.title")
    try require(title, "The capture did not open.")
    try await node.setOnline(false)
    addTeardownBlock { try? await node.setOnline(true) }
    try await Task.sleep(for: .seconds(3))
    title.typeText("Buy soil\n")
    try require(alert, "Nothing says that it was not added.", within: 60)
    screenshotInBothAppearances("tasks capture refused")
    alert.buttons.firstMatch.tap()
    XCTAssertTrue(alert.waitForNonExistence(timeout: 10))
    XCTAssertTrue(title.exists, "The message closed the capture.")
  }

  func testEditsATaskAndCompletesIt() async throws {
    let node = try ScratchNode()
    let old = unique("Wrte the report")
    try await node.addTask(.init(title: old, notes: "Two pages.", inProject: true))
    app.launchEnvironment["RYCO_PICKED_FILES"] = try files()
    try await openTasks(of: node)
    try show(row(old))
    row(old).tap()

    let (title, notes) = (field("task.title"), field("task.notes"))
    try waitUntil(title, "does not show the task", within: 30) { $0.value as? String == old }
    XCTAssertEqual(notes.value as? String, "Two pages.")
    screenshotInBothAppearances("task detail")
    // At the end of the text.
    title.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.9)).tap()
    title.typeText(" today")
    title.typeText("\n")
    try waitUntil(title, "was not changed") { $0.value as? String == "\(old) today" }
    XCTAssertFalse(app.keyboards.firstMatch.exists, "Return did not end the edit.")
    notes.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.9)).tap()
    notes.typeText(" With a table.")

    let list = app.scrollViews["task.detail"]
    let urgent = app.segmentedControls.buttons["Urgent"].firstMatch
    // `typeText` makes the keyboard go and come back, and the sheet grows with it: a tap in between
    // hits what was there before.
    try await Task.sleep(for: .seconds(2))
    try show(urgent, in: list)
    urgent.tap()
    try waitUntil(urgent, "was not chosen") { $0.isSelected }
    let due = app.buttons["task.due"]
    try show(due, in: list)
    due.tap()
    let tomorrow = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'task.due.'"))
      .matching(NSPredicate(format: "label == 'Tomorrow'")).firstMatch
    try show(tomorrow, in: list)
    tomorrow.tap()
    try waitUntil(due, "does not show the day") { $0.value as? String == "Tomorrow" }
    screenshotInBothAppearances("task detail due")
    due.tap()

    let addLink = app.buttons["task.add-link"]
    try show(addLink, in: list)
    addLink.tap()
    let paste = app.buttons["Paste a URL or key"]
    try require(paste, "The kinds of links did not open.")
    paste.tap()
    let link = app.alerts.textFields.firstMatch
    try require(link, "Nothing asks for the link.")
    link.typeText("https://github.com/demo/demo/issues/7")
    screenshotInBothAppearances("task add link")
    app.alerts.buttons["Add"].tap()
    try require(app.buttons["task.link.issue"], "The link was not added.")

    let addFiles = app.buttons["task.add-files"]
    try show(addFiles, in: list)
    addFiles.tap()
    let choose = app.buttons["Choose Files"]
    try require(choose, "The sources did not open.")
    choose.tap()
    let picture = app.descendants(matching: .any)["task.file.image"].firstMatch
    try require(picture, "The picture did not arrive.", within: 40)
    try show(app.buttons["task.delete"], in: list)
    screenshotInBothAppearances("task detail links and files")
    // Asked over the sheet.
    app.buttons["Remove picture.png"].tap()
    let remove = app.alerts.buttons.element(boundBy: 1)
    try require(app.alerts.firstMatch, "Nothing asks before the file goes.")
    XCTAssertTrue(list.exists, "The question closed the sheet.")
    screenshotInBothAppearances("task remove file")
    XCTAssertTrue(app.alerts.buttons["Cancel"].exists)
    (remove.label == "Cancel" ? app.alerts.buttons.element(boundBy: 0) : remove).tap()
    XCTAssertTrue(picture.waitForNonExistence(timeout: 20), "The file stayed.")

    app.buttons["shell.close"].tap()
    let new = "\(old) today"
    try show(row(new))
    XCTAssertTrue(row(new).label.contains("urgent"), row(new).label)
    XCTAssertTrue(row(new).label.contains("Due tomorrow"), row(new).label)

    // Done, taken back, and done again.
    let complete = check("Complete \(new)")
    complete.tap()
    let undo = app.buttons["Undo"]
    try require(undo, "The change cannot be taken back.")
    // Once: it goes away by itself.
    screenshot("tasks completed")
    undo.tap()
    try require(complete, "It was not taken back.")
    try show(row(new))
    complete.tap()
    let reopen = check("Reopen \(new)")
    try show(app.staticTexts["Done"].firstMatch)
    try show(reopen)
    screenshotInBothAppearances("tasks done")
    // The node has all of it.
    relaunch()
    try openTab()
    try show(reopen, within: 60)
    row(new).tap()
    try waitUntil(notes, "were not saved", within: 30) {
      $0.exists && $0.value as? String == "Two pages. With a table."
    }
    try require(app.buttons["task.link.issue"], "The link was not saved.")
    field("task.check").tap()
    app.buttons["shell.close"].tap()
    try show(row(new))
    try require(complete, "It was not reopened.")
  }

  func testDeletesATaskOnceAsked() async throws {
    let node = try ScratchNode()
    let (first, second) = (unique("Drop this"), unique("Drop that"))
    try await node.addTask(.init(title: first, dueAt: day(0)))
    try await node.addTask(.init(title: second, dueAt: day(0)))
    try await openTasks(of: node)
    try show(row(first))
    row(first).press(forDuration: 1)
    let delete = app.buttons["Delete task"]
    try require(delete, "The menu did not open.")
    delete.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Nothing asks first.")
    screenshotInBothAppearances("tasks delete")
    alert.buttons["Cancel"].tap()
    XCTAssertTrue(row(first).waitForExistence(timeout: 10), "It was deleted all the same.")

    // From its sheet.
    try show(row(second))
    row(second).tap()
    let list = app.scrollViews["task.detail"]
    try require(list, "The task did not open.")
    let button = app.buttons["task.delete"]
    try show(button, in: list)
    button.tap()
    try require(alert, "Nothing asks first over the sheet.")
    XCTAssertTrue(list.exists, "The question closed the sheet.")
    alert.buttons.matching(NSPredicate(format: "label != 'Cancel'")).firstMatch.tap()
    XCTAssertTrue(list.waitForNonExistence(timeout: 20), "The sheet stayed open.")
    XCTAssertTrue(row(second).waitForNonExistence(timeout: 20), "The task is still listed.")
    XCTAssertTrue(row(first).exists)
  }

  func testStartsAChatFromATask() async throws {
    let node = try ScratchNode()
    let task = unique("Say hello")
    try await node.addTask(.init(title: task, notes: "In one line.", dueAt: day(0), inProject: true))
    try await openTasks(of: node)
    try show(row(task))
    row(task).tap()
    let start = app.buttons["task.start"]
    try require(start, "A chat cannot be started.", within: 30)
    start.tap()
    try require(app.navigationBars["New Task"], "The screen did not open.")
    let message = app.textViews["composer.text"].firstMatch
    try waitUntil(message, "does not hold the task", within: 40) {
      ($0.value as? String)?.contains(task) == true
    }
    XCTAssertTrue((message.value as? String)?.contains("In one line.") == true)
    try waitUntil(app.buttons["newtask.project"], "does not show the project") {
      $0.label.contains("Demo project")
    }
    screenshotInBothAppearances("tasks start chat")
    try chooseAgentOfTheNode()
    try tapSend(within: 40)
    try require(sent(containing: task).firstMatch, "The chat does not show the task.", within: 60)
    XCTAssertFalse(app.navigationBars["New Task"].exists, "The screen stayed open.")
    try require(replies(containing: "Hello from").firstMatch, "The agent never replied.", within: 60)

    // The task knows its chat.
    app.navigationBars.buttons.firstMatch.tap()
    try show(row(task))
    let chat = app.buttons["Open the chat of \(task)"]
    try require(chat, "The row does not offer the chat.", within: 30)
    screenshotInBothAppearances("tasks with a chat")
    row(task).tap()
    try require(app.buttons["task.open-chat"], "The task does not offer its chat.")
    XCTAssertTrue(app.buttons["task.start-another"].exists)
    screenshotInBothAppearances("task detail with a chat")
    app.buttons["task.open-chat"].tap()
    try require(sent(containing: task).firstMatch, "The chat did not open.", within: 30)
  }

  /// A task whose chats show together, with one chat linked to it.
  func testGroupsTheChatsOfATask() async throws {
    let node = try ScratchNode()
    let chat = unique("Linked chat")
    let thread = try await node.start(chat)
    let task = unique("Ship it")
    try await node.addTask(.init(title: task, dueAt: day(0)))
    try await openTasks(of: node)
    try show(row(task))
    row(task).tap()
    let list = app.scrollViews["task.detail"]
    try require(list, "The task did not open.")
    let listed = app.segmentedControls.buttons["Listed"]
    try show(listed, in: list)
    listed.tap()
    let edit = app.buttons["task.group.edit"]
    try require(edit, "The group's threads cannot be chosen.")
    try show(edit, in: list)
    edit.tap()
    let search = app.textFields["task.group.search"]
    try show(search, in: list)
    search.tap()
    search.typeText(chat)
    let suggestion = app.buttons.matching(identifier: "task.group.suggestion").firstMatch
    try waitUntil(suggestion, "is not the chat") { $0.exists && $0.label.contains(chat) }
    screenshotInBothAppearances("task group editor")
    try show(suggestion, in: list)
    suggestion.tap()
    try require(app.buttons["Unlink \(chat) from task"], "The chat was not linked.")
    app.buttons["shell.close"].tap()

    app.segmentedControls.buttons["Thread groups"].tap()
    let group = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'tasks.group.' AND label CONTAINS %@", task)
    ).firstMatch
    try show(group)
    group.tap()
    let member = app.buttons.matching(identifier: "tasks.member")
      .matching(NSPredicate(format: "label CONTAINS %@", chat)).firstMatch
    try require(member, "The group does not show its chat.")
    screenshotInBothAppearances("tasks groups")
    member.tap()
    try require(sent(containing: "Say hello").firstMatch, "The chat did not open.", within: 30)
    XCTAssertFalse(thread.isEmpty)
  }

  func testShowsTheTasksAsTheyWereWhileTheMachineIsAway() async throws {
    let node = try ScratchNode()
    let task = unique("Read the letter")
    try await node.addTask(.init(title: task, notes: "It is on the table.", dueAt: day(0)))
    try await openTasks(of: node)
    try show(row(task))
    // Saved a moment after they were read.
    try await Task.sleep(for: .seconds(3))
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    try await node.setOnline(false)
    addTeardownBlock { try? await node.setOnline(true) }
    relaunch()
    try openTab()
    try show(row(task), within: 60)
    try require(app.descendants(matching: .any)["tasks.offline"].firstMatch, "Nothing says so.", within: 40)
    XCTAssertFalse(check("Complete \(task)").isEnabled, "It can be completed.")
    screenshotInBothAppearances("tasks offline")
    row(task).tap()
    let notes = field("task.notes")
    try require(notes, "The task did not open.")
    XCTAssertEqual(notes.value as? String, "It is on the table.")
    XCTAssertFalse(app.buttons["task.start"].exists)
    screenshotInBothAppearances("task detail offline")
    app.buttons["shell.close"].tap()
    try await node.setOnline(true)
    try waitUntil(check("Complete \(task)"), "cannot be completed again", within: 90) {
      $0.exists && $0.isEnabled
    }
  }

  func testFitsTheLargestText() async throws {
    let node = try ScratchNode()
    let task = unique("Prepare the slides for the meeting on Monday")
    try await node.addTask(
      .init(
        title: task, notes: "Ten slides at most.", priority: "urgent", dueAt: day(-1),
        links: [.init(url: "https://github.com/demo/demo/pull/12")], inProject: true))
    try await openTasks(of: node)
    app.terminate()
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL",
    ]
    app.launch()
    try openTab()
    try require(row(task), "The task is not listed.", within: 40)
    XCTAssertTrue(app.buttons["tasks.new"].isHittable)
    screenshotInBothAppearances("tasks largest text")
    let start = app.buttons["Start a chat for \(task)"]
    try show(start)
    XCTAssertGreaterThanOrEqual(start.frame.height, 44)
    XCTAssertLessThanOrEqual(start.frame.maxX, app.frame.maxX)
    screenshot("tasks largest text scrolled")
    app.buttons["tasks.new"].tap()
    let title = field("tasks.capture.title")
    try require(title, "The capture did not open.")
    title.typeText("Buy milk")
    XCTAssertTrue(app.buttons["tasks.capture.add"].isHittable)
    screenshot("tasks largest text capture")
    app.buttons["Close"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
    XCTAssertTrue(title.waitForNonExistence(timeout: 10), "The capture stayed open.")
    row(task).tap()
    let list = app.scrollViews["task.detail"]
    try require(list, "The task did not open.")
    screenshot("task detail largest text")
    try show(app.buttons["task.start"], in: list)
    list.swipeUp()
    screenshotInBothAppearances("task detail largest text fields")
    let due = app.buttons["task.due"]
    try show(due, in: list)
    XCTAssertLessThanOrEqual(due.frame.maxX, app.frame.maxX)
    due.tap()
    list.swipeUp()
    screenshot("task detail largest text due")
    due.tap()
    try show(app.buttons["task.delete"], in: list)
    screenshot("task detail largest text end")
  }

  /// Last by its name: it leaves many tasks behind.
  func testWalksThroughHundredsOfTasks() async throws {
    let node = try ScratchNode()
    let many = unique("Row")
    try await node.addTask(.init(title: many, dueAt: day(1), inProject: true, count: 250))
    try await openTasks(of: node)
    let rows = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'tasks.row.' AND label BEGINSWITH %@", many))
    try require(rows.firstMatch, "The tasks are not listed.", within: 60)
    // Only what is near the screen exists.
    XCTAssertLessThan(rows.count, 60, "The list draws all of its rows.")
    let metrics = XCTOSSignpostMetric.scrollingAndDecelerationMetric
    let options = XCTMeasureOptions()
    options.iterationCount = 3
    measure(metrics: [metrics], options: options) {
      app.swipeUp(velocity: .fast)
      app.swipeUp(velocity: .fast)
      app.swipeUp(velocity: .fast)
    }
    XCTAssertTrue(rows.firstMatch.exists)
  }

  /// The notes save themselves a moment after the last letter. A choice made at that moment stays.
  func testKeepsAPriorityChosenRightAfterTyping() async throws {
    let node = try ScratchNode()
    let task = unique("Book the flight")
    try await node.addTask(.init(title: task, notes: "By train", dueAt: day(0)))
    try await openTasks(of: node)
    try show(row(task))
    row(task).tap()
    let (list, notes) = (app.scrollViews["task.detail"], field("task.notes"))
    try require(notes, "The task did not open.")
    for (index, delay) in [0, 0.3, 0.5, 0.7, 0.9, 0.5].enumerated() {
      try show(notes, in: list)
      notes.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.9)).tap()
      // On the keyboard itself: `typeText` counts as a hardware keyboard, for which the system takes
      // this one away and brings it back half a second later, and the sheet moves with it.
      let key = app.keys["a"]
      try require(key, "The keyboard did not come up.")
      try await Task.sleep(for: .seconds(1))
      key.tap()
      let typed = Date.now
      let choice = app.segmentedControls.buttons[index % 2 == 0 ? "Urgent" : "Low"].firstMatch
      if !choice.isHittable { try show(choice, in: list) }
      let wait = delay - Date.now.timeIntervalSince(typed)
      if wait > 0 { try await Task.sleep(for: .seconds(wait)) }
      // By its place: looking for it once more would take the moment away.
      choice.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
      try waitUntil(choice, "was not chosen after \(delay) s") { $0.isSelected }
      // Nor does the answer of the machine take it back.
      try await Task.sleep(for: .seconds(1.5))
      XCTAssertTrue(choice.isSelected, "The choice went away again after \(delay) s.")
    }
  }

  /// No swipe deletes: the whole way opens a chat at most, and the button asks first.
  func testSwipesATaskWithoutLosingIt() async throws {
    let node = try ScratchNode()
    let task = unique("Water the garden")
    try await node.addTask(.init(title: task, dueAt: day(0)))
    try await openTasks(of: node)
    try show(row(task))
    func swipe(_ width: CGFloat) {
      let start = row(task).coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
      start.press(
        forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: -width, dy: 0)),
        withVelocity: .slow, thenHoldForDuration: 0.1)
    }
    swipe(110)
    screenshotInBothAppearances("tasks swiped")
    let due = app.buttons["Due"].firstMatch
    try require(due, "The due day is not behind the row.")
    due.tap()
    let tomorrow = app.buttons["Tomorrow"].firstMatch
    try require(tomorrow, "The days did not open.")
    tomorrow.tap()
    try waitUntil(row(task), "did not move to tomorrow") { $0.label.contains("Due tomorrow") }

    try show(row(task))
    swipe(300)
    let form = app.navigationBars["New Task"]
    try require(form, "The whole way does not start a chat.")
    app.buttons["shell.close"].firstMatch.tap()
    XCTAssertTrue(form.waitForNonExistence(timeout: 10))

    check("Complete \(task)").tap()
    try show(app.staticTexts["Done"].firstMatch)
    try show(row(task))
    swipe(300)
    XCTAssertFalse(app.alerts.firstMatch.waitForExistence(timeout: 2), "The whole way deletes.")
    XCTAssertTrue(row(task).exists, "The whole way deleted the task.")
    let delete = app.buttons["Delete task"].firstMatch
    if !delete.exists { swipe(110) }
    screenshotInBothAppearances("tasks done swiped")
    try require(delete, "A done task cannot be deleted.")
    delete.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Nothing asks before the task goes.")
    alert.buttons["Cancel"].tap()
    XCTAssertTrue(row(task).waitForExistence(timeout: 5), "It was deleted all the same.")
  }

  /// A pasted list is one task for each of its lines.
  func testAddsEachLineOfAPastedList() async throws {
    let node = try ScratchNode()
    let names = ["Eggs", "Flour", "Butter"].map(unique)
    try await openTasks(of: node)
    try require(app.buttons["tasks.new"], "A task cannot be added.", within: 30)
    app.buttons["tasks.new"].tap()
    let title = field("tasks.capture.title")
    try require(title, "The capture did not open.")
    UIPasteboard.general.string = names.joined(separator: "\n")
    title.tap()
    let paste = app.menuItems["Paste"].firstMatch
    if !paste.waitForExistence(timeout: 2) { title.press(forDuration: 1.2) }
    try require(paste, "Nothing can be pasted.")
    paste.tap()
    let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow Paste"]
    if allow.waitForExistence(timeout: 2) { allow.tap() }
    try waitUntil(title, "does not hold the list") {
      ($0.value as? String)?.contains(names[2]) == true
    }
    screenshotInBothAppearances("tasks capture pasted")
    app.buttons["tasks.capture.add"].tap()
    try require(app.staticTexts["tasks.capture.added"], "Nothing says that they were added.")
    app.buttons["Close"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
    for name in names {
      try show(row(name))
      XCTAssertFalse(names.contains { $0 != name && row(name).label.contains($0) }, row(name).label)
    }
  }

  /// The words, the questions and the messages of the tab in German.
  func testSpeaksGerman() async throws {
    let node = try ScratchNode()
    let (late, open) = (unique("Rechnung bezahlen"), unique("Folien vorbereiten"))
    try await node.addTask(
      .init(title: late, priority: "urgent", dueAt: day(-2), inProject: true))
    try await node.addTask(
      .init(
        title: open, notes: "Höchstens zehn.", priority: "high", dueAt: day(1),
        links: [.init(url: "https://github.com/demo/demo/pull/12")], inProject: true))
    try await openTasks(of: node)
    app.terminate()
    app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"]
    app.launch()
    // The shell's own tab may not be translated yet.
    let tab = app.tabBars.buttons.matching(NSPredicate(format: "label IN {'Tasks', 'Aufgaben'}"))
      .firstMatch
    try require(tab, "The app did not start.", within: 30)
    tab.tap()
    try require(row(late), "The task is not listed.", within: 40)
    XCTAssertTrue(row(late).label.contains("Überfällig"), row(late).label)
    screenshotInBothAppearances("tasks german")
    let done = app.descendants(matching: .any).matching(
      NSPredicate(format: "identifier BEGINSWITH 'tasks.check.' AND label CONTAINS %@", late)
    ).firstMatch
    done.tap()
    let undo = app.buttons["Rückgängig"]
    try require(undo, "The change cannot be taken back.")
    screenshot("tasks completed german")
    undo.tap()
    app.buttons["tasks.new"].tap()
    try require(field("tasks.capture.title"), "The capture did not open.")
    screenshot("tasks capture german")
    app.buttons.matching(NSPredicate(format: "label IN {'Close', 'Schließen'}")).firstMatch
      .coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
    try show(row(open))
    row(open).tap()
    let list = app.scrollViews["task.detail"]
    try require(list, "The task did not open.")
    screenshotInBothAppearances("task detail german")
    try show(app.buttons["task.add-link"], in: list)
    screenshot("task detail german links")
    let delete = app.buttons["task.delete"]
    try show(delete, in: list)
    screenshot("task detail german end")
    delete.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Nothing asks first.")
    screenshotInBothAppearances("task delete german")
    try require(alert.buttons["Abbrechen"], "The question is not in German.")
    alert.buttons["Abbrechen"].tap()
    XCTAssertTrue(list.exists)
  }

  // MARK: Helpers

  /// The automations over the list: what waits, the next few, and the way to all of them.
  /// Rows of several heights that come in above must not throw the list back down.
  func testScrollsBackUpALongList() async throws {
    let node = try ScratchNode()
    let link = ScratchNode.NewTask.Link(url: "https://github.com/demo/demo/issues/7")
    for (index, due) in [day(-1), day(0), day(1), day(3), nil].enumerated() {
      let tall = "A long title that takes two lines of the list, however wide it is \(index)"
      try await node.addTask(
        .init(title: unique(tall), priority: "high", dueAt: due, links: [link], inProject: true))
      try await node.addTask(.init(title: unique("Short \(index)"), dueAt: due, count: 4))
    }
    try await openTasks(of: node)
    try require(app.buttons["tasks.scheduled.all"], "The tasks are not listed.", within: 40)
    let last = app.staticTexts["No date"].firstMatch
    for _ in 0..<10 where !(last.exists && last.isHittable) { app.swipeUp(velocity: .fast) }
    app.swipeUp(velocity: .fast)
    scrollToTop()
    XCTAssertTrue(app.buttons["tasks.scheduled.all"].isHittable, "The list does not go back up.")
  }

  func testShowsTheSchedulesOverTheTasks() async throws {
    let node = try ScratchNode()
    try await node.resetAutomations(only: ["nightly", "packages"])
    addTeardownBlock { try? await ScratchNode().resetAutomations(only: ["none"]) }
    let task = unique("Under the schedules")
    try await node.addTask(.init(title: task, dueAt: day(0)))
    try await openTasks(of: node)
    let all = app.buttons["tasks.scheduled.all"]
    try require(all, "The automations are not over the tasks.", within: 40)
    try show(row(task))
    scrollToTop()
    screenshotInBothAppearances("tasks schedules")
    let first = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'tasks.scheduled.' AND identifier != %@", "tasks.scheduled.all")
    ).firstMatch
    try show(first)
    first.tap()
    try require(field("automation.edit"), "The automation did not open.")
    app.navigationBars.buttons.firstMatch.tap()
    try show(all)
    all.tap()
    try require(app.buttons["automations.new"], "The list of automations did not open.")
    app.navigationBars.buttons.firstMatch.tap()

    // Not while something is searched for.
    try require(app.buttons["tasks.search"], "The tasks did not come back.")
    app.swipeDown(velocity: .fast)
    app.buttons["tasks.search"].tap()
    app.textFields["tasks.search.field"].typeText(String(task.suffix(6)))
    try requireGone(all, "The automations are among what was found.")
    try require(row(task), "The task was not found.")
  }

  func testCapturesATaskFromAChat() async throws {
    let node = try ScratchNode()
    let chat = unique("Fix the invoices")
    let thread = try await node.start(chat)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: thread)
    let title = field("tasks.capture.title")
    try openCaptureFromChat(title)
    let link = app.staticTexts["tasks.capture.link"]
    try require(link, "It does not say what it links to.")
    XCTAssertTrue(link.label.contains(chat), link.label)
    let task = unique("Look at it again")
    title.typeText(task)
    screenshotInBothAppearances("tasks capture from a chat")
    app.buttons["tasks.capture.details"].tap()
    let name = field("task.title")
    try waitUntil(name, "does not show the task") { $0.exists && $0.value as? String == task }
    let list = app.scrollViews["task.detail"]
    // The chat behind the sheet has the same name.
    let linked = list.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS %@", chat)
    ).firstMatch
    try show(linked, in: list)
    screenshotInBothAppearances("task from a chat")
    app.buttons["shell.close"].tap()

    // One that is to point at nothing.
    try openCaptureFromChat(title)
    app.buttons["tasks.capture.drop-link"].tap()
    try requireGone(link, "The link stayed.")
    let loose = unique("Without a link")
    title.typeText(loose)
    app.buttons["tasks.capture.details"].tap()
    try waitUntil(name, "does not show the task") { $0.exists && $0.value as? String == loose }
    XCTAssertFalse(list.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS %@", chat)).firstMatch.exists)
  }

  /// What was typed is kept when the sheet closes while the machine is away, and saved later.
  func testKeepsWhatWasTypedWhileTheMachineWasAway() async throws {
    let node = try ScratchNode()
    let task = unique("Write it down")
    try await node.addTask(.init(title: task, notes: "First", dueAt: day(0)))
    try await openTasks(of: node)
    try show(row(task))
    row(task).tap()
    let list = app.scrollViews["task.detail"]
    let notes = field("task.notes")
    try require(notes, "The task did not open.")
    try show(notes, in: list)
    notes.tap()
    // Gone without a word: the app finds out later, and the machine never hears of the text.
    try await node.stall()
    addTeardownBlock {
      try? await node.setOnline(false)
      try? await node.setOnline(true)
    }
    notes.typeText(" and what came to mind")
    let typed = try XCTUnwrap(notes.value as? String)
    XCTAssertTrue(typed.contains("and what came to mind"), typed)
    settle(2)
    app.buttons["shell.close"].tap()
    XCTAssertTrue(list.waitForNonExistence(timeout: 10), "The sheet stayed.")
    try await node.setOnline(false)
    try require(app.descendants(matching: .any)["tasks.offline"].firstMatch, "It is not away.", within: 60)
    try show(row(task), within: 60)
    row(task).tap()
    try waitUntil(notes, "lost what was typed") { $0.exists && $0.value as? String == typed }
    screenshotInBothAppearances("task typed while away")
    app.buttons["shell.close"].tap()
    try await node.setOnline(true)
    try waitUntil(check("Complete \(task)"), "cannot be completed again", within: 90) {
      $0.exists && $0.isEnabled
    }
    settle(5)
    // The machine has it: a new start reads it from there.
    relaunch()
    try openTab()
    try show(row(task), within: 60)
    row(task).tap()
    try waitUntil(notes, "was not saved", within: 40) { $0.exists && $0.value as? String == typed }
  }

  private func openCaptureFromChat(_ title: XCUIElement) throws {
    let menu = app.buttons["thread.menu"].firstMatch
    try waitUntil(menu, "is not there", within: 30) { $0.exists && $0.isHittable }
    menu.tap()
    let more = app.buttons["More"].firstMatch
    try require(more, "The chat's menu did not open.")
    more.tap()
    let add = app.buttons["Add to Tasks"].firstMatch
    try require(add, "The chat's menu does not offer it.")
    add.tap()
    try waitUntil(title, "does not take the text") {
      $0.exists && $0.value(forKey: "hasKeyboardFocus") as? Bool == true
    }
  }

  /// The start of a day from today on, as an agent writes it.
  private func day(_ offset: Int) -> String {
    let day = Calendar.current.date(
      byAdding: .day, value: offset, to: Calendar.current.startOfDay(for: .now))!
    return day.ISO8601Format()
  }

  private func openTasks(of node: ScratchNode) async throws {
    launchFresh(pairingLink: try await node.pairingLink())
    try require(app.buttons["chats.new"], "The chats list never appeared.", within: 30)
    try openTab()
  }

  private func openTab() throws {
    let tab = app.tabBars.buttons["Tasks"]
    try require(tab, "The app did not start.", within: 30)
    tab.tap()
  }

  /// VoiceOver reads a row as one: its title first, then the rest.
  private func row(_ title: String) -> XCUIElement {
    app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'tasks.row.' AND label BEGINSWITH %@", title)
    ).firstMatch
  }

  /// The round checkbox of a row, which is a switch to the system.
  private func check(_ label: String) -> XCUIElement {
    app.descendants(matching: .any)
      .matching(NSPredicate(format: "identifier BEGINSWITH 'tasks.check.' AND label == %@", label))
      .firstMatch
  }

  /// One that grows with its text is a text view to the system.
  private func field(_ id: String) -> XCUIElement {
    app.descendants(matching: .any).matching(identifier: id).firstMatch
  }

  /// However many tasks the tests before left.
  private func scrollToTop() {
    let first = app.buttons["tasks.scheduled.all"]
    for _ in 0..<8 where !(first.exists && first.isHittable) { app.swipeDown(velocity: .fast) }
  }

  /// Waits for something on the list, and scrolls down to it if need be.
  private func show(
    _ element: XCUIElement, in list: XCUIElement? = nil, within limit: TimeInterval = 40
  ) throws {
    let end = Date.now.addingTimeInterval(limit)
    var swipes = 0
    while Date.now < end {
      let keyboard = app.keyboards.firstMatch
      // Beside the cards: a slow drag from a segmented control moves its choice, not the list. Over
      // the keyboard, if that is up.
      let edge = keyboard.exists ? keyboard.frame.minY : app.frame.maxY
      let bottom = list == nil ? app.tabBars.firstMatch.frame.minY - 60 : edge - 40
      if element.exists, element.frame.minY > 100, element.frame.maxY < bottom { return }
      let up = !(element.exists && element.frame.minY <= 100) && (element.exists || swipes % 12 < 8)
      if list != nil {
        let (low, high) = (edge - 80, max(edge - 400, 200))
        let start = app.coordinate(withNormalizedOffset: .zero)
          .withOffset(CGVector(dx: 8, dy: up ? low : high))
        start.press(
          forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: up ? high - low : low - high)))
      } else if up {
        app.swipeUp(velocity: .slow)
      } else {
        app.swipeDown(velocity: element.exists ? .slow : .fast)
      }
      swipes += 1
    }
    screenshot("failure")
    throw Missing(errorDescription: "\(element) never came into sight.")
  }

  /// A picture for the app to be given in place of the file browser.
  private func files() throws -> String {
    let picture = FileManager.default.temporaryDirectory.appending(path: "picture.png")
    let image = UIGraphicsImageRenderer(size: CGSize(width: 300, height: 200)).image {
      UIColor.systemTeal.setFill()
      $0.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
    }
    try XCTUnwrap(image.pngData()).write(to: picture)
    return picture.path
  }
}
