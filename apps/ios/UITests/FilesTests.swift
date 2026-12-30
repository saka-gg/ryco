import XCTest

/// The files of a chat's folder on a real node: `scripts/scratchFiles.ts` makes them.
@MainActor final class FilesTests: UITestCase {
  private var node: ScratchNode!
  private var project: ScratchNode.FilesProject!

  private var text: XCUIElement { app.textViews["files.text"].firstMatch }

  private func row(_ path: String) -> XCUIElement { app.buttons["files.row.\(path)"].firstMatch }

  /// Starts the app with a chat in the project.
  private func start(largestText: Bool = false) async throws {
    node = try ScratchNode()
    project = try await node.startFilesProject()
    launchFresh(pairingLink: try await node.pairingLink())
    try require(app.buttons["chats.new"], "The chats list never appeared.", within: 60)
    guard largestText else { return }
    app.terminate()
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launch()
    try require(app.buttons["chats.new"], "The chats list never appeared.", within: 60)
  }

  /// Opens the files, or one of them, as a link to it does.
  private func open(_ path: String? = nil, line: Int? = nil) {
    var link = "threads/\(node.environmentID)/\(project.threadId)/files"
    if let path {
      link += "/" + path.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    }
    if let line { link += "?line=\(line)" }
    openLink(link)
  }

  private func openFiles() throws {
    open()
    try require(row("README.md"), "The files never appeared.", within: 40)
  }

  private func requireText(_ start: String, within limit: TimeInterval = 40) throws {
    try waitUntil(text, "does not show \(start)", within: limit) {
      $0.exists && ($0.value as? String ?? "").contains(start)
    }
  }

  private func requireMessage(_ title: String) throws {
    try require(app.staticTexts[title].firstMatch, "It never said “\(title)”.", within: 40)
  }

  private func goBack() { app.navigationBars.buttons.firstMatch.tap() }

  private func choose(_ action: String) throws {
    let menu = app.buttons["files.menu"].firstMatch
    try require(menu, "The file has no menu.")
    menu.tap()
    let button = app.buttons[action].firstMatch
    try require(button, "The menu has no “\(action)”.")
    button.tap()
  }

  // MARK: The browser

  func testBrowsesTheTree() async throws {
    try await start()
    try open(chat: project.threadId)
    app.buttons["thread.title"].firstMatch.tap()
    try require(app.buttons["thread.files"], "The details did not open.")
    app.buttons["thread.files"].tap()
    try require(row("src"), "The files never appeared.", within: 40)
    screenshotInBothAppearances("files browser")
    row("src").tap()
    try require(row("src/lib"), "The folder did not open.")
    // A folder that holds nothing but one folder opens with it.
    row("src/lib").tap()
    try require(row("src/lib/deep/util.ts"), "The deep folder did not open.")
    XCTAssertEqual(row("src").value as? String, "open")
    screenshotInBothAppearances("files tree open")

    row("src/lib/deep/util.ts").tap()
    try require(text, "The file did not open.", within: 40)
    goBack()
    let recent = app.buttons["files.recent.src/lib/deep/util.ts"].firstMatch
    try require(recent, "The file is not among the recent ones.")
    XCTAssertTrue(row("src/lib").exists, "Going back closed the folders.")
    screenshotInBothAppearances("files recent")
    app.buttons["files.collapse"].tap()
    XCTAssertTrue(row("src/lib").waitForNonExistence(timeout: 10))
    recent.tap()
    try require(text, "The recent file did not open.")
  }

  func testSearchesWhileTyping() async throws {
    try await start()
    try openFiles()
    let field = app.textFields["files.search"].firstMatch
    field.tap()
    field.typeText("util")
    try require(row("src/lib/deep/util.ts"), "The search did not find the file.")
    XCTAssertFalse(row("README.md").exists)
    screenshotInBothAppearances("files search")
    row("src/lib/deep/util.ts").tap()
    try require(text, "The result did not open.")
    goBack()
    try require(row("src/lib/deep/util.ts"), "Going back lost the search.")
    XCTAssertEqual(field.value as? String, "util")

    app.buttons["Clear text"].firstMatch.tap()
    try require(row("README.md"), "Clearing the search did not bring the tree back.")
    field.tap()
    field.typeText("nothing like it")
    try requireMessage("No matching files")
    screenshotInBothAppearances("files no matches")
  }

  func testSaysThatTheMachineIsAwayDuringASearch() async throws {
    try await start()
    try openFiles()
    let field = app.textFields["files.search"].firstMatch
    field.tap()
    field.typeText("ut")
    try require(row("src/lib/deep/util.ts"), "The search did not find the file.")
    try await node.setOnline(false)
    addTeardownBlock { [node] in try? await node?.setOnline(true) }
    field.typeText("il")
    let away = app.staticTexts.matching(
      NSPredicate(format: "label BEGINSWITH 'Machine not connected' OR label BEGINSWITH 'Not conn'")
    ).firstMatch
    try require(away, "It never said that the machine is away.", within: 60)
    screenshotInBothAppearances("files search offline")
    try await node.setOnline(true)
    try require(
      row("src/lib/deep/util.ts"), "The search did not go on with the machine back.", within: 60)
    XCTAssertTrue(away.waitForNonExistence(timeout: 20))
  }

  func testListsThousandsOfFiles() async throws {
    try await start()
    try openFiles()
    row("many").tap()
    try require(row("many/entry-0000.txt"), "The large folder did not open.")
    for _ in 0..<12 { app.swipeUp(velocity: .fast) }
    screenshot("files thousands")
    app.buttons["files.collapse"].tap()
    try require(row("README.md"), "The folder did not close.")
    XCTAssertFalse(row("many/entry-0000.txt").exists)
  }

  // MARK: One file

  /// A link in rendered markdown goes by the name of its file.
  private func tapLink(_ name: String) throws {
    let link = app.descendants(matching: .any).matching(
      NSPredicate(format: "elementType == %d AND label CONTAINS %@",
        XCUIElement.ElementType.link.rawValue, name)
    ).firstMatch
    try require(link, "The link to \(name) is missing.")
    link.tap()
  }

  func testShowsText() async throws {
    try await start()
    open("src/app.ts", line: 120)
    try requireText("step120")
    // The colors arrive after the text.
    try await Task.sleep(for: .seconds(2))
    screenshotInBothAppearances("file line 120")
    text.swipeLeft()
    screenshot("file sideways")
    try choose("Wrap lines")
    screenshotInBothAppearances("file wrapped")
    try choose("Find in file")
    let find = app.searchFields.firstMatch
    try require(find, "The find bar did not open.")
    find.typeText("end 206")
    // Only the lines around it may be on screen, and the match is past the right edge.
    try await Task.sleep(for: .seconds(2))
    screenshotInBothAppearances("file find")
  }

  func testShowsMarkdown() async throws {
    try await start()
    open("README.md")
    let rendered = app.scrollViews["files.markdown"].firstMatch
    try require(rendered, "The file is not rendered.", within: 40)
    try await Task.sleep(for: .seconds(2))
    screenshotInBothAppearances("file markdown")
    app.buttons["Raw"].firstMatch.tap()
    try requireText("# Workspace")
    screenshotInBothAppearances("file markdown raw")
    app.buttons["Rendered"].firstMatch.tap()
    try tapLink("guide.md")
    try require(app.navigationBars["guide.md"], "The link did not open the other file.")
    goBack()
    try require(rendered, "Going back lost the file.")
    try tapLink("outside.md")
    try requireMessage("Outside this folder")
    screenshotInBothAppearances("file outside")
  }

  func testShowsImagesAndDocuments() async throws {
    try await start()
    open("images/gradient.png")
    try require(app.images["gradient.png"], "The image never appeared.", within: 40)
    screenshotInBothAppearances("file image")
    goBack()
    open("images/broken.png")
    try requireMessage("This file could not be loaded")
    screenshotInBothAppearances("file broken image")
    goBack()
    open("images/page.pdf")
    let preview = app.buttons["Open document"].firstMatch
    try require(preview, "The document is not offered.", within: 40)
    screenshotInBothAppearances("file document")
    preview.tap()
    try waitUntil(preview, "stayed on screen", within: 40) { !$0.isHittable }
    try await Task.sleep(for: .seconds(2))
    screenshot("file document preview")
  }

  /// Each ends in what the file holds, or in a sentence that says why not.
  func testOddFilesEndInAClearState() async throws {
    try await start()
    try openFiles()
    row("odd").tap()
    try require(row("odd/vanishes.txt"), "The folder did not open.")
    screenshot("files odd names")
    try await node.change("odd/vanishes.txt", of: project, to: nil)
    row("odd/vanishes.txt").tap()
    try requireMessage("File not found")
    screenshotInBothAppearances("file vanished")
    goBack()

    for (path, title) in [
      ("odd/five megabytes.txt", "Too large to show"),
      ("odd/binary", "No preview for this file"),
      ("odd/loop-a", "This link leads nowhere"),
      ("odd/empty.txt", "Empty file"),
    ] {
      open(path)
      try requireMessage(title)
      screenshot("file \(title)")
      goBack()
    }
    open("odd/100% #1 & ünï “quoted” 'name' 日本 👩‍💻.md")
    try require(app.scrollViews["files.markdown"], "The odd name did not open.", within: 40)
    screenshot("file odd name")
  }

  func testShowsLargeTexts() async throws {
    try await start()
    open("odd/large.ts")
    try requireText("step2")
    let start = Date.now
    for _ in 0..<5 { text.swipeUp(velocity: .fast) }
    screenshot("file large")
    goBack()
    print("Scrolled the large file in \(Date.now.timeIntervalSince(start)) s")
    open("odd/one line.json")
    try requireText("row 0")
    let opened = Date.now
    for _ in 0..<3 { text.swipeUp(velocity: .fast) }
    screenshot("file one line")
    goBack()
    print("Scrolled the long line in \(Date.now.timeIntervalSince(opened)) s")
    XCTAssertTrue(text.waitForNonExistence(timeout: 10))
  }

  func testFollowsAChangeOnTheMachine() async throws {
    try await start()
    open("src/lib/deep/util.ts")
    try require(text, "The file did not open.", within: 40)
    try await node.change("src/lib/deep/util.ts", of: project, to: "// Written meanwhile\n")
    try requireText("Written meanwhile")
  }

  // MARK: Actions

  /// A file in the composer is a chip, which stands for one character of its text.
  private func holdsFile(_ composer: XCUIElement) -> Bool {
    text(of: composer).contains { $0 == "\u{FFFC}" } || text(of: composer).contains("README.md")
  }

  func testMentionsAFileInTheChat() async throws {
    try await start()
    try open(chat: project.threadId)
    let composer = app.textViews["composer.text"].firstMatch
    try require(composer, "The chat did not open.")
    app.buttons["thread.title"].firstMatch.tap()
    try require(app.buttons["thread.files"], "The details did not open.")
    app.buttons["thread.files"].tap()
    try require(row("README.md"), "The files never appeared.", within: 40)
    row("README.md").tap()
    try choose("Mention in chat")
    try waitUntil(composer, "does not hold the mention") {
      $0.exists && $0.isHittable && self.holdsFile($0)
    }
    screenshotInBothAppearances("file mentioned")
  }

  func testSharesAFile() async throws {
    try await start()
    open("src/app.ts")
    try requireText("step2")
    try choose("Share")
    let sheet = app.otherElements["ActivityListView"].firstMatch
    try require(sheet, "The share sheet did not open.", within: 40)
    screenshot("file shared")
  }

  func testFitsTheLargestText() async throws {
    try await start(largestText: true)
    try openFiles()
    screenshotInBothAppearances("largest files")
    row("README.md").tap()
    try require(app.scrollViews["files.markdown"], "The file did not open.", within: 40)
    screenshotInBothAppearances("largest markdown")
    app.buttons["Raw"].firstMatch.tap()
    try requireText("# Workspace")
    screenshotInBothAppearances("largest text")
    goBack()
    open("odd/five megabytes.txt")
    try requireMessage("Too large to show")
    screenshotInBothAppearances("largest too large")
  }
}
