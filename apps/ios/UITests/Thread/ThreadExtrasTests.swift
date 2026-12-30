import XCTest

/// What opens from a chat on a real node: its agents, the chats it handed work to, what it
/// published, and forks of it.
@MainActor final class ThreadExtrasTests: UITestCase {
  private func openDetails(_ button: String) throws {
    let pill = app.buttons["thread.title"].firstMatch
    try require(pill, "The title is missing.")
    pill.tap()
    let entry = app.buttons["thread.details.\(button)"].firstMatch
    try require(entry, "The details do not lead to \(button).")
    entry.tap()
  }

  private func relaunchWithLargestText() {
    app.terminate()
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launch()
  }

  func testShowsTheAgentsThatWork() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Agents", "[agents]", detached: true)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let chip = app.buttons["thread.agents"].firstMatch
    try require(chip, "Nothing says that agents work.")
    screenshotInBothAppearances("agents chip")
    chip.tap()
    try require(app.navigationBars["Agents"], "The agents did not open.")
    let done = app.buttons.matching(identifier: "thread.agent")
      .matching(NSPredicate(format: "label CONTAINS[c] 'Read the logs'")).firstMatch
    try require(done, "The agent that is done is missing.")
    screenshotInBothAppearances("agents")
    done.tap()
    try require(
      app.descendants(matching: .any)["thread.agent.details"].firstMatch, "It did not unfold.")
    app.swipeUp()
    screenshotInBothAppearances("agents unfolded")
    app.buttons["Close"].firstMatch.tap()

    relaunchWithLargestText()
    try open(chat: chat)
    try require(chip, "Nothing says that agents work.")
    screenshot("agents chip largest text")
    chip.tap()
    try require(done, "The agent that is done is missing.")
    screenshotInBothAppearances("agents largest text")
    app.buttons["Close"].firstMatch.tap()
    app.buttons["composer.stop"].firstMatch.tap()
  }

  func testOpensADelegatedChatAndReturns() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    // The node looks at its agents once an app is connected, and then can hand work over.
    try showChatRow(node)
    let chat = try await node.startChat("Parent chat", "[delegate]")
    // The list is scrolled by now, and lists the chat as a group once the work is handed over.
    openLink("threads/\(node.environmentID)/\(chat)")
    let chip = app.buttons["thread.agents"].firstMatch
    try require(chip, "Nothing says that work was handed over.")
    chip.tap()
    let child = app.buttons.matching(identifier: "thread.agent")
      .matching(NSPredicate(format: "label CONTAINS 'Delegated chat'")).firstMatch
    try require(child, "The chat is missing.")
    screenshotInBothAppearances("agents delegated chat")
    child.tap()
    try require(app.navigationBars["Delegated chat"], "The chat did not open.")
    let parent = app.buttons["thread.parent"].firstMatch
    try require(parent, "Nothing leads back.")
    XCTAssertTrue(parent.label.contains("Parent chat"), parent.label)
    screenshotInBothAppearances("delegated chat")
    parent.tap()
    try require(app.navigationBars["Parent chat"], "It did not go back.")
    try require(chip, "The chat it came from is not the one it shows.")
    screenshot("back in the parent chat")
  }

  func testListsArtifactsAndGoesToTheirMessage() async throws {
    let node = try ScratchNode()
    let empty = try await node.startChat("Nothing published", "Say hello")
    let chat = try await node.startChat("Published", "[images 2]")
    try await node.send("[page]", to: chat)
    try await node.send("[long 30]", to: chat)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: empty)
    try openDetails("artifacts")
    try require(app.staticTexts["No artifacts"], "It does not say that there is nothing.")
    screenshotInBothAppearances("artifacts empty")
    app.buttons["Close"].firstMatch.tap()
    app.navigationBars.buttons.firstMatch.tap()

    try open(chat: chat)
    try openDetails("artifacts")
    let rows = app.buttons.matching(identifier: "thread.artifact")
    try waitUntil(rows.firstMatch, "does not list all four") { _ in rows.count == 4 }
    XCTAssertTrue(rows.firstMatch.label.contains("A curious page"), rows.firstMatch.label)
    settle(1)
    screenshotInBothAppearances("artifacts")

    // A file opens in the system's preview, over the list.
    let notes = rows.matching(NSPredicate(format: "label CONTAINS 'notes.txt'")).firstMatch
    notes.tap()
    // It names it without its ending.
    let preview = app.navigationBars["notes"].firstMatch
    try require(preview, "The file did not open.")
    screenshot("artifacts file")
    preview.buttons.firstMatch.tap()

    // An image and a page open over it too.
    rows.matching(NSPredicate(format: "label CONTAINS 'photo-1'")).firstMatch.tap()
    let close = app.buttons["thread.gallery.close"].firstMatch
    try require(close, "The image did not open.")
    close.tap()

    let more = app.buttons["More for notes.txt"].firstMatch
    try require(more, "The list did not come back.")
    more.tap()
    screenshot("artifacts menu")
    app.buttons["Share or save"].firstMatch.tap()
    let sheet = app.otherElements["ActivityListView"].firstMatch
    try require(sheet, "Nothing to share with.")
    screenshot("artifacts share")
    app.buttons["header.closeButton"].firstMatch.tap()
    XCTAssertTrue(sheet.waitForNonExistence(timeout: 10))

    more.tap()
    app.buttons["Show in chat"].firstMatch.tap()
    let file = app.descendants(matching: .any).matching(
      NSPredicate(format: "identifier == 'thread.attachment' AND label CONTAINS 'notes.txt'")
    ).firstMatch
    try waitUntil(file, "is not on the screen") { $0.exists && $0.isHittable }
    screenshot("artifacts shown in chat")

    relaunchWithLargestText()
    try open(chat: chat)
    try openDetails("artifacts")
    try require(rows.firstMatch, "The artifacts are missing.")
    screenshotInBothAppearances("artifacts largest text")
  }

  /// The page itself tries to get out; what it could do, it writes down.
  func testKeepsAPageInItsFrame() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("A page", "[page]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let web = app.webViews.firstMatch
    func isKeptIn(_ place: String) throws {
      try require(web.staticTexts["A page"], "The page is missing \(place).")
      // The tries take up to a second or two.
      settle(4)
      let verdicts = web.staticTexts.matching(NSPredicate(format: "label CONTAINS 'kept out'"))
      XCTAssertEqual(verdicts.count, 6, web.debugDescription)
      XCTAssertFalse(
        web.staticTexts.matching(NSPredicate(format: "label CONTAINS 'GOT IN'")).firstMatch.exists)
      XCTAssertEqual(app.state, .runningForeground, "The page left the app by itself.")
    }
    try isKeptIn("in the chat")
    screenshotInBothAppearances("page in place")
    let fullSize = app.buttons["thread.page.open"].firstMatch
    try require(fullSize, "The page has no way to its full size.")
    fullSize.tap()
    try require(app.buttons["thread.page.share"], "The page did not open.")
    try isKeptIn("over the chat")
    screenshotInBothAppearances("page")

    // An app's address does nothing.
    web.links["A link to the app"].tap()
    settle(2)
    XCTAssertTrue(web.staticTexts["A page"].exists, "The page moved the app.")

    app.buttons["thread.page.share"].firstMatch.tap()
    let sheet = app.otherElements["ActivityListView"].firstMatch
    try require(sheet, "Nothing to share with.")
    app.buttons["header.closeButton"].firstMatch.tap()
    XCTAssertTrue(sheet.waitForNonExistence(timeout: 10))

    // A site opens in the browser, and the page stays.
    let browser = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    web.links["A link to the web"].tap()
    XCTAssertTrue(browser.wait(for: .runningForeground, timeout: 20), "The link did not open.")
    app.activate()
    XCTAssertTrue(web.staticTexts["A page"].waitForExistence(timeout: 10), "The page is gone.")
    app.buttons["Close"].firstMatch.tap()
    XCTAssertTrue(app.buttons["thread.page.share"].waitForNonExistence(timeout: 10))
  }

  func testSaysWhenAPageCannotBeRead() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("An unread page", "[page 5]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    // So much is read only when it is asked for.
    let card = app.buttons["thread.page.load"].firstMatch
    try require(card, "The page is missing.")
    XCTAssertTrue(card.label.contains("Tap to load"), card.label)
    screenshotInBothAppearances("page to load")
    try await node.setOnline(false)
    addTeardownBlock { try await node.setOnline(true) }
    card.tap()
    try waitUntil(card, "says nothing", within: 60) {
      $0.label.contains("This page could not be opened")
    }
    screenshotInBothAppearances("page offline")
    // By itself, once the machine is back.
    try await node.setOnline(true)
    try require(app.webViews.staticTexts["A page"], "The page did not come.", within: 90)
  }

  func testMovesThroughTheImages() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Images", "[images 3]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let first = app.descendants(matching: .any).matching(
      NSPredicate(format: "identifier == 'thread.attachment' AND label CONTAINS 'photo-1'")
    ).firstMatch
    try require(first, "The images are missing.")
    screenshotInBothAppearances("images in chat")
    let list = app.collectionViews["thread.timeline"].firstMatch
    if !first.isHittable { list.swipeDown() }
    first.tap()
    let count = app.staticTexts["thread.gallery.count"].firstMatch
    try waitUntil(count, "does not start with the first") { $0.exists && $0.label == "1 / 3" }
    settle(1)
    screenshot("gallery")

    func image(_ index: Int) -> XCUIElement { app.images["photo-\(index).png"].firstMatch }
    image(1).swipeLeft()
    try waitUntil(count, "did not go on") { $0.label == "2 / 3" }
    settle(1)
    screenshot("gallery second")

    // Zoomed in, a swipe moves the image and not to the next one.
    let window = app.windows.firstMatch
    image(2).doubleTap()
    settle(1)
    screenshot("gallery zoomed")
    window.swipeLeft(velocity: .slow)
    XCTAssertEqual(count.label, "2 / 3", "A zoomed image was left by a swipe.")
    image(2).doubleTap()
    settle(1)
    image(2).swipeLeft()
    try waitUntil(count, "did not go on after the zoom") { $0.label == "3 / 3" }

    image(3).pinch(withScale: 3, velocity: 3)
    settle(1)
    screenshot("gallery pinched")
    window.swipeRight(velocity: .slow)
    XCTAssertEqual(count.label, "3 / 3", "A pinched image was left by a swipe.")
    // Two taps lead back from any size. A pinch cannot here: it would start with one finger on the
    // bar, which XCUITest puts at the corners of the screen.
    window.doubleTap()
    settle(1)
    screenshot("gallery pinched back")
    image(3).swipeRight()
    try waitUntil(count, "did not go back") { $0.label == "2 / 3" }

    app.buttons["thread.gallery.share"].firstMatch.tap()
    let sheet = app.otherElements["ActivityListView"].firstMatch
    try require(sheet, "Nothing to share with.")
    screenshot("gallery share")
    app.buttons["header.closeButton"].firstMatch.tap()
    XCTAssertTrue(sheet.waitForNonExistence(timeout: 10))

    // A short pull comes back, a long one closes.
    let middle = window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
    middle.press(
      forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: 0, dy: 70)),
      withVelocity: .slow, thenHoldForDuration: 0.3)
    settle(1)
    XCTAssertTrue(count.exists, "A short pull closed the images.")
    middle.press(
      forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: 0, dy: 300)))
    XCTAssertTrue(count.waitForNonExistence(timeout: 5), "A pull down did not close the images.")
    XCTAssertTrue(first.waitForExistence(timeout: 5))
  }

  func testForksFromAReply() async throws {
    let node = try ScratchNode()
    let project = try await node.addRepository("Without a commit", isEmpty: true)
    let chat = try await node.startChat("To fork", "Say hello", in: project)
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let fork = app.buttons["thread.fork"].firstMatch
    try require(fork, "Nothing to fork with.")
    fork.tap()
    let name = app.textFields["thread.fork.name"].firstMatch
    try require(name, "The form did not open.")
    let submit = app.buttons["thread.fork.submit"].firstMatch
    try waitUntil(submit, "is not enabled") { $0.exists && $0.isEnabled }
    screenshotInBothAppearances("fork")
    name.tap()
    name.typeText("Another way\n")
    submit.tap()
    try require(app.navigationBars["Another way"], "The fork did not open.", within: 60)
    let parent = app.buttons["thread.parent"].firstMatch
    try require(parent, "Nothing leads back.")
    screenshotInBothAppearances("fork open")
    parent.tap()
    try require(app.navigationBars["To fork"], "It did not go back.")

    // The project has no commit, so no worktree can start from one: the form stays, says so and
    // offers to start from a branch instead.
    fork.tap()
    let worktree = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'New worktree'"))
      .firstMatch
    try require(worktree, "It offers no worktree.")
    worktree.tap()
    try waitUntil(submit, "is not enabled") { $0.exists && $0.isEnabled }
    screenshotInBothAppearances("fork worktree")
    submit.tap()
    let problem = app.descendants(matching: .any)["thread.fork.notice"].firstMatch
    try require(problem, "It does not say why there is no fork.", within: 60)
    app.swipeUp()
    screenshotInBothAppearances("fork failed")
    app.buttons["Cancel"].firstMatch.tap()

    relaunchWithLargestText()
    try open(chat: chat)
    let list = app.collectionViews["thread.timeline"].firstMatch
    try require(list, "The conversation is missing.")
    for _ in 0..<4 where !(fork.exists && fork.isHittable) { list.swipeUp() }
    fork.tap()
    try require(name, "The form did not open.")
    screenshotInBothAppearances("fork largest text")
  }
}
