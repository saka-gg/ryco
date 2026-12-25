import XCTest

/// The title pill, the menu and what they do on a real node.
@MainActor final class ThreadHeaderTests: UITestCase {
  func testShowsWhereTheChatWorks() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Details", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let pill = app.buttons["thread.title"].firstMatch
    try require(pill, "The title is missing.")
    pill.tap()
    try require(app.buttons["Files"], "The details did not open.")
    screenshotInBothAppearances("thread details")
    app.buttons["Files"].tap()
    try require(app.navigationBars["Files"], "Files led nowhere.")
  }

  func testRenamesAndArchives() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Old name", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let menu = app.buttons["thread.menu"].firstMatch
    try require(menu, "The menu is missing.")
    menu.tap()
    try require(app.buttons["Rename…"], "The menu did not open.")
    screenshotInBothAppearances("thread menu")
    app.buttons["Rename…"].tap()
    let field = app.textFields["thread.rename.field"]
    try require(field, "Renaming asked nothing.")
    XCTAssertFalse(app.buttons["thread.rename.save"].isEnabled)
    screenshot("thread rename")
    field.typeText(" and new")
    app.buttons["thread.rename.save"].tap()
    try require(app.navigationBars["Old name and new"], "The name did not change.")

    menu.tap()
    app.buttons["Archive"].tap()
    try require(app.tabBars.firstMatch, "Archiving did not go back to the list.")
  }

  func testDeletesAChat() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("To delete", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try open(chat: chat)
    let menu = app.buttons["thread.menu"].firstMatch
    try require(menu, "The menu is missing.")
    menu.tap()
    app.buttons["More"].tap()
    let delete = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Delete'")).firstMatch
    try require(delete, "Delete is missing.")
    screenshot("thread menu more")
    delete.tap()
    try require(app.alerts.firstMatch, "Deleting asked nothing.")
    screenshot("thread delete")
    app.alerts.buttons["Delete"].tap()
    try require(app.tabBars.firstMatch, "Deleting did not go back to the list.")
  }

  /// A finger gets 44 pt, also from the floating controls that are drawn lower.
  func testFloatingControlsTakeAWholeFinger() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Fingers", "[long 40]")
    launchFresh(pairingLink: try await node.pairingLink())
    let machines = app.buttons["chats.machines"].firstMatch
    try require(machines, "The machine picker is missing.", within: 30)
    let manage = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Manage'")).firstMatch
    try tapEdges(of: machines, opens: manage)

    try open(chat: chat)
    let pill = app.buttons["thread.title"].firstMatch
    try require(pill, "The title is missing.")
    try tapEdges(of: pill, opens: app.buttons["Files"])

    try tapsBesideTheComposersButtons()

    let bubble = app.buttons["composer.bubble"].firstMatch
    app.swipeDown()
    try waitUntil(bubble, "did not appear") { $0.exists && $0.isHittable }
    tap(bubble, -21)
    try require(app.keyboards.firstMatch, "The tap at the edge of the bubble missed.")
  }

  /// The clip, the model and the dots stand close together, and none takes the others' touches.
  private func tapsBesideTheComposersButtons() throws {
    let model = app.buttons["composer.model"]
    try waitUntil(model, "is not enabled", within: 40) { $0.exists && $0.isEnabled }
    let files = app.buttons["Choose Files"]
    let models = app.buttons.matching(identifier: "composer.models.tab").firstMatch
    // Its last point, which the model's area once covered.
    let clip = app.buttons["composer.attach"]
    for (button, edge, inward, content) in [(clip, 1.0, -1.0, files), (model, 0, 1, models)] {
      button.coordinate(withNormalizedOffset: CGVector(dx: edge, dy: 0.5))
        .withOffset(CGVector(dx: inward, dy: 0)).tap()
      try require(content, "The tap at the edge went to another button.", within: 10)
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
      XCTAssertTrue(content.waitForNonExistence(timeout: 10), "It stayed open.")
    }
  }

  private func tapEdges(of button: XCUIElement, opens content: XCUIElement) throws {
    for edge in [-21.0, 21.0] {
      tap(button, edge)
      try require(content, "The tap \(edge) pt from the middle missed.", within: 10)
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7)).tap()
      XCTAssertTrue(content.waitForNonExistence(timeout: 10), "It stayed open.")
    }
  }

  private func tap(_ button: XCUIElement, _ fromMiddle: Double) {
    button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      .withOffset(CGVector(dx: 0, dy: fromMiddle)).tap()
  }
}
