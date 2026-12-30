import XCTest

/// What the app shows from its last run before any machine has answered, and with none to answer.
@MainActor final class SavedListsTests: HomeTestCase {
  private let move = "Move the whole build pipeline"
  private let temporary = "Compare the two outputs"

  func testOpensWithTheChatsOfMachinesThatAreGone() async throws {
    let node = try ScratchNode()
    try await launch(.groupEdges, on: node, machines: 2)
    let group = groupRow(move)
    try reachRow(group)
    XCTAssertTrue(group.label.contains("5 chats"), group.label)
    tapTitle(of: group)
    try require(chatRow(titled: temporary), "The temporary chat is missing while it is there.")
    // What is written a moment after it changed.
    settle(3)

    try await setScene(of: node, online: false)
    relaunch()
    try require(groupRow("Port the Expo app"), "The list opens empty.", within: 5)
    screenshotInBothAppearances("home offline")
    let machines = app.buttons["chats.machines"]
    try waitUntil(machines, "does not say that nothing is online", within: 60) {
      !$0.label.localizedCaseInsensitiveContains("all online")
    }
    try reachRow(chatRow(titled: "Write the checklist"))
    XCTAssertEqual(group.value as? String, "Expanded", "The group closed.")
    XCTAssertTrue(group.label.contains("4 chats"), group.label)
    for title in ["Copy the build cache", "Switch the runners"] {
      XCTAssertTrue(chatRow(titled: title).exists, "\(title) is missing.")
    }
    XCTAssertFalse(chatRow(titled: temporary).exists, "The temporary chat was kept.")
    let working = chatRow(titled: "Copy the build cache")
    try waitUntil(working, "claims to work") { !$0.label.contains("Working for") }
    screenshotInBothAppearances("home offline group")

    // Nothing a machine would have to do is offered on a row, and its chat says why.
    let alone = chatRow(titled: "Collect the crash logs")
    try reachRow(alone)
    drag(alone, by: 90)
    try require(app.buttons["Pin Collect the crash logs"], "A chat cannot be pinned offline.")
    XCTAssertFalse(app.buttons["Archive Collect the crash logs"].exists)
    alone.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    try requireGone(app.buttons["Pin Collect the crash logs"], "The row did not close.")
    alone.tap()
    let note = app.staticTexts.matching(
      NSPredicate(format: "identifier IN {'composer.note', 'composer.blocked'}")
    ).firstMatch
    try require(note, "The chat does not say that its machine is away.")
    let unread = app.staticTexts.matching(
      NSPredicate(format: "label CONTAINS 'was not opened on this iPhone yet'"))
    try require(unread.firstMatch, "A chat that was never read only spins.")
    screenshotInBothAppearances("chat offline")
    app.navigationBars.buttons.firstMatch.tap()

    // Live again: the same rows, where they were.
    try reachRow(chatRow(titled: "Write the checklist"))
    let before = titles.map(name)
    try await setScene(of: node, online: true)
    let end = Date.now.addingTimeInterval(90)
    while Date.now < end, !chatRow(titled: temporary).exists {
      XCTAssertGreaterThanOrEqual(titles.count, before.count / 2, "The list went empty.")
    }
    try require(chatRow(titled: temporary), "The machines' own chats did not come back.")
    try waitUntil(machines, "does not count the machines in", within: 60) {
      $0.label.localizedCaseInsensitiveContains("all online")
    }
    XCTAssertEqual(group.value as? String, "Expanded", "The group closed as its machine answered.")
    let after = titles.map(name)
    XCTAssertEqual(
      after.filter { before.contains($0) }, before.filter { after.contains($0) },
      "The rows changed places.")
    screenshot("home live again")
  }

  func testOpensAtTheLargestText() async throws {
    let node = try ScratchNode()
    try await launch(.groupEdges, on: node, machines: 2, largestText: true)
    settle(3)
    try await setScene(of: node, online: false)
    relaunch()
    try require(groupRow("Port the Expo app"), "The list opens empty.", within: 5)
    settle(3)
    screenshotInBothAppearances("home offline largest text")
  }

  func testPullRequestsOpenWithTheirList() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.forgeNodePairingLink())
    let row = app.buttons["pullrequests.row.51"]
    try require(app.tabBars.firstMatch, "The app did not start.", within: 60)
    app.tabBars.buttons["Pull requests"].tap()
    try require(row, "The list never showed the pull requests.", within: 90)
    settle(3)
    addTeardownBlock { try? await node.setForgeOnline(true) }
    try await node.setForgeOnline(false)

    relaunch()
    app.tabBars.buttons["Pull requests"].tap()
    try require(row, "The list opens empty.")
    XCTAssertFalse(app.staticTexts["No machine is connected"].exists)
    let notice = app.descendants(matching: .any)["pullrequests.notice"].firstMatch
    try require(notice, "Nothing says that the machine is away.", within: 60)
    XCTAssertTrue(row.exists, "The list left as the machine did not answer.")
    screenshotInBothAppearances("pull requests offline")
    row.tap()
    try require(app.navigationBars.buttons.firstMatch, "The pull request did not open.")
    settle(2)
    let approve = app.buttons["pullrequest.approve"]
    XCTAssertFalse(approve.exists && approve.isEnabled, "It can be approved without its machine.")
    screenshotInBothAppearances("pull request offline")
    app.navigationBars.buttons.firstMatch.tap()

    useLargestText()
    app.tabBars.buttons["Pull requests"].tap()
    try require(row, "The list opens empty.")
    settle(3)
    screenshotInBothAppearances("pull requests offline largest text")
    try await node.setForgeOnline(true)
    try waitUntil(notice, "is still there", within: 90) { !$0.exists }
    XCTAssertTrue(row.exists, "The list went away as the machine answered.")
  }

  func testReviewOpensWithItsFiles() async throws {
    let node = try ScratchNode()
    let repository = try await node.addRepository("Kept")
    _ = try await node.startChat("Kept", "[change]", in: repository)
    launchFresh(pairingLink: try await node.pairingLink())
    try require(chatRow(titled: "Kept"), "The chats list never showed the chat.", within: 30)
    let changes = "projects/\(node.environmentID)/\(repository.id)/git/changes"
    let file = app.buttons["review.file.src/settings.ts"].firstMatch
    openLink(changes)
    try require(file, "The workspace's changes are missing.")
    settle(3)
    try await whileAway(node) {
      relaunch()
      try require(chatRow(titled: "Kept"), "The chats list opens empty.", within: 5)
      openLink(changes)
      try require(file, "The changes that were read are gone.")
      try require(
        app.staticTexts["review.notice"], "Nothing says that the machine is away.", within: 60)
      screenshotInBothAppearances("review offline")
      useLargestText()
      openLink(changes)
      // Its rows are below the first screen at this size, and lists are lazy.
      try require(app.staticTexts["review.notice"], "The changes that were read are gone.")
      XCTAssertFalse(app.staticTexts["Workspace unavailable"].exists)
      settle(3)
      screenshotInBothAppearances("review offline largest text")
    }
    try waitUntil(app.staticTexts["review.notice"], "is still there", within: 60) { !$0.exists }
  }

  /// Clearing the cache takes them, and so does forgetting the machine.
  func testKeepsNothingThatWasRemoved() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    let anyRow = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chats.row.'"))
      .firstMatch
    settle(3)
    try await whileAway(node) {
      relaunch()
      try require(anyRow, "The list opens empty.", within: 5)
      app.tabBars.buttons["Settings"].tap()
      try reachRow(app.buttons["settings.storage"])
      app.buttons["settings.storage"].tap()
      let clear = app.buttons.matching(
        NSPredicate(format: "identifier BEGINSWITH 'settings.' AND identifier ENDSWITH '.clear'")
      ).firstMatch
      try reachRow(clear)
      clear.tap()
      let alert = app.alerts.firstMatch
      try require(alert, "Nothing asked before clearing.")
      alert.buttons.element(boundBy: alert.buttons.count - 1).tap()
      if alert.waitForExistence(timeout: 1) { alert.buttons.firstMatch.tap() }
      settle(2)
      relaunch()
      try require(app.buttons["chats.machines"], "The machine went as well.")
      settle(5)
      XCTAssertFalse(anyRow.exists, "The cache was cleared, and the chats are still there.")
      screenshotInBothAppearances("home offline after clearing")
    }
    try showChatRow(node, "The chats did not come back with the machine.")
    settle(3)

    openLink("connections")
    let machine = app.buttons["machines.row.\(node.environmentID)"]
    try require(machine, "The machine is not listed.")
    machine.tap()
    let forget = app.buttons["machine.forget"]
    try require(app.staticTexts["machine.title"], "The machine's page did not open.")
    for _ in 0..<4 where !forget.exists || !forget.isHittable { app.swipeUp() }
    forget.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Forgetting did not ask.")
    alert.buttons.matching(NSPredicate(format: "label != 'Cancel'")).firstMatch.tap()
    let firstRun = app.buttons["access.add-machine"]
    try require(firstRun, "The last machine's end did not lock the app.")
    relaunch()
    try require(firstRun, "The forgotten machine is back.")
    XCTAssertFalse(anyRow.exists, "The forgotten machine's chats are still there.")
  }

  // MARK: Helpers

  private func setScene(of node: ScratchNode, online: Bool) async throws {
    for machine in 0..<2 { try await node.setSceneMachine(machine, online: online) }
  }

  /// A row's title without what changes about it.
  private func name(_ label: String) -> String {
    String(label.prefix { $0 != "," && $0 != "." })
  }
}
