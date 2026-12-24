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
}
