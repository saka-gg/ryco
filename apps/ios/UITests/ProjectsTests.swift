import XCTest

/// A project's page, and what can be done to a project from the phone.
@MainActor final class ProjectsTests: UITestCase {
  private var node: ScratchNode!
  private var project: ScratchNode.FilesProject!

  private var page: XCUIElement { app.scrollViews["project.page"].firstMatch }

  private func start(largestText: Bool = false) async throws {
    node = try ScratchNode()
    project = try await node.startFilesProject()
    launchFresh(pairingLink: try await node.pairingLink())
    try require(app.buttons["chats.new"], "The chats list never appeared.", within: 60)
    if largestText {
      app.terminate()
      app.launchArguments += [
        "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
      ]
      app.launch()
      try require(app.buttons["chats.new"], "The chats list never appeared.", within: 60)
    }
    openLink("projects/\(node.environmentID)/\(project.projectId)")
    try require(page, "The project did not open.", within: 40)
  }

  private func choose(_ action: String) throws {
    app.buttons["project.menu"].firstMatch.tap()
    let button = app.buttons[action].firstMatch
    try require(button, "The menu has no “\(action)”.")
    try waitUntil(button, "is not enabled") { $0.isEnabled }
    button.tap()
  }

  func testShowsAProject() async throws {
    try await start()
    try require(
      app.buttons["project.chat.\(project.threadId)"].firstMatch, "The project's chat is missing.")
    screenshotInBothAppearances("project")
    app.buttons["project.notes"].firstMatch.tap()
    try require(app.textViews["notes.text"], "The project's notes cannot be written.")
    app.navigationBars.buttons.firstMatch.tap()
    try require(page, "The notes did not lead back.")
    app.buttons["project.copyProject"].firstMatch.tap()
    try require(app.buttons["copy.start"], "The project cannot be copied.")
    app.navigationBars.buttons["Close"].firstMatch.tap()
    try waitUntil(app.buttons["copy.start"], "is still there") { !$0.exists }

    app.buttons["project.files"].firstMatch.tap()
    let readme = app.buttons["files.row.README.md"].firstMatch
    try require(readme, "The project's files never appeared.", within: 40)
    readme.press(forDuration: 1)
    let mention = app.buttons["Ask about it in a new chat"].firstMatch
    try require(mention, "The file has no menu.")
    screenshot("project file menu")
    mention.tap()
    try waitUntil(app.textViews["composer.text"].firstMatch, "does not hold the mention") {
      $0.exists && !self.text(of: $0).isEmpty
    }
    XCTAssertFalse(app.staticTexts["Prompt from a link"].exists, "No link brought this.")
    screenshotInBothAppearances("project file mentioned")
  }

  func testRenamesAProject() async throws {
    try await start()
    try choose("Rename")
    let field = app.alerts.textFields.firstMatch
    try require(field, "The name cannot be changed.")
    screenshotInBothAppearances("project rename")
    let name = text(of: field)
    XCTAssertFalse(name.isEmpty, "The name it has is not filled in.")
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: name.count))
    field.typeText("Renamed here")
    tapAway("Save")
    try waitUntil(app.navigationBars.firstMatch, "does not show the new name") {
      $0.identifier.contains("Renamed here")
    }
  }

  /// Removing takes the project from Ryco and leaves the folder alone, and says so before.
  func testRemovesAProjectAfterAsking() async throws {
    try await start()
    try choose("Remove project")
    let alert = app.alerts.firstMatch
    try require(alert, "It did not ask.")
    let untouched = alert.staticTexts.matching(
      NSPredicate(format: "label CONTAINS 'Files on disk are not touched'"))
    XCTAssertTrue(untouched.firstMatch.exists, "It does not say what happens to the files.")
    screenshotInBothAppearances("project remove")
    alert.buttons["Cancel"].tap()
    XCTAssertTrue(page.exists)
    try choose("Remove project")
    try require(alert, "It did not ask again.")
    alert.buttons["Remove project"].tap()
    XCTAssertTrue(page.waitForNonExistence(timeout: 30), "The project is still open.")
    XCTAssertTrue(
      FileManager.default.fileExists(atPath: "\(project.folder)/README.md"),
      "Removing the project removed its files.")

    // The folder is there still, so it can come back.
    try addFolder()
  }

  private func addFolder() throws {
    openLink("projects/new")
    let type = app.buttons["addProject.typePath"].firstMatch
    try require(type, "The form did not open.", within: 40)
    try require(app.buttons["addProject.add"].firstMatch, "No folder was listed.", within: 40)
    screenshotInBothAppearances("project add")
    try go(to: "/no/such/folder")
    try require(
      app.staticTexts["This folder could not be opened. Check the path and try again."].firstMatch,
      "It does not say that the folder is missing.")
    screenshotInBothAppearances("project add missing folder")
    try go(to: project.folder)
    try require(
      app.buttons["addProject.folder.docs"].firstMatch, "The folder's folders are missing.")
    screenshot("project add folder")
    app.buttons["addProject.add"].firstMatch.tap()
    try require(page, "The new project did not open.", within: 40)
  }

  /// Typed text hides the simulator's keyboard, and the next touch brings it back: the button may
  /// move out from under that touch.
  private func tapAway(_ button: String) {
    let alert = app.alerts.firstMatch
    alert.buttons[button].tap()
    if !alert.waitForNonExistence(timeout: 3) { alert.buttons[button].tap() }
  }

  private func go(to path: String) throws {
    app.buttons["addProject.typePath"].firstMatch.tap()
    let field = app.alerts.textFields.firstMatch
    try require(field, "There is no field for the path.")
    let held = field.value as? String ?? ""
    field.typeText(
      String(repeating: XCUIKeyboardKey.delete.rawValue, count: held.count) + path)
    tapAway("Go")
  }

  func testFitsTheLargestText() async throws {
    try await start(largestText: true)
    screenshotInBothAppearances("largest project")
    try choose("Remove project")
    try require(app.alerts.firstMatch, "It did not ask.")
    screenshotInBothAppearances("largest project remove")
    app.alerts.buttons["Cancel"].tap()
    openLink("projects/new")
    try require(app.buttons["addProject.add"].firstMatch, "No folder was listed.", within: 40)
    screenshotInBothAppearances("largest project add")
  }
}
