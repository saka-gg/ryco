import XCTest

/// What every UI test needs: the app as a new install, waiting, and screenshots.
@MainActor class UITestCase: XCTestCase {
  let app = XCUIApplication()

  /// For `launchFresh`: the largest text a person can choose.
  static let largestText = [
    "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
  ]

  /// Starts the app without anything an earlier test saved, paired if a link is given.
  func launchFresh(
    pairingLink: String? = nil, language: String = "en", arguments: [String] = []
  ) {
    // Whatever the simulator speaks.
    app.launchArguments =
      ["-AppleLanguages", "(\(language))", "-AppleLocale", language == "en" ? "en_US" : language]
      + arguments
    app.launchEnvironment["RYCO_ERASE_SAVED_STATE"] = "1"
    app.launchEnvironment["RYCO_PAIRING_URL"] = pairingLink
    app.launch()
    // The next start, which a link can cause too, keeps what was saved.
    app.launchEnvironment = [:]
  }

  /// Has the next launch run this build's core with a script behind it, which can replace what
  /// `__rycoHost` and `__rycoCore` do before the core starts.
  func changeCore(of node: ScratchNode, with script: String) async throws {
    let (built, _) = try await URLSession.shared.data(from: node.coreURL)
    let file = FileManager.default.temporaryDirectory.appending(path: "changed-core.js")
    try (built + Data("\n;\(script)".utf8)).write(to: file)
    app.launchEnvironment["RYCO_CORE_URL"] = file.absoluteString
  }

  /// Stops the node, and starts it again however the test goes: the others share it.
  func whileAway(_ node: ScratchNode, _ test: () async throws -> Void) async throws {
    try await node.setOnline(false)
    do {
      try await test()
    } catch {
      try await node.setOnline(true)
      throw error
    }
    try await node.setOnline(true)
  }

  /// Ends the app and starts it as a person would, with what it saved.
  func relaunch() {
    app.terminate()
    app.launch()
  }

  /// Starts the app again at the largest text size.
  func useLargestText() {
    app.terminate()
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launch()
  }

  /// As from another app; `app.open` would start the app again.
  func openLink(_ path: String) {
    XCUIDevice.shared.system.open(URL(string: "ryco-native://\(path)")!)
    let confirm = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Open"]
    if confirm.waitForExistence(timeout: 2) { confirm.tap() }
  }

  /// From the first run to the form that adds a machine; its field for a link.
  func addMachine() throws -> XCUIElement {
    let button = app.buttons["access.add-machine"]
    try require(button, "The first run never appeared.")
    button.tap()
    let field = app.textFields["pairing.link"]
    try require(field, "The pairing form did not open.")
    return field
  }

  /// Its label also says how many chats need the person.
  var chatsTab: XCUIElement {
    app.tabBars.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Chats'")).firstMatch
  }

  func chatRow(_ node: ScratchNode) -> XCUIElement {
    app.descendants(matching: .any)["chats.row.\(node.threadID)"].firstMatch
  }

  /// Waits for the list and scrolls it to the node's first chat: other tests start newer ones.
  @discardableResult
  func showChatRow(
    _ node: ScratchNode, _ message: String = "The chats list never showed the chat."
  ) throws -> XCUIElement {
    let anyRow = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chats.row.'"))
    try require(anyRow.firstMatch, message, within: 30)
    let row = chatRow(node)
    // Rows arrive one page after the other, and one under the tab bar cannot be tapped.
    let end = Date.now.addingTimeInterval(60)
    while Date.now < end {
      if row.exists, row.frame.maxY < app.tabBars.firstMatch.frame.minY { return row }
      app.swipeUp()
    }
    screenshot("failure")
    throw Missing(errorDescription: message)
  }

  /// Replies with this text. They are UIKit text views inside the row.
  func replies(containing text: String) -> XCUIElementQuery {
    app.textViews.matching(NSPredicate(format: "label CONTAINS %@", text))
  }

  /// Messages the reader sent.
  func sent(containing text: String) -> XCUIElementQuery {
    app.staticTexts.matching(identifier: "thread.user")
      .matching(NSPredicate(format: "label CONTAINS %@", text))
  }

  /// Opens a chat from the list.
  func open(chat id: String) throws {
    let row = app.descendants(matching: .any)["chats.row.\(id)"].firstMatch
    try require(row, "The chats list never showed the chat.", within: 30)
    row.tap()
  }

  /// VoiceOver reads a row as one: its title first, then the rest.
  func chatRow(titled title: String) -> XCUIElement {
    app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'chats.row.' AND label BEGINSWITH %@", title)
    ).firstMatch
  }

  func chip(_ title: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "label == %@ OR label BEGINSWITH %@", title, title + ","))
      .firstMatch
  }

  /// Scrolls until the element can be used, clear of the floating button.
  func reachRow(_ element: XCUIElement) throws {
    _ = element.waitForExistence(timeout: 10)
    for _ in 0..<8 {
      if element.exists, element.isHittable, element.frame.maxY < app.frame.maxY - 190 { return }
      let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.6))
      start.press(
        forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -200)),
        withVelocity: .default, thenHoldForDuration: 0.2)
    }
    try require(element, "\(element) cannot be reached.", within: 1)
  }

  /// A finger that goes sideways and lifts at rest.
  func drag(_ row: XCUIElement, by distance: CGFloat) {
    let start = row.coordinate(
      withNormalizedOffset: CGVector(dx: distance < 0 ? 0.95 : 0.05, dy: 0.5))
    start.press(
      forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: distance, dy: 0)),
      withVelocity: .default, thenHoldForDuration: 0.3)
  }

  func requireGone(_ element: XCUIElement, _ message: String) throws {
    if element.waitForNonExistence(timeout: 10) { return }
    screenshot("failure")
    throw Missing(errorDescription: message)
  }

  struct Missing: LocalizedError {
    let errorDescription: String?
  }

  /// Ends the test when the element does not appear. `continueAfterFailure`
  /// would do that with an exception, which crashes the runner in an async test.
  func require(
    _ element: XCUIElement, _ message: String, within limit: TimeInterval = 20
  ) throws {
    if element.waitForExistence(timeout: limit) { return }
    screenshot("failure")
    throw Missing(errorDescription: message)
  }

  /// How long the app is in the background before iOS freezes it, and then frozen, in seconds:
  /// while the connections are still kept, as they are given up, and long after.
  /// `RYCO_E2E_AWAY` replaces them, as in `26:1200,40:60`.
  private var absences: [(awake: Double, frozen: Double)] {
    let wanted = ProcessInfo.processInfo.environment["RYCO_E2E_AWAY"] ?? "2:5,5:90,26:90,40:90"
    return wanted.split(separator: ",").map { absence in
      let parts = absence.split(separator: ":").compactMap { Double($0) }
      return (parts[0], parts[1])
    }
  }

  /// Leaves the app for the home screen, has it frozen there, and comes back, for each of
  /// `absences`. From the Chats tab: the machines have to be online there again, as many as before.
  func leaveAndComeBack(
    _ node: ScratchNode, then check: (_ away: String) async throws -> Void
  ) async throws {
    let machines = app.buttons["chats.machines"]
    for (awake, frozen) in absences {
      try require(machines, "The Chats tab does not say how many machines are online.")
      let before = machines.label
      XCTAssertTrue(before.contains("nline"), "Nothing is online to begin with: \(before)")
      let away = "\(Int(awake)) s awake, \(Int(frozen)) s frozen"
      XCUIDevice.shared.press(.home)
      try await Task.sleep(for: .seconds(awake))
      try await node.setFrozen(true)
      try await Task.sleep(for: .seconds(frozen))
      try await node.setFrozen(false)
      app.activate()
      let start = Date.now
      var isBack = false
      while !isBack, Date.now.timeIntervalSince(start) < 60 {
        try await Task.sleep(for: .seconds(1))
        isBack = machines.exists && machines.label == before
        print("RESUME \(away): \(Int(Date.now.timeIntervalSince(start))) s: \(machines.label)")
      }
      screenshot("back after \(away)")
      try await attachConnectionLog(node, "connection log after \(away)")
      XCTAssertTrue(isBack, "After \(away) the machines did not come back.")
      if isBack { try await check(away) }
    }
  }

  private func attachConnectionLog(_ node: ScratchNode, _ name: String) async throws {
    openLink("debug/connection-log")
    try await Task.sleep(for: .seconds(2))
    // Only for whoever reads the results: the test does not depend on it.
    let text: String
    do { text = try await node.connectionLog() } catch { text = "Not read: \(error)" }
    let log = XCTAttachment(string: text)
    log.name = name
    log.lifetime = .keepAlways
    add(log)
  }

  /// Ends the test when the element has not become so in time.
  func waitUntil(
    _ element: XCUIElement, _ problem: String, within limit: TimeInterval = 20,
    _ condition: @escaping (XCUIElement) -> Bool
  ) throws {
    let deadline = Date.now.addingTimeInterval(limit)
    while !condition(element) {
      if Date.now > deadline {
        screenshot("failure")
        throw Missing(errorDescription: "\(element) \(problem).")
      }
      RunLoop.current.run(until: .now.addingTimeInterval(0.2))
    }
  }

  /// Lets animations and what they lead to end.
  func settle(_ seconds: TimeInterval) {
    RunLoop.current.run(until: .now.addingTimeInterval(seconds))
  }

  /// Sends what the composer holds, and waits until it is empty or has left with its screen.
  func tapSend(within limit: TimeInterval = 20) throws {
    // The first of them: a new task's screen gives way to its chat, which has a composer too.
    let field = app.textViews["composer.text"].firstMatch
    let button = app.buttons["composer.send"].firstMatch
    try waitUntil(button, "is not enabled", within: limit) { $0.exists && $0.isEnabled }
    let frame = button.frame
    button.tap()
    // Typed text hides the simulator's keyboard, and the next touch brings it back: the button may
    // move out from under that touch.
    var mayHaveMissed = true
    try waitUntil(field, "still holds the message") {
      // Snapshots, because either may leave between two questions.
      guard let held = try? $0.snapshot() else { return true }
      let text = held.value as? String ?? ""
      if text.isEmpty || text == held.placeholderValue { return true }
      if mayHaveMissed, let now = try? button.snapshot(), now.isEnabled, now.frame != frame {
        mayHaveMissed = false
        button.tap()
      }
      return false
    }
  }

  /// An empty field answers with its placeholder.
  func text(of field: XCUIElement) -> String {
    let value = field.value as? String ?? ""
    return value == field.placeholderValue ? "" : value
  }

  /// A task opens on the node's default model, whose agent the scratch node does not have.
  func chooseAgentOfTheNode() throws {
    let pill = app.buttons["composer.model"]
    try waitUntil(pill, "is not enabled", within: 40) { $0.exists && $0.isEnabled }
    pill.tap()
    let tab = app.buttons.matching(identifier: "composer.models.tab")
      .matching(NSPredicate(format: "label CONTAINS 'Cursor'")).firstMatch
    try require(tab, "The picker does not offer the node's agent.")
    tab.tap()
    let row = app.buttons.matching(identifier: "composer.models.row")
      .matching(NSPredicate(format: "label CONTAINS 'GPT-5.4'")).firstMatch
    try require(row, "The picker does not list the model.")
    row.tap()
    try waitUntil(pill, "does not show the model") { $0.label.contains("GPT-5.4") }
    // The picker stays open while the model has a dial.
    if row.exists { tapTitle() }
    XCTAssertTrue(row.waitForNonExistence(timeout: 10), "The picker stayed open.")
  }

  /// Closes a popover: the title behind it takes the touch.
  func tapTitle() {
    app.navigationBars.staticTexts.firstMatch.tap()
  }

  /// A text no other test has sent.
  func unique(_ text: String) -> String { "\(text) \(UUID().uuidString.prefix(6))" }

  func screenshot(_ name: String) {
    let attachment = XCTAttachment(screenshot: app.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  /// Whether anything in the element is as blue as the system's tint, which Ryco never shows.
  func showsBlue(_ element: XCUIElement) throws -> Bool {
    try hasPixel(element) { red, _, blue in blue - red > 120 }
  }

  /// Whether some of it is near white, as its text is in the dark appearance.
  func showsWhite(_ element: XCUIElement) throws -> Bool {
    try hasPixel(element) { min($0, $1, $2) > 200 }
  }

  func hasPixel(
    _ element: XCUIElement, where matches: (_ red: Int, _ green: Int, _ blue: Int) -> Bool
  ) throws -> Bool {
    let image = try XCTUnwrap(element.screenshot().image.cgImage)
    var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
    let context = try XCTUnwrap(
      CGContext(
        data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8,
        bytesPerRow: image.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return stride(from: 0, to: pixels.count, by: 4).contains {
      matches(Int(pixels[$0]), Int(pixels[$0 + 1]), Int(pixels[$0 + 2]))
    }
  }

  /// The same screen in both appearances; leaves the simulator light.
  func screenshotInBothAppearances(_ name: String) {
    for appearance in [Appearance.dark, .light] {
      setAppearance(appearance)
      screenshot("\(name) \(appearance)")
    }
  }

  enum Appearance: String { case dark, light }

  /// Asked of the runner: what `XCUIDevice` sets does not always reach the app.
  func setAppearance(_ appearance: Appearance) {
    guard
      let control = ProcessInfo.processInfo.environment["RYCO_E2E_CONTROL_URL"]
        .flatMap(URL.init(string:))
    else {
      XCUIDevice.shared.appearance = appearance == .dark ? .dark : .light
      return
    }
    var request = URLRequest(url: control.appending(path: "appearance"))
    request.httpMethod = "POST"
    request.httpBody = Data(appearance.rawValue.utf8)
    let answered = expectation(description: "The simulator is \(appearance).")
    URLSession.shared.dataTask(with: request) { _, response, _ in
      if (response as? HTTPURLResponse)?.statusCode == 200 { answered.fulfill() }
    }.resume()
    wait(for: [answered], timeout: 30)
    // The change fades in.
    Thread.sleep(forTimeInterval: 1)
  }
}
