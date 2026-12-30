import XCTest

/// The Chats tab on the days `scripts/busyDay.ts` can bring about: the approved design, with chats
/// that wait, work, failed and ended on up to three machines.
@MainActor final class HomeTests: UITestCase {
  private enum Machine: Int { case macBook, macBookPro, desktop }

  func testShowsWhatNeedsThePersonFirst() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3)

    try requireOrder([
      // The longest wait first, and a plan, which stops nothing, last.
      "Which database for the importer?", "Fix flaky checkout test", "Plan the billing migration",
      // The latest first.
      "Continue the dashboard", "Test the launcher on Windows", "Answer the review comments",
      "Rewrite the launcher in Tauri", "Coordinate the settings redesign", "Rewrite the iPhone app",
      // Failures first.
      "Port the importer to streams", "Validate the Windows build",
    ])
    let says = [
      "Which database for the importer?": "SQLite in the repository, or the shared Postgres?",
      "Fix flaky checkout test": "Approval, waiting",
      "Plan the billing migration": "Plan ready",
      "Rewrite the launcher in Tauri": "Working for",
      // Its turn is over, its session is not: a time all the same.
      "Answer the review comments": "Working for",
      "Rewrite the iPhone app": "1 queued",
      "Port the importer to streams": "Failed: Usage limit reached",
    ]
    for (title, words) in says {
      try waitUntil(chatRow(titled: title), "does not say \(words)") { $0.label.contains(words) }
    }
    XCTAssertEqual(count(of: "Needs you"), 3)
    XCTAssertEqual(count(of: "Working"), 6)
    XCTAssertTrue(app.buttons["chats.machines"].label.contains("3 machines"))
    XCTAssertTrue(app.buttons["chats.line"].label.contains("Codex limit reached"))
    measure("busy")
    screenshotInBothAppearances("busy")

    // A chip shows its section and nothing else, as many chats as it says.
    for (title, chats) in [("Needs you", 3), ("Working", 6)] {
      chip(title).tap()
      try waitUntil(app, "does not list \(chats) chats under \(title)") { _ in
        self.titles.count == chats
      }
      screenshotInBothAppearances("chip \(title)")
    }
    chip("Done").tap()
    try requireGone(chatRow(titled: "Test the launcher on Windows"), "A chat at work is done.")
    screenshot("chip Done")
    chip("By project").tap()
    let project = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chats.project.'"))
    try require(project.firstMatch, "The projects are missing.")
    measure("by project")
    screenshotInBothAppearances("chip By project")
    chip("All").tap()

    // The way in lands at what the chat asks.
    chatRow(titled: "Fix flaky checkout test").tap()
    try require(app.navigationBars["Fix flaky checkout test"], "The chat did not open.")
    let approve = app.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] 'Allow'")).firstMatch
    try waitUntil(approve, "is not on the screen") { $0.exists && $0.isHittable }
    screenshot("opened at its request")
    app.navigationBars.buttons.firstMatch.tap()
    try require(chip("All"), "The list did not come back.")
  }

  func testFoldsWorkingAndKeepsItFolded() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3)
    let working = app.descendants(matching: .any)["chats.working"].firstMatch
    let chat = chatRow(titled: "Test the launcher on Windows")
    try require(chat, "Nothing works.")
    working.tap()
    try requireGone(chat, "Working did not fold.")
    XCTAssertTrue(working.label.contains("6"), "It does not say how many work: \(working.label)")
    measure("folded")
    screenshotInBothAppearances("folded")

    relaunch()
    try require(working, "The list did not come back.", within: 60)
    try require(chatRow(titled: "Port the importer"), "The list did not come back.")
    XCTAssertFalse(chat.exists, "Working unfolded with the relaunch.")
    working.tap()
    try require(chat, "Working did not unfold.")
  }

  func testShowsTheDetailsAndSwipesOfARow() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3)
    let long = chatRow(titled: "Rewrite the iPhone app")
    try require(long, "The chat is missing.")
    long.press(forDuration: 1)
    let archive = app.buttons["panel.archive"]
    try require(archive, "The long press shows nothing.")
    for fact in ["ios-native", "MacBook M5", "mobile"] {
      XCTAssertTrue(
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", fact)).firstMatch.exists,
        "The details lack \(fact).")
    }
    measure("details")
    screenshotInBothAppearances("details")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
    try requireGone(archive, "The details stayed.")

    let failed = chatRow(titled: "Port the importer to streams")
    try reachRow(failed)
    drag(failed, by: -130)
    try require(app.buttons["Archive Port the importer to streams"], "The swipe shows no Archive.")
    measure("swiped")
    screenshotInBothAppearances("swiped")
    failed.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()

    // Pinned chats come right after the failures.
    let notes = chatRow(titled: "Tidy the release notes")
    try reachRow(notes)
    drag(notes, by: 90)
    app.buttons["Pin Tidy the release notes"].tap()
    try waitUntil(app, "did not move the pinned chat up") { _ in
      let titles = self.titles
      guard let first = titles.firstIndex(where: { $0.hasPrefix("Port the importer") }),
        titles.indices.contains(first + 1)
      else { return false }
      return titles[first + 1].hasPrefix("Tidy the release notes")
    }
    chatsTab.tap()
    try await Task.sleep(for: .seconds(1))
    screenshotInBothAppearances("busy pinned")
  }

  func testHoldingTheButtonOpensTheAutomationsOfAllMachines() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3)
    app.buttons["chats.new"].press(forDuration: 1)
    let entry = app.buttons["panel.automations"]
    try require(entry, "Holding the button does not offer the automations.")
    entry.tap()
    try require(app.navigationBars["Automations"], "The automations did not open.")
    let machines = app.buttons["automations.machines"]
    try require(machines, "The automations do not say which machines they are of.", within: 30)
    screenshotInBothAppearances("automations")
    machines.tap()
    let desktop = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Desktop'")).firstMatch
    try require(desktop, "The machines are not listed.")
    screenshotInBothAppearances("automations machines")
    desktop.tap()
    try waitUntil(machines, "does not name the chosen machine") { $0.label.contains("Desktop") }
    screenshotInBothAppearances("automations of one")
  }

  func testChoosesAMachineAndAProject() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3)
    let control = app.buttons["chats.machines"]
    control.tap()
    try require(app.buttons["machines.all"], "The picker did not open.")
    let machine = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'machines.' AND label CONTAINS 'MacBook Pro M4'")
    ).firstMatch
    try require(machine, "The picker lacks a machine.")
    measure("machines")
    screenshotInBothAppearances("machines")
    machine.tap()
    try waitUntil(control, "does not name the machine") { $0.label.contains("MacBook Pro M4") }
    try requireGone(chatRow(titled: "Fix flaky checkout test"), "Another machine's chat is listed.")
    XCTAssertTrue(chatRow(titled: "Which database").exists)
    // What waits on the other machines is not lost.
    try require(app.descendants(matching: .any)["chats.outside"].firstMatch, "Nothing says 2 wait.")
    screenshotInBothAppearances("one machine")
    control.tap()
    app.buttons["machines.all"].tap()
    try require(chatRow(titled: "Fix flaky checkout test"), "The other machines did not come back.")

    app.buttons["chats.filter-project"].tap()
    let launcher = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'launcher'")).firstMatch
    try require(launcher, "The project menu lacks a project.")
    measure("projects")
    screenshotInBothAppearances("projects")
    launcher.tap()
    try requireGone(chatRow(titled: "Which database"), "Another project's chat is listed.")
    screenshotInBothAppearances("one project")
    app.buttons["chips.removal"].tap()
    try require(chatRow(titled: "Which database"), "The other projects did not come back.")
  }

  func testFindsChatsByTitleProjectAndBranch() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3)
    app.buttons["chats.search"].tap()
    let field = app.textFields["chats.search.field"]
    try require(field, "The field did not appear.")
    field.typeText("tauri")
    // By their titles, and the working one by its branch as well.
    try waitUntil(app, "does not find both") { _ in self.titles.count == 2 }
    measure("search")
    screenshotInBothAppearances("search")
    app.buttons["Clear text"].tap()
    field.typeText("checkout-flake")
    try waitUntil(app, "does not find the branch") { _ in
      self.titles.count == 1 && self.titles[0].hasPrefix("Fix flaky checkout test")
    }
    screenshot("search by branch")
    app.buttons["chats.search.cancel"].tap()
    try require(chip("All"), "The list did not come back.")
  }

  func testSaysWhichMachineIsLost() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3)
    let control = app.buttons["chats.machines"]
    let line = app.buttons["chats.line"]
    try await node.setSceneMachine(Machine.macBookPro.rawValue, online: false)
    do {
      try waitUntil(line, "does not name the machine", within: 90) {
        $0.exists && $0.label.contains("MacBook Pro M4")
      }
      XCTAssertTrue(line.label.contains("Try again"))
      XCTAssertFalse(line.label.contains("Codex"), "Two things at a time.")
      try waitUntil(control, "does not count the machine out") { $0.label.contains("2 of 3") }
      XCTAssertTrue(chatRow(titled: "Which database").exists, "Its chats left with it.")
      screenshotInBothAppearances("lost")
      control.tap()
      try require(app.buttons["machines.retry"], "The picker offers no other try.")
      screenshotInBothAppearances("lost machines")
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
    } catch {
      try await node.setSceneMachine(Machine.macBookPro.rawValue, online: true)
      throw error
    }
    try await node.setSceneMachine(Machine.macBookPro.rawValue, online: true)
    if line.exists, line.label.contains("Try again") { line.tap() }
    try waitUntil(control, "did not count the machine in again", within: 60) {
      $0.label.contains("All online")
    }
  }

  func testAQuietDayAndOneMachine() async throws {
    let node = try ScratchNode()
    try await launch(.quiet, on: node, machines: 3)
    try require(chatRow(titled: "Validate the Windows build"), "Nothing is listed.")
    XCTAssertNil(count(of: "Needs you"))
    XCTAssertFalse(app.buttons["chats.line"].exists)
    XCTAssertFalse(app.descendants(matching: .any)["chats.working"].exists)
    measure("quiet")
    screenshotInBothAppearances("quiet")

    try await launch(.one, on: node, machines: 1)
    XCTAssertTrue(app.buttons["chats.machines"].label.contains("MacBook M5"))
    screenshotInBothAppearances("one")
    app.buttons["chats.machines"].tap()
    try require(app.buttons["machines.manage"], "The picker did not open.")
    XCTAssertFalse(app.buttons["machines.all"].exists)
    screenshotInBothAppearances("one machines")
  }

  func testInvitesToStartWithoutAnyChat() async throws {
    let node = try ScratchNode()
    try await launch(.empty, on: node, machines: 1)
    let action = app.buttons["chats.empty.action"]
    try require(action, "The empty list says nothing.")
    XCTAssertFalse(app.buttons["chats.search"].exists)
    measure("empty")
    screenshotInBothAppearances("empty")
    action.tap()
    try require(app.navigationBars["New Chat"], "New chat did not open.")
  }

  func testScrollsClearOfTheButtonAndHidesTheChips() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3)
    let all = chip("All")
    let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.6))
    let up = start.withOffset(CGVector(dx: 0, dy: -200))
    start.press(forDuration: 0.05, thenDragTo: up, withVelocity: .default, thenHoldForDuration: 0.2)
    try waitUntil(all, "stays while the list goes down") { !$0.exists || !$0.isHittable }
    screenshotInBothAppearances("scrolled")
    let back = start.withOffset(CGVector(dx: 0, dy: -150))
    up.press(forDuration: 0.05, thenDragTo: back, withVelocity: .default, thenHoldForDuration: 0.2)
    // A real touch: `isHittable` stays stale until something else on the screen changes.
    try await Task.sleep(for: .seconds(1))
    let working = chip("Working")
    working.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    try waitUntil(working, "does not come back with the first movement up") { $0.isSelected }
    all.tap()

    for _ in 0..<6 { app.swipeUp() }
    let last = app.buttons["chats.archived"]
    try require(last, "The list does not end with the archive.")
    let button = app.buttons["chats.new"]
    XCTAssertLessThanOrEqual(last.frame.maxY, button.frame.minY, "The button covers the last row.")
    screenshotInBothAppearances("end")
    button.tap()
    try require(app.navigationBars["New Task"], "New task did not open.")
  }

  func testFitsTheLargestText() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3, largestText: true)
    try require(chatRow(titled: "Which database"), "Nothing is listed.")
    XCTAssertLessThanOrEqual(app.buttons["chats.machines"].frame.maxX, app.buttons["chats.search"].frame.minX)
    measure("largest")
    screenshotInBothAppearances("largest")
    app.buttons["chats.machines"].tap()
    try require(app.buttons["machines.all"], "The picker did not open.")
    screenshot("largest machines")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97)).tap()
    chatRow(titled: "Which database").press(forDuration: 1)
    try require(app.buttons["panel.archive"], "The long press shows nothing.")
    screenshot("largest details")
  }

  func testAddsAProjectOnOneOfSeveralMachines() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3)
    for name in ["add project", "largest add project"] {
      openLink("projects/new")
      let machine = app.buttons["addProject.machine"]
      try require(machine, "The machine cannot be chosen.")
      screenshotInBothAppearances(name)
      machine.tap()
      settle(1)
      screenshotInBothAppearances("\(name) machines")
      useLargestText()
    }
  }

  func testScrollsThroughHundredsOfChats() async throws {
    let node = try ScratchNode()
    try await launch(.many, on: node, machines: 1)
    screenshotInBothAppearances("many")
    let last = app.buttons["chats.archived"]
    var swipes = 0
    let start = Date.now
    while !last.exists, swipes < 60 {
      app.swipeUp(velocity: .fast)
      swipes += 1
    }
    print("MANY: \(swipes) swipes to the end in \(Date.now.timeIntervalSince(start)) s")
    try require(last, "The list has no end.")
    XCTAssertGreaterThan(titles.count, 3, "The rows did not follow the finger.")
    screenshotInBothAppearances("many end")
    chatsTab.tap()
    try waitUntil(chip("All"), "did not come back with the top") { $0.exists && $0.isHittable }
  }

  func testPullingTheListAsksTheMachines() async throws {
    let node = try ScratchNode()
    try await launch(.quiet, on: node, machines: 3)
    let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.3))
    start.press(
      forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 330)),
      withVelocity: .default, thenHoldForDuration: 0.1)
    let line = app.descendants(matching: .any)["chats.line"].firstMatch
    try waitUntil(line, "does not say that it asks", within: 5) {
      $0.exists && $0.label.contains("Checking 3 machines")
    }
    screenshot("pulled")
    try requireGone(line, "It never stopped asking.")
  }

  func testSpeaksGerman() async throws {
    let node = try ScratchNode()
    try await launch(.busy, on: node, machines: 3)
    app.launchArguments = ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"]
    relaunch()
    try require(chatRow(titled: "Which database"), "The list did not come back.", within: 60)
    try await Task.sleep(for: .seconds(3))
    let control = app.buttons["chats.machines"]
    XCTAssertTrue(control.label.contains("Alle online"), control.label)
    screenshotInBothAppearances("german")
    app.buttons["chats.machines"].tap()
    try require(app.buttons["machines.all"], "The picker did not open.")
    screenshot("german machines")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)).tap()
    chatRow(titled: "Rewrite the iPhone app").press(forDuration: 1)
    try require(app.buttons["panel.archive"], "The long press shows nothing.")
    screenshot("german details")
  }

  // MARK: Helpers

  private func launch(
    _ scene: ScratchNode.Scene, on node: ScratchNode, machines: Int, largestText: Bool = false
  ) async throws {
    let links = try await node.startScene(scene)
    XCTAssertEqual(links.count, machines)
    let control = app.buttons["chats.machines"]
    for (index, link) in links.enumerated() {
      if index == 0 {
        launchFresh(pairingLink: link)
      } else {
        app.launchEnvironment["RYCO_PAIRING_URL"] = link
        relaunch()
        app.launchEnvironment = [:]
      }
      try waitUntil(control, "does not count machine \(index + 1)", within: 60) {
        $0.exists && $0.label.contains(index == 0 ? "MacBook M5" : "\(index + 1) machines")
          && $0.label.localizedCaseInsensitiveContains("online")
      }
    }
    if largestText {
      app.launchArguments += Self.largestText
      relaunch()
      try require(control, "The list did not come back.", within: 30)
    }
    if scene != .empty {
      let anyRow = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chats.row.'"))
      try require(anyRow.firstMatch, "The chats did not arrive.", within: 30)
    }
    // The texts of what waits come after the list.
    try await Task.sleep(for: .seconds(3))
  }

  /// The chats on the screen from above, by what VoiceOver says of them.
  private var titles: [String] {
    let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chats.row.'"))
    return rows.allElementsBoundByIndex.compactMap { try? $0.snapshot() }
      .sorted { $0.frame.minY < $1.frame.minY }.map(\.label)
  }

  private func requireOrder(_ wanted: [String]) throws {
    try waitUntil(app, "does not list the chats in their order") { _ in
      zip(self.titles, wanted).allSatisfy { $0.hasPrefix($1) } && self.titles.count >= wanted.count
    }
  }

  private func count(of chip: String) -> Int? {
    self.chip(chip).label.split(whereSeparator: { !$0.isNumber }).first.flatMap { Int($0) }
  }

  /// Prints where things are, to compare with the design.
  private func measure(_ name: String) {
    guard let screen = try? app.snapshot() else { return }
    func walk(_ element: any XCUIElementSnapshot) {
      let id = element.identifier
      if ["chats.", "machines.", "panel.", "chips"].contains(where: id.hasPrefix)
        || [.button, .staticText].contains(element.elementType), element.frame.height > 0
      {
        let frame = element.frame
        print(
          "MEASURE \(name)|\(id)|\(element.label.prefix(40))|\(frame.minX)|\(frame.minY)|\(frame.width)|\(frame.height)"
        )
      }
      element.children.forEach(walk)
    }
    walk(screen)
  }
}
