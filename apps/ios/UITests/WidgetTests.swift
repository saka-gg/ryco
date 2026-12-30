import XCTest

/// The Live Activity and the widgets where a person sees them: the system's screens. Those speak
/// the simulator's language, and so do the cards, so nothing here looks for their words; chats are
/// found by their titles. The widgets go with the app, which `e2e.ts` removes before every run.
final class WidgetTests: UITestCase {
  private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

  override func tearDown() async throws {
    await MainActor.run {
      XCUIDevice.shared.press(.home)
      XCUIDevice.shared.appearance = .light
    }
    try await super.tearDown()
  }

  func testTheCardShowsWhatRunsAndOpensIt() async throws {
    let node = try ScratchNode()
    try await startCard(node)
    screenshotInBothAppearances("widgets settings")

    XCUIDevice.shared.press(.home)
    try requireSystem(
      springboard.staticTexts.matching(NSPredicate(format: "label IN {'Answer', 'Antworten'}"))
        .firstMatch, "The Dynamic Island does not say that a chat waits.")
    settle(1)
    screenshotOfScreen("island compact")
    island.press(forDuration: 1.5)
    try requireSystem(
      shown("Which database?"), "The Dynamic Island does not name the chat that waits.")
    settle(2)
    screenshotOfScreen("island expanded")
    // The app was only left: this is the warm start.
    shown("Which database?").tap()
    try requireChat("Which database?")

    for appearance in [XCUIDevice.Appearance.dark, .light] {
      XCUIDevice.shared.appearance = appearance
      XCUIDevice.shared.press(.home)
      showLockScreen()
      try requireSystem(shown("Which database?"), "The Lock Screen has no card.")
      screenshotOfScreen("lock screen \(appearance == .dark ? "dark" : "light")")
      hideLockScreen()
    }

    // Each row opens its own chat, also when the app has to start for it.
    app.terminate()
    showLockScreen()
    try requireSystem(shown("Which database?"), "The card went with the app.")
    // Which chat is the second row depends on what the tests before this one left on the machine.
    let row = springboard.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS ', Demo project' AND NOT label CONTAINS 'Which database?'")
    ).firstMatch
    guard row.exists, let other = row.label.components(separatedBy: ", Demo project").first else {
      return XCTFail("The card has one row.")
    }
    row.tap()
    try requireChat(other)
  }

  func testTheWidgetsOpenTheirChatsAndGoWithTheWorkspace() async throws {
    let node = try ScratchNode()
    try await changeCore(of: node, with: Self.limits)
    try await startCard(node, asks: "Which color?")
    XCUIDevice.shared.press(.home)
    settle(2)
    // Kind and size, as the gallery's pages follow each other.
    for (kind, page) in [(0, 1), (1, 1), (0, 0), (1, 0)] { try addWidget(kind: kind, page: page) }
    app.activate()
    settle(6)
    XCUIDevice.shared.press(.home)
    settle(3)
    for (appearance, name) in [(XCUIDevice.Appearance.dark, "dark"), (.light, "light")] {
      XCUIDevice.shared.appearance = appearance
      settle(3)
      screenshotOfScreen("home screen \(name)")
    }
    try requireSystem(shown("Which color?"), "The tasks widget names no chat.")
    try requireSystem(shown("64"), "The limits widget shows no limit.")
    app.terminate()
    shown("Which color?").tap()
    try requireChat("Which color?")

    openLink("connections?environmentId=\(node.environmentID)")
    let forget = app.buttons["machine.forget"]
    try require(forget, "The machine's page did not open.")
    app.swipeUp()
    forget.tap()
    let question = app.alerts.firstMatch
    try require(question, "Forgetting did not ask.")
    // The Home Screen started the app, so it speaks the simulator's language.
    question.buttons.matching(NSPredicate(format: "NOT label IN {'Cancel', 'Abbrechen'}"))
      .firstMatch.tap()
    try require(app.buttons["access.add-machine"], "The workspace did not lock.", within: 40)
    XCUIDevice.shared.press(.home)
    settle(4)
    screenshotOfScreen("home screen locked")
    XCTAssertFalse(shown("Which color?").exists, "A widget still names a chat.")
    showLockScreen()
    screenshotOfScreen("lock screen locked")
    XCTAssertFalse(shown("Which color?").exists, "The card outlived the workspace.")
    hideLockScreen()
  }

  /// iOS takes the colors away in its clear and tinted looks. The simulator is shared: the default
  /// look comes back.
  func testTheWidgetsWithoutColors() async throws {
    let node = try ScratchNode()
    try await changeCore(of: node, with: Self.limits)
    try await startCard(node, asks: "Which font?")
    XCUIDevice.shared.press(.home)
    settle(4)
    if !shown("Which font?").exists {
      for kind in 0...1 { try addWidget(kind: kind, page: 1) }
      app.activate()
      settle(6)
      XCUIDevice.shared.press(.home)
      settle(3)
    }
    try openEditMenu()
    let customize = button(["Customize", "Anpassen"])
    try requireSystem(customize, "The menu does not customize.")
    customize.tap()
    settle(2)
    defer {
      button(["Default", "Standard"]).tap()
      XCUIDevice.shared.press(.home)
      settle(2)
    }
    for (name, labels) in [
      ("clear", ["Clear", "Transparent"]), ("tinted", ["Tinted", "Eingefärbt"]),
    ] {
      let look = button(labels)
      try requireSystem(look, "There is no \(name) look.")
      look.tap()
      settle(3)
      screenshotOfScreen("home screen \(name)")
    }
  }

  /// Two chats, one that waits and one that works, and the card switched on in the settings.
  private func startCard(_ node: ScratchNode, asks: String = "Which database?") async throws {
    _ = try await node.start("Migrate the queue", agent: .works)
    _ = try await node.start(asks, agent: .asks)
    launchFresh(pairingLink: try await node.pairingLink())
    try require(chatRow(titled: asks), "The chats never came.", within: 60)
    openLink("settings/notifications")
    let card = app.switches["settings.live-activity"].firstMatch
    try require(card, "The settings have no Live Activity.")
    let knob = card.switches.firstMatch
    knob.exists ? knob.tap() : card.tap()
    try waitUntil(card, "did not turn on") { $0.value as? String == "1" }
    settle(3)
  }

  /// Anything of the system's that says so.
  private func shown(_ text: String) -> XCUIElement {
    springboard.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
  }

  private func requireChat(_ title: String) throws {
    let pill = app.buttons["thread.title"].firstMatch
    try require(pill, "No chat opened.", within: 60)
    try require(app.navigationBars[title].firstMatch, "“\(pill.label)” opened, not “\(title)”.")
  }

  private var island: XCUICoordinate {
    springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
      .withOffset(CGVector(dx: 0, dy: 32))
  }

  /// Notification Center is the Lock Screen, without locking the simulator.
  private func showLockScreen() {
    let top = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.005))
    top.press(
      forDuration: 0.1,
      thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.9)))
    settle(2)
  }

  private func hideLockScreen() {
    XCUIDevice.shared.press(.home)
    settle(1)
  }

  /// By its place: the button's words are the system's.
  private func addWidget(kind: Int, page: Int) throws {
    // Small, medium and large; those of the Lock Screen are not offered here.
    let pagesOfAKind = 3
    try openEditMenu()
    let add = button(["Add Widget", "Widget hinzufügen"])
    try requireSystem(add, "The menu offers no widgets.")
    add.tap()
    let search = springboard.searchFields.firstMatch
    try requireSystem(search, "The gallery did not open.")
    search.tap()
    search.typeText("Ryco Native")
    settle(2)
    let result = springboard.cells.matching(
      NSPredicate(format: "label CONTAINS 'Ryco Native'")
    ).firstMatch
    try requireSystem(result, "The gallery does not list the app.")
    result.tap()
    settle(2)
    for _ in 0..<(kind * pagesOfAKind + page) {
      springboard.swipeLeft()
      settle(1)
    }
    screenshotOfScreen("gallery \(kind) \(page)")
    let place = springboard.buttons.matching(
      NSPredicate(format: "label CONTAINS 'Add Widget' OR label CONTAINS 'Widget hinzufügen'")
    ).firstMatch
    try requireSystem(place, "The widget cannot be added.")
    place.tap()
    settle(2)
    XCUIDevice.shared.press(.home)
    settle(2)
  }

  private func openEditMenu() throws {
    springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72)).press(forDuration: 2)
    let edit = button(["Edit", "Bearbeiten"])
    // On a widget the press opens its menu first.
    let fromWidget = button(["Edit Home Screen", "Home-Bildschirm bearbeiten"])
    if fromWidget.waitForExistence(timeout: 3) { fromWidget.tap() }
    try requireSystem(edit, "The Home Screen is not edited.")
    edit.tap()
  }

  private func button(_ labels: [String]) -> XCUIElement {
    springboard.buttons.matching(NSPredicate(format: "label IN %@", labels)).firstMatch
  }

  private func requireSystem(_ element: XCUIElement, _ message: String) throws {
    if element.waitForExistence(timeout: 20) { return }
    screenshotOfScreen("failure")
    let tree = XCTAttachment(string: springboard.debugDescription)
    tree.name = "failure tree"
    tree.lifetime = .keepAlways
    add(tree)
    throw Missing(errorDescription: message)
  }

  private func screenshotOfScreen(_ name: String) {
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  /// The scratch node's agent has no subscription, so the limits come from here.
  private static let limits = """
    (() => {
      const host = globalThis.__rycoHost;
      const { callService } = host;
      const rows = (session, weekly) => ({ rows: [
        { label: "5h", kind: "session", remaining: session, resetsAt: null },
        { label: "Weekly", kind: "weekly", remaining: weekly, resetsAt: null },
      ] });
      const provider = (id, name, limits) =>
        ({ provider: id, name, fresh: true, pooled: limits, accounts: limits });
      host.callService = (id, name, payload) => {
        const call = name === "widgets.writeTimeline" ? JSON.parse(payload) : {};
        if (call.kind !== "subscription-usage") return callService(id, name, payload);
        const at = Date.now();
        const content = { url: "usage?tab=limits", observedAt: at, providers: [
          provider("claude", "Claude", rows(64, 8)), provider("codex", "Codex", rows(22, 70)),
        ] };
        const timeline = JSON.stringify({ v: 1, entries: [{ at, content }] });
        callService(id, name, JSON.stringify({ kind: call.kind, timeline }));
      };
    })();
    """
}
