import XCTest

/// Tests against the node whose project is on a forge: `scripts/scratchForge.ts`.
@MainActor class ForgeTestCase: UITestCase {
  private(set) var node: ScratchNode!

  override func setUp() async throws {
    node = try ScratchNode()
  }

  override func tearDown() async throws {
    // Whatever a test had go wrong is over with it.
    for what in [
      "resolve", "rerun", "issues", "pulls", "fetch", "diff", "viewed", "review",
    ] {
      try? await node?.setForge(what, nil)
    }
  }

  /// The app as a new install, paired with the node.
  func launchPaired() async throws {
    launchFresh(pairingLink: try await node.forgeNodePairingLink())
    try require(app.tabBars.firstMatch, "The app did not start.", within: 60)
  }

  /// Every test shares the node: it comes back at the end of this one.
  func setForgeOnline(_ isOnline: Bool) async throws {
    if !isOnline { addTeardownBlock { [node] in try? await node?.setForgeOnline(true) } }
    try await node.setForgeOnline(isOnline)
  }

  func openList() async throws {
    try await launchPaired()
    app.tabBars.buttons["Pull requests"].tap()
    try require(row(51), "The list never showed the pull requests.", within: 90)
  }

  func open(_ number: Int) throws {
    try reach(row(number))
    row(number).tap()
    try require(app.staticTexts["pullrequest.title"], "#\(number) did not open.", within: 60)
    try waitUntil(element("pullrequest.review"), "does not say what may be done", within: 60) {
      $0.exists
    }
  }

  /// Scrolls until the element can be touched: clear of the bars.
  func reach(_ element: XCUIElement) throws {
    let end = Date.now.addingTimeInterval(120)
    let window = app.windows.firstMatch
    // One that does not exist may be on either side: look below first, then above.
    var tries = 0
    // Half as far each time it turns back, or a tall row at a large text is passed again and again.
    var step = 0.15
    var wentUp: Bool?
    while Date.now < end {
      let top = app.navigationBars.firstMatch.frame.maxY
      let bar = app.buttons["pullrequest.approve"]
      let bottom =
        bar.exists ? bar.frame.minY : window.frame.maxY - 100
      // A row taller than the screen cannot be clear of the bars, but its middle can, where it is
      // tapped.
      let frame = element.exists ? element.frame : .zero
      let start = frame.height < bottom - top ? frame.minY : frame.midY
      if element.exists, element.isHittable, start >= top,
        frame.midY <= bottom, frame.minY + 40 <= bottom
      {
        return
      }
      let isKnown = element.exists && !frame.isEmpty
      // Down first, then all the way up, and round again: it may have moved meanwhile.
      let goesUp = isKnown ? start < top : tries % 42 >= 14
      if !isKnown { (step, wentUp) = (0.15, nil) }
      tries += 1
      if isKnown, let wentUp, wentUp != goesUp { step = max(step / 2, 0.04) }
      wentUp = goesUp
      let away = goesUp ? -step : step
      let from = window.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.5 + away))
      let to = window.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.5 - away))
      from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .default, thenHoldForDuration: 0.1)
    }
    screenshot("failure")
    throw Missing(errorDescription: "\(element) cannot be reached.")
  }

  func element(_ identifier: String) -> XCUIElement {
    app.descendants(matching: .any)[identifier].firstMatch
  }

  var anyRow: XCUIElement {
    app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'pullrequests.row.'")).firstMatch
  }

  func row(_ number: Int) -> XCUIElement { app.buttons["pullrequests.row.\(number)"] }

  /// A comment: UIKit text inside its row.
  func said(_ text: String) -> XCUIElement { replies(containing: text).firstMatch }
  func shows(_ text: String) -> Bool { said(text).exists }
}
