import XCTest

/// Status, commit, push, pull requests and branches of a real repository with a remote on disk.
@MainActor final class SourceControlTests: UITestCase {
  private var done: XCUIElement { app.descendants(matching: .any)["git.done"].firstMatch }
  private var failure: XCUIElement { app.descendants(matching: .any)["git.error"].firstMatch }
  private var branch: XCUIElement { app.buttons["git.branch"].firstMatch }

  func testCommitsAndPushes() async throws {
    let (_, _) = try await openSourceControl("Commit and push", changes: true)
    XCTAssertTrue(branch.label.contains("main"))
    try waitUntil(app.buttons["git.commit"], "is not offered") { $0.isEnabled }
    XCTAssertTrue(app.staticTexts["9 uncommitted files"].exists)
    XCTAssertFalse(app.buttons["Discard"].exists)
    screenshotInBothAppearances("source control")

    app.buttons["git.commit"].tap()
    try require(app.buttons["commit.commit"], "The commit screen did not open.")
    screenshotInBothAppearances("commit")
    writeMessage("Change every kind of file")
    // Two quick taps are one commit.
    tap(app.buttons["commit.commit"], twice: true)
    try require(done, "The commit does not say that it is done.", within: 40)
    XCTAssertFalse(failure.exists)
    screenshotInBothAppearances("commit done")
    closeSheet()

    try waitUntil(branch, "does not say that a commit waits", within: 30) {
      ($0.value as? String)?.contains("1 ahead") == true
    }
    XCTAssertTrue(app.staticTexts["Nothing to commit"].exists)

    // The default branch asks first.
    app.buttons["git.push"].tap()
    try require(app.alerts.firstMatch, "A push to the default branch asked nothing.")
    screenshotInBothAppearances("push question")
    app.alerts.buttons["Cancel"].tap()
    XCTAssertFalse(done.exists)
    app.buttons["git.push"].tap()
    try require(app.alerts.firstMatch, "The second push asked nothing.")
    app.alerts.buttons["Push to main"].tap()
    try require(done, "The push does not say that it is done.", within: 40)
    try waitUntil(branch, "is not up to date", within: 30) {
      ($0.value as? String)?.contains("Up to date") == true
    }
    screenshotInBothAppearances("pushed")
  }

  func testMovesWorkToAFeatureBranch() async throws {
    _ = try await openSourceControl("Feature branch", changes: true)
    app.buttons["git.commit"].tap()
    let push = app.buttons["commit.commit-push"]
    try require(push, "The commit screen did not open.")
    writeMessage("Move this away")
    tap(push)
    try require(app.alerts.firstMatch, "A push to the default branch asked nothing.")
    app.alerts.buttons["Create feature branch"].tap()
    try require(done, "The commit does not say that it is done.", within: 40)
    screenshot("feature branch done")
    closeSheet()
    try waitUntil(branch, "is still main", within: 30) { !$0.label.contains("main") }
  }

  func testSaysWhyTheMachineRefused() async throws {
    let (node, repository) = try await openSourceControl("Refused", changes: true)
    openLink("projects/\(node.environmentID)/\(repository.id)/git/branches")
    try require(branchRow("protected"), "The branches are missing.")
    branchRow("protected").tap()
    try waitUntil(branch, "did not switch", within: 30) { $0.label.contains("protected") }
    app.buttons["git.commit"].tap()
    let push = app.buttons["commit.commit-push"]
    try require(push, "The commit screen did not open.")
    writeMessage("Not allowed")
    tap(push)
    try require(failure, "The refusal is not said.", within: 40)
    XCTAssertTrue(failure.label.contains("protected"), failure.label)
    screenshotInBothAppearances("push refused")
    closeSheet()

    // No service is behind the remote, so nobody can open a pull request.
    let create = app.buttons["git.create-pull-request"]
    try waitUntil(create, "is not offered", within: 30) { $0.exists && $0.isEnabled }
    create.tap()
    try require(failure, "The refused pull request is not said.", within: 40)
    screenshot("pull request refused")
  }

  func testFindsSwitchesAndCreatesBranches() async throws {
    let (node, repository) = try await openSourceControl("Branches", changes: false)
    branch.tap()
    try require(branchRow("feature/search"), "The branches are missing.")
    XCTAssertTrue(branchRow("main").isSelected)
    screenshotInBothAppearances("branches")
    let search = app.descendants(matching: .any)["branches.search"].firstMatch
    search.tap()
    app.typeText("share")
    try waitUntil(branchRow("feature/search"), "still shows") { !$0.exists }
    try require(branchRow("feature/share"), "The search did not find the branch.")
    XCTAssertTrue(app.keyboards.firstMatch.exists, "A search closed the keyboard.")
    app.typeText("-new")
    let create = app.buttons["branches.create"]
    try require(create, "A new name is not offered.")
    screenshotInBothAppearances("branches new")
    create.tap()
    try waitUntil(branch, "did not switch to the new branch", within: 30) {
      $0.exists && $0.label.contains("share-new")
    }
    try waitUntil(search, "is still there: the sheet did not close") { !$0.exists }

    openLink("projects/\(node.environmentID)/\(repository.id)/git/branches")
    try require(branchRow("feature/search"), "The branches are missing.")
    branchRow("feature/search").tap()
    try waitUntil(branch, "did not switch", within: 30) {
      $0.exists && $0.label.contains("feature/search")
    }
  }

  func testShowsTheLastStatusWhileTheMachineIsAway() async throws {
    let (node, _) = try await openSourceControl("Away status", changes: true)
    try waitUntil(app.buttons["git.commit"], "is not offered") { $0.isEnabled }
    branch.tap()
    try require(branchRow("feature/search"), "The branches are missing.")
    closeSheet()
    try await whileAway(node) {
      let notice = app.staticTexts["git.notice"]
      try require(notice, "Nothing says that the machine is away.", within: 60)
      XCTAssertTrue(notice.label.contains("Last checked"), notice.label)
      XCTAssertTrue(app.staticTexts["9 uncommitted files"].exists)
      XCTAssertFalse(app.buttons["git.commit"].isEnabled)
      XCTAssertFalse(app.buttons["git.push"].isEnabled)
      screenshotInBothAppearances("source control offline")
      branch.tap()
      try require(branchRow("feature/search"), "The branches that were read are missing.")
      XCTAssertFalse(branchRow("feature/search").isEnabled)
      XCTAssertTrue(app.staticTexts["branches.notice"].exists)
      screenshotInBothAppearances("branches offline")
      closeSheet()
    }
    try waitUntil(app.buttons["git.commit"], "is not offered again", within: 60) { $0.isEnabled }
  }

  func testLargestText() async throws {
    let (_, _) = try await openSourceControl(
      "Largest status", changes: true, arguments: Self.largestText)
    screenshotInBothAppearances("largest source control")
    app.swipeUp()
    screenshot("largest source control below")
    app.swipeDown()
    branch.tap()
    try require(branchRow("feature/search"), "The branches are missing.")
    screenshotInBothAppearances("largest branches")
    app.navigationBars.buttons.firstMatch.tap()
    let commit = app.buttons["git.commit"]
    try require(commit, "Commit is missing.")
    commit.tap()
    try require(app.buttons["commit.commit"], "The commit screen did not open.")
    screenshotInBothAppearances("largest commit")
  }

  // MARK: Getting there

  private func openSourceControl(
    _ title: String, changes: Bool, arguments: [String] = []
  ) async throws -> (ScratchNode, ScratchNode.Repository) {
    let node = try ScratchNode()
    let repository = try await node.addRepository(title)
    let chat = try await node.startChat(title, changes ? "[change]" : "Say hello", in: repository)
    launchFresh(pairingLink: try await node.pairingLink(), arguments: arguments)
    try open(chat: chat)
    openLink("projects/\(node.environmentID)/\(repository.id)/source-control")
    try require(branch, "Source control did not open.", within: 30)
    return (node, repository)
  }

  private func branchRow(_ name: String) -> XCUIElement {
    app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'branches.row.' AND identifier ENDSWITH %@", name)
    ).firstMatch
  }

  private func writeMessage(_ text: String) {
    let field = app.descendants(matching: .any)["commit.message"].firstMatch
    field.tap()
    field.typeText(text)
    screenshot("commit written")
  }

  /// Typed text hides the simulator's keyboard, and the next touch brings it back: the button may
  /// move out from under that touch, which then does nothing.
  private func tap(_ button: XCUIElement, twice: Bool = false) {
    for _ in 1...2 {
      let frame = button.frame
      if twice { button.doubleTap() } else { button.tap() }
      Thread.sleep(forTimeInterval: 1.5)
      let hasRun = done.exists || failure.exists || app.alerts.firstMatch.exists || !button.isEnabled
      if hasRun || button.frame == frame { return }
    }
  }

  private func closeSheet() { app.navigationBars.buttons["Close"].firstMatch.tap() }
}
