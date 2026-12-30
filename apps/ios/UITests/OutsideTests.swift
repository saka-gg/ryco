import XCTest

/// The ways into the app from outside: the share sheet, the icon's menu and Shortcuts. The other
/// apps speak the simulator's language, so what is tapped in them is named in both.
@MainActor final class OutsideTests: UITestCase {
  private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  private let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
  private let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")
  private let files = XCUIApplication(bundleIdentifier: "com.apple.DocumentsApp")
  private let shortcuts = XCUIApplication(bundleIdentifier: "com.apple.shortcuts")

  // MARK: The share sheet

  func testAPageFromSafariFillsANewTaskIn() async throws {
    let node = try await launchPaired()
    // Cold: the link that opens the app starts it.
    app.terminate()
    try await sharePage(of: node)
    let note = element("share.note", in: safari)
    try require(note, "The share sheet did not come up.", within: 30)
    screenshotOfScreenInBothAppearances("share link")
    note.tap()
    note.typeText("What is this about?")
    screenshotOfScreen("share link keyboard")
    element("share.start", in: safari).tap()

    try requireTask(holding: "What is this about?", "A page to share", node.pageURL.absoluteString)
    XCTAssertTrue(send.isEnabled)
    XCTAssertFalse(sent(containing: "What is this about?").firstMatch.exists, "It was sent.")
    screenshotInBothAppearances("share taken")
    app.buttons["shell.close"].tap()
    try require(app.buttons["chats.new"], "The form did not close.")

    // A share is taken once.
    relaunch()
    try showChatRow(node)
    XCTAssertFalse(newTask.waitForExistence(timeout: 5), "The share came back.")
  }

  func testPhotosAreAttached() async throws {
    _ = try await launchPaired()
    photos.launch()
    tap(["Continue", "Fortfahren"], in: photos, within: 5)
    declineSystemQuestion()
    tap(["Select", "Auswählen"], in: photos)
    let pictures = photos.images.matching(identifier: "PXGGridLayout-Info")
    try require(pictures.element(boundBy: 1), "Photos has nothing to share.")
    pictures.element(boundBy: 0).tap()
    pictures.element(boundBy: 1).tap()
    tap(["Share", "Teilen"], in: photos)
    try openShareSheet(in: photos)
    screenshotOfScreenInBothAppearances("share photos")
    element("share.start", in: photos).tap()
    try require(newTask, "Sharing did not open New Task.", within: 40)
    let remove = app.buttons.matching(identifier: "composer.attachment.remove")
    try waitUntil(remove.element(boundBy: 1), "is missing", within: 40) { $0.exists }
    XCTAssertEqual(remove.count, 2)
    try waitUntil(send, "stays off", within: 40) { $0.isEnabled }
    screenshotInBothAppearances("share photos taken")
  }

  /// A video is copied from file to file: an extension that read it would be ended by iOS.
  func testFilesAreAttachedAndALargeVideoFitsTheMemory() async throws {
    let node = try await launchPaired()
    try await node.putFiles()
    files.launch()
    tap(["Browse", "Durchsuchen"], in: files)
    tap(["On My iPhone", "Auf meinem iPhone"], in: files, within: 3)
    let folder = files.cells.matching(NSPredicate(format: "label BEGINSWITH 'Ryco tests'"))
      .firstMatch
    try require(folder, "Files does not show the folder.")
    folder.tap()
    let video = files.cells.matching(NSPredicate(format: "label BEGINSWITH 'Holiday'")).firstMatch
    try require(video, "Files does not show the video.")
    dump(files, "folder")
    tap(["More", "Mehr"], in: files, within: 5)
    tap(["Select", "Auswählen"], in: files)
    video.tap()
    files.cells.matching(NSPredicate(format: "label BEGINSWITH 'Report'")).firstMatch.tap()
    tap(["Share", "Teilen"], in: files)
    try openShareSheet(in: files)
    screenshotOfScreenInBothAppearances("share files")
    let memory = try await node.shareMemory()
    print("SHARE MEMORY \(memory / 1_048_576) MB")
    XCTAssertLessThan(memory, 80 * 1_048_576, "The video went through memory.")
    element("share.start", in: files).tap()
    try require(newTask, "Sharing did not open New Task.", within: 60)
    // No message carries a video of this size, and the form says so by its name.
    let problem = app.buttons["composer.error"]
    try require(problem, "The form does not say what became of the video.", within: 60)
    XCTAssertTrue(problem.label.contains("Holiday.mov"), problem.label)
    let remove = app.buttons.matching(identifier: "composer.attachment.remove")
    try waitUntil(remove.firstMatch, "is missing") { $0.exists }
    XCTAssertEqual(remove.count, 1)
    screenshotInBothAppearances("share files taken")
  }

  func testAShareIsOfferedLaterWhenTheAppDoesNotOpen() async throws {
    let node = try await launchPaired()
    try await sharePage(of: node)
    element("share.note", in: safari).tap()
    element("share.note", in: safari).typeText("[stay]")
    element("share.start", in: safari).tap()
    let done = named(["Done", "Fertig"], in: safari)
    try require(done, "The sheet does not say that the share waits.")
    screenshotOfScreenInBothAppearances("share waits")
    XCTAssertNotEqual(app.state, .runningForeground)
    done.tap()
    app.terminate()
    app.launch()
    try requireTask(holding: node.pageURL.absoluteString)
  }

  func testAShareWaitsForTheFirstMachine() async throws {
    let node = try ScratchNode()
    launchFresh()
    try require(app.buttons["access.add-machine"], "The first run never appeared.")
    try await sharePage(of: node)
    try startShare(in: safari)
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
    try require(app.buttons["access.add-machine"], "The first run is gone.")
    XCTAssertFalse(newTask.exists, "The gate let it in.")

    // iOS may end the app meanwhile, and the share waits on the phone.
    relaunch()
    let field = try addMachine()
    field.tap()
    field.typeText(try await node.pairingLink() + "\n")
    try requireTask(holding: node.pageURL.absoluteString)
    screenshot("share after pairing")
  }

  func testAShareJoinsTheTaskThatIsBeingWritten() async throws {
    let node = try await launchPaired()
    app.buttons["chats.new"].tap()
    try require(newTask, "New Task did not open.")
    prompt.tap()
    prompt.typeText("Written before")
    try await sharePage(of: node)
    try startShare(in: safari)
    try requireTask(holding: "Written before", node.pageURL.absoluteString)
    screenshot("share joined")
  }

  func testTheShareSheetFitsTheLargestText() async throws {
    let node = try await launchPaired()
    try await node.setTextSize("accessibility-extra-extra-extra-large")
    addTeardownBlock { try? await node.setTextSize("large") }
    try await sharePage(of: node)
    let note = element("share.note", in: safari)
    try require(note, "The share sheet did not come up.", within: 30)
    screenshotOfScreenInBothAppearances("share largest text")
    XCTAssertTrue(element("share.start", in: safari).isHittable)
    note.tap()
    note.typeText("A note")
    screenshotOfScreen("share largest text keyboard")

    element("share.start", in: safari).tap()
    try requireTask(holding: "A note", node.pageURL.absoluteString)
    screenshotInBothAppearances("share taken largest text")
    app.swipeUp()
    screenshotInBothAppearances("share taken largest text end")
  }

  // MARK: The icon

  func testQuickActionsLeadToTheirPlaces() async throws {
    let node = try await launchPaired()
    try chooseFromIcon("new-chat")
    try require(app.navigationBars["New Chat"], "New chat did not open.")
    app.buttons["shell.close"].tap()
    try chooseFromIcon("search")
    try require(app.navigationBars["Search"], "Search did not open.")
    app.navigationBars.buttons.firstMatch.tap()
    let waiting = try await node.start("Waits for you", agent: .asks)
    try require(chatRow(titled: "Waits for you"), "The chat did not arrive.", within: 40)
    try await Task.sleep(for: .seconds(2))
    try chooseFromIcon("chat", screenshot: "icon menu")
    try requireChat("Waits for you", waiting)

    for (action, title) in [("new-chat", "New Chat"), ("search", "Search")] {
      app.terminate()
      try chooseFromIcon(action)
      try require(app.navigationBars[title], "\(title) did not open from a cold start.", within: 40)
    }
    app.terminate()
    try chooseFromIcon("chat")
    try requireChat("Waits for you", waiting)

    // Links and the scene's own ways in still work beside them.
    openLink("search")
    try require(app.navigationBars["Search"], "A link no longer leads anywhere.")
  }

  func testTheLastMachineTakesWhatWasOfferedWithIt() async throws {
    let node = try ScratchNode()
    _ = try await node.start("Waits as well", agent: .asks)
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    try openIconMenu()
    try require(springboard.buttons["chat"], "The waiting chat is not in the menu.")
    XCUIDevice.shared.press(.home)
    app.activate()
    openLink("connections")
    let row = app.buttons["machines.row.\(node.environmentID)"]
    try require(row, "Machines does not list the machine.")
    row.tap()
    let forget = app.buttons["machine.forget"]
    try require(app.staticTexts["machine.title"], "The machine's page did not open.")
    app.swipeUp()
    forget.tap()
    try require(app.alerts.firstMatch, "Forgetting did not ask.")
    app.alerts.buttons.matching(NSPredicate(format: "label != 'Cancel'")).firstMatch.tap()
    try require(app.buttons["access.add-machine"], "The app is still open.")
    try openIconMenu()
    XCTAssertFalse(springboard.buttons["chat"].exists, "The chat is still in the menu.")
    screenshotOfScreen("icon menu locked")
    XCUIDevice.shared.press(.home)

    try openRycoInShortcuts()
    shortcuts.buttons["bubble.left.and.text.bubble.right"].firstMatch.tap()
    try await Task.sleep(for: .seconds(4))
    screenshotOfScreen("shortcuts locked")
    dump(shortcuts, "shortcuts locked")
    XCTAssertFalse(offered("Waits as well").exists, "Shortcuts still names the chat.")
  }

  // MARK: Shortcuts

  func testShortcutsOpenAChatAndStartOne() async throws {
    let node = try await launchPaired()
    try openRycoInShortcuts()
    screenshotOfScreenInBothAppearances("shortcuts")
    shortcuts.buttons["bubble.left.and.text.bubble.right"].firstMatch.tap()
    try await Task.sleep(for: .seconds(4))
    dump(shortcuts, "shortcuts chats")
    dump(springboard, "shortcuts chats springboard")
    screenshotOfScreen("shortcuts chats")
    try require(offered("First chat"), "Shortcuts does not offer the chat.")
    offered("First chat").tap()
    try require(app.navigationBars["First chat"], "The chat did not open.", within: 40)
    _ = node

    try openRycoInShortcuts()
    shortcuts.buttons["square.and.pencil"].firstMatch.tap()
    try require(newTask, "Start a chat did not open New Task.", within: 40)
    XCTAssertEqual(text(of: prompt), "")
    screenshot("shortcuts new task")
  }

  /// A shortcut of the person's own, whose prompt New Task gets.
  func testAShortcutHandsItsPromptOver() async throws {
    _ = try await launchPaired()
    try openRycoInShortcuts()
    shortcuts.buttons["BackButton"].firstMatch.tap()
    tap(["All Shortcuts", "Alle Kurzbefehle"], in: shortcuts)
    shortcuts.buttons["main.button.newshortcut"].firstMatch.tap()
    tap(["Editor", "Edit"], in: shortcuts)
    let search = shortcuts.searchFields.firstMatch
    try require(search, "Shortcuts did not open its editor.")
    // The list of actions is still moving in.
    try await Task.sleep(for: .seconds(2))
    search.tap()
    search.typeText("Ryco")
    tap(["Start a chat", "Chat starten"], in: shortcuts)
    let summary = shortcuts.otherElements.matching(
      NSPredicate(format: "label CONTAINS 'Text' OR label CONTAINS 'Prompt'")
    ).matching(NSPredicate(format: "label CONTAINS[c] 'chat'")).firstMatch
    try require(summary, "The action does not show its prompt.")
    try await Task.sleep(for: .seconds(1))
    screenshotOfScreen("shortcuts action")
    named(["Text", "Prompt"], in: shortcuts).tap()
    try await Task.sleep(for: .seconds(1))
    dump(shortcuts, "shortcuts prompt")
    shortcuts.typeText("Tidy up the readme")
    screenshotOfScreen("shortcuts prompt typed")
    // The bar for variables is over the buttons.
    shortcuts.buttons["xmark"].firstMatch.tap()
    try await Task.sleep(for: .seconds(1))
    tap(["Play", "play", "wiedergeben", "Wiedergeben"], in: shortcuts)
    try requireTask(holding: "Tidy up the readme")
    screenshotInBothAppearances("shortcuts prompt taken")
    XCTAssertFalse(sent(containing: "Tidy up the readme").firstMatch.exists, "It was sent.")

    // Leaves none behind.
    shortcuts.launch()
    let made = shortcuts.cells.matching(
      NSPredicate(format: "label BEGINSWITH 'Chat starten' OR label BEGINSWITH 'Start a chat'")
    ).firstMatch
    for _ in 0..<3 where made.waitForExistence(timeout: 5) {
      made.press(forDuration: 1.2)
      tap(["Delete", "Löschen"], in: shortcuts, within: 3)
      tap(["Delete Shortcut", "Kurzbefehl löschen"], in: shortcuts, within: 3)
    }
    dump(shortcuts, "shortcuts left")
  }

  // MARK: The crash log

  func testACrashOfTheCoreIsListedAfterTheNextStart() async throws {
    let node = try ScratchNode()
    try await changeCore(
      of: node, with: "setTimeout(() => { throw new Error('Broken on purpose'); }, 4000);")
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    try await Task.sleep(for: .seconds(5))
    relaunch()
    try showChatRow(node)
    openLink("settings/diagnostics")
    let crash = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS 'Broken on purpose'"))
    try require(crash.firstMatch, "Diagnostics does not list the crash.")
    screenshotInBothAppearances("diagnostics crash")
  }

  // MARK: Helpers

  private var newTask: XCUIElement { app.navigationBars["New Task"] }
  private var prompt: XCUIElement { app.textViews["composer.text"].firstMatch }
  private var send: XCUIElement { app.buttons["composer.send"].firstMatch }

  @discardableResult
  private func launchPaired() async throws -> ScratchNode {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    return node
  }

  private func requireTask(holding texts: String...) throws {
    try require(newTask, "New Task did not open.", within: 60)
    try waitUntil(prompt, "does not hold \(texts)", within: 30) { field in
      let text = field.value as? String ?? ""
      return texts.allSatisfy(text.contains)
    }
  }

  private func requireChat(_ title: String, _ id: String) throws {
    try require(app.navigationBars[title], "The chat \(title) did not open.", within: 40)
  }

  /// Opens a page in Safari and its share sheet, up to Ryco's page in it.
  private func sharePage(of node: ScratchNode) async throws {
    XCUIDevice.shared.system.open(node.pageURL)
    // The first page of a new simulator takes a while.
    try require(
      safari.webViews.staticTexts["A page to share"], "Safari did not show the page.", within: 90)
    declineSystemQuestion()
    // Beside the address when the text is large.
    let share = safari.buttons["ShareButton"].firstMatch
    if share.exists {
      share.tap()
    } else {
      safari.buttons["MoreMenuButton"].firstMatch.tap()
      tap(["Share", "Teilen"], in: safari)
    }
    try openShareSheet(in: safari)
  }

  private func openShareSheet(in host: XCUIApplication) throws {
    let ryco = named(["Ryco Native"], in: host)
    var isMoved = false
    // The apps are a row that only has those in sight.
    let row = host.scrollViews.containing(.cell, identifier: "shareCell").firstMatch
    if row.waitForExistence(timeout: 30) {
      // By place: XCTest calls the row offscreen, which another process draws.
      let frame = row.frame
      let origin = host.coordinate(withNormalizedOffset: .zero)
      for _ in 0..<8 where !ryco.exists {
        isMoved = true
        origin.withOffset(CGVector(dx: frame.maxX - 20, dy: frame.midY)).press(
          forDuration: 0.05,
          thenDragTo: origin.withOffset(CGVector(dx: frame.minX + 40, dy: frame.midY)))
      }
    }
    guard ryco.waitForExistence(timeout: 30) else {
      dump(host, "failure sheet")
      throw Missing(errorDescription: "The share sheet does not offer Ryco.")
    }
    if !isMoved {
      ryco.tap()
    } else {
      // The last of the row, before "More", once the row rests at its end.
      Thread.sleep(forTimeInterval: 2)
      host.coordinate(withNormalizedOffset: .zero)
        .withOffset(CGVector(dx: row.frame.minX + 20, dy: row.frame.midY)).tap()
    }
    guard element("share.start", in: host).waitForExistence(timeout: 60) else {
      dump(host, "failure sheet")
      throw Missing(errorDescription: "Ryco did not show what is shared.")
    }
  }

  private func startShare(in host: XCUIApplication) throws {
    element("share.start", in: host).tap()
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "iOS did not open Ryco.")
  }

  private func openIconMenu() throws {
    XCUIDevice.shared.press(.home)
    let icon = springboard.icons["Ryco Native"].firstMatch
    try require(icon, "The app has no icon.")
    // The home screen is still moving in, and may show another of its pages.
    Thread.sleep(forTimeInterval: 1)
    for _ in 0..<3 where !icon.isHittable { springboard.swipeLeft() }
    icon.press(forDuration: 1.2)
    try require(springboard.buttons["new-chat"], "The icon has no menu.")
  }

  private func chooseFromIcon(_ action: String, screenshot: String? = nil) throws {
    try openIconMenu()
    if let screenshot { screenshotOfScreenInBothAppearances(screenshot) }
    try require(springboard.buttons[action], "The menu has no \(action).")
    springboard.buttons[action].tap()
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
  }

  private func openRycoInShortcuts() throws {
    shortcuts.launch()
    tap(["Continue", "Fortfahren"], in: shortcuts, within: 4)
    let ours = shortcuts.buttons["bubble.left.and.text.bubble.right"].firstMatch
    if ours.exists { return }
    let row = named(["Ryco Native"], in: shortcuts)
    if !row.waitForExistence(timeout: 3) { shortcuts.buttons["BackButton"].firstMatch.tap() }
    try require(row, "Shortcuts does not list the app.")
    row.tap()
    try require(ours, "Shortcuts does not offer Open chat.")
  }

  /// A choice Shortcuts asks for shows in its own window or over everything.
  private func offered(_ title: String) -> XCUIElement {
    let holds = NSPredicate(format: "label CONTAINS %@", title)
    let inApp = shortcuts.descendants(matching: .any).matching(holds).firstMatch
    return inApp.waitForExistence(timeout: 5)
      ? inApp : springboard.descendants(matching: .any).matching(holds).firstMatch
  }

  private func element(_ id: String, in host: XCUIApplication) -> XCUIElement {
    host.descendants(matching: .any)[id].firstMatch
  }

  private func named(_ labels: [String], in host: XCUIApplication) -> XCUIElement {
    host.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", labels)).firstMatch
  }

  /// Does nothing when it is not there: some only come up once per simulator.
  private func tap(_ labels: [String], in host: XCUIApplication, within limit: Double = 15) {
    let found = named(labels, in: host)
    if found.waitForExistence(timeout: limit) { found.tap() }
  }

  /// Whether another app may send notifications.
  private func declineSystemQuestion() {
    let question = springboard.alerts.firstMatch
    if question.waitForExistence(timeout: 3) { question.buttons.element(boundBy: 0).tap() }
  }

  /// What is in sight where the app is not in front.
  private func screenshotOfScreen(_ name: String) {
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  private func screenshotOfScreenInBothAppearances(_ name: String) {
    for (appearance, suffix) in [(XCUIDevice.Appearance.dark, "dark"), (.light, "light")] {
      XCUIDevice.shared.appearance = appearance
      Thread.sleep(forTimeInterval: 1)
      screenshotOfScreen("\(name) \(suffix)")
    }
  }

  private func dump(_ host: XCUIApplication, _ name: String) {
    let tree = XCTAttachment(string: host.debugDescription)
    tree.name = name + " tree.txt"
    tree.lifetime = .keepAlways
    add(tree)
    screenshotOfScreen(name)
  }
}
