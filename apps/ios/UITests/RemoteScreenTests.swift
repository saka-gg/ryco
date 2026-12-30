import XCTest

/// The two screens that show what an agent sees on its machine: a simulator and the browser.
@MainActor final class RemoteScreenTests: UITestCase {
  private var stage: XCUIElement { app.descendants(matching: .any)["device.screen"].firstMatch }
  private var page: XCUIElement { app.descendants(matching: .any)["browser.page"].firstMatch }
  private var cover: XCUIElement { app.descendants(matching: .any)["remote.cover"].firstMatch }

  /// Has the focus while the keyboard is up; what is typed goes to the remote screen.
  private var keys: XCUIElement { app.descendants(matching: .any)["remote.keys"].firstMatch }

  func testStartsWatchesAndDrivesASimulator() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Try it in a simulator", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try chooseFromMenu("Simulators")
    try startDevice("Demo iPhone")
    screenshotInBothAppearances("devices attached")

    app.buttons["devices.open"].firstMatch.tap()
    try waitForPicture(stage)
    screenshotInBothAppearances("device live")

    stage.tap()
    try await expect(node, "devices", "\"kind\":\"touch\"")
    stage.swipeUp()
    app.buttons["device.home"].tap()
    try await expect(node, "devices", "\"button\":\"home\"")

    app.buttons["device.keyboard"].tap()
    try require(app.buttons["remote.done"], "The keyboard's bar did not appear.")
    keys.typeText("latte\n")
    screenshotInBothAppearances("device typing")
    try await expect(node, "devices", "\"text\":\"e\"")
    app.buttons["remote.done"].tap()
    try waitUntil(app.buttons["remote.done"], "is still there") { !$0.exists }

    stage.pinch(withScale: 2.5, velocity: 2)
    let fit = app.buttons["device.fit"].firstMatch
    try require(fit, "Zooming offered no way back.")
    screenshot("device zoomed")
    fit.tap()
    try waitUntil(fit, "is still there") { !$0.exists }

    app.buttons["device.rotate"].tap()
    try await expect(node, "devices", "setOrientation")
    try waitUntil(stage, "did not turn") { $0.frame.width > $0.frame.height }
    screenshot("device turned")
    app.buttons["device.rotate"].tap()

    // Nothing is streamed once the screen is left, and the chat keeps a way back.
    app.buttons["Close"].firstMatch.tap()
    try await expect(node, "devices", "detachStream")
    let pill = app.buttons["device.pill"].firstMatch
    try require(pill, "The chat does not show its device.")
    screenshotInBothAppearances("device pill")
    pill.tap()
    try waitForPicture(stage)
  }

  func testSaysWhyThereIsNoPicture() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Gone and back", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try chooseFromMenu("Simulators")
    try startDevice("Demo iPad")
    app.buttons["devices.open"].firstMatch.tap()
    try waitForPicture(stage)

    try await node.setOnline(false)
    let online = { @MainActor in try await node.setOnline(true) }
    do {
      try require(cover, "Nothing says that the machine is gone.", within: 40)
      try waitUntil(cover, "is not about the machine", within: 60) { _ in
        self.app.staticTexts["This machine is offline"].exists
      }
      screenshotInBothAppearances("device offline")
    } catch {
      try await online()
      throw error
    }
    try await online()
    // The simulators end with their server; the way to another one is right there.
    let choose = app.buttons["Choose a device"].firstMatch
    try require(choose, "There is no way to another device.", within: 90)
    screenshotInBothAppearances("device none")
    choose.tap()
    try require(app.buttons["devices.refresh"], "The list did not open.")
  }

  func testPreviewsAPageOfTheAgentsServer() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Build the café's page", "[serve]")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    try chooseFromMenu("Servers")
    let server = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'servers.open.'")
    ).firstMatch
    try require(server, "The agent's server is not listed.", within: 30)
    screenshotInBothAppearances("servers")

    server.tap()
    try waitForPicture(page, within: 90)
    try await expect(node, "page", "\"kind\":\"open\"")
    screenshotInBothAppearances("browser page")

    // The field under the page's heading.
    page.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: page.frame.width / 2, dy: 145)).tap()
    app.buttons["browser.keyboard"].tap()
    try require(app.buttons["remote.done"], "The keyboard's bar did not appear.")
    keys.typeText("Ada")
    screenshotInBothAppearances("browser typing")
    keys.typeText("\n")
    try await expect(node, "page", "\"name\":\"Ada\"")
    app.buttons["remote.done"].tap()

    // The page's own question, which says whose it is.
    page.coordinate(withNormalizedOffset: .zero)
      .withOffset(CGVector(dx: page.frame.width / 2, dy: 328)).tap()
    let alert = app.alerts.firstMatch
    try require(alert, "The page's question did not show.")
    XCTAssertTrue(alert.label.hasPrefix("localhost:"), alert.label)
    screenshotInBothAppearances("browser question")
    alert.buttons["OK"].tap()
    try await expect(node, "page", "\"answer\":true")

    page.swipeUp()
    try await expect(node, "page", "\"kind\":\"scroll\"")
    screenshot("browser scrolled")

    let address = app.textFields["browser.address"]
    address.tap()
    address.typeText(XCUIKeyboardKey.delete.rawValue + "not a page\n")
    try require(
      app.descendants(matching: .any)["browser.address.error"].firstMatch,
      "A wrong address says nothing.")
    screenshot("browser wrong address")
  }

  func testLargestText() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Large text", "[serve]")
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    app.launchArguments += [
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    relaunch()
    try open(chat: chat)
    try chooseFromMenu("Servers")
    try require(
      app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'servers.open.'")).firstMatch,
      "The agent's server is not listed.", within: 30)
    screenshot("servers largest text")
    app.buttons["Close"].firstMatch.tap()
    try chooseFromMenu("Simulators")
    try startDevice("Demo iPhone")
    screenshot("devices largest text")
    app.buttons["devices.open"].firstMatch.tap()
    try waitForPicture(stage)
    screenshot("device largest text")
    app.buttons["device.keyboard"].tap()
    try require(app.buttons["remote.done"], "The keyboard's bar did not appear.")
    screenshot("device typing largest text")
  }

  // MARK: Steps

  private func chooseFromMenu(_ title: String) throws {
    let menu = app.buttons["thread.menu"].firstMatch
    try require(menu, "The menu is missing.")
    menu.tap()
    let item = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
    // It may come under More.
    if !item.waitForExistence(timeout: 3) { app.buttons["More"].firstMatch.tap() }
    try require(item, "\(title) is not in the menu.")
    if title == "Simulators" { screenshot("chat menu") }
    item.tap()
  }

  private func startDevice(_ name: String) throws {
    let row = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'devices.row.' AND label BEGINSWITH %@", name)
    ).firstMatch
    try require(row, "\(name) is not listed.", within: 30)
    screenshotInBothAppearances("devices list")
    row.tap()
    try require(app.buttons["devices.open"].firstMatch, "\(name) did not start.", within: 30)
  }

  private func waitForPicture(_ screen: XCUIElement, within limit: TimeInterval = 40) throws {
    try require(screen, "The remote screen did not open.")
    try waitUntil(cover, "still covers the picture", within: limit) { !$0.exists }
  }

  private func expect(_ node: ScratchNode, _ record: String, _ text: String) async throws {
    let deadline = Date.now.addingTimeInterval(15)
    var last = ""
    while Date.now < deadline {
      last = try await node.record(of: record)
      if last.contains(text) { return }
      try await Task.sleep(for: .milliseconds(300))
    }
    screenshot("failure")
    throw Missing(errorDescription: "The \(record) never got \(text): \(last.suffix(600))")
  }
}
