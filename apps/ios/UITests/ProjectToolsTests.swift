import XCTest

/// A project's tools, reached from a chat: its scripts on a real terminal.
@MainActor final class ProjectToolsTests: UITestCase {
  private func openTool(_ title: String, of chat: String) throws {
    try open(chat: chat)
    let menu = app.buttons["thread.menu"].firstMatch
    try require(menu, "The menu is missing.")
    menu.tap()
    let item = app.buttons[title].firstMatch
    try require(item, "The menu does not offer \(title).")
    item.tap()
  }

  func testRunsAScriptAndStopsAnother() async throws {
    let node = try ScratchNode()
    let chat = try await node.startChat("Scripts", "Say hello")
    launchFresh(pairingLink: try await node.pairingLink())
    try openTool("Run script", of: chat)

    let check = app.buttons["scripts.script.Check"]
    try require(check, "The project's scripts are missing.")
    screenshotInBothAppearances("scripts")
    try waitUntil(check, "cannot be run") { $0.isEnabled }
    check.tap()
    let status = app.staticTexts["scripts.output.status"]
    try require(status, "Running a script opened nothing.")
    try require(line("all good"), "The script printed nothing.")
    try waitUntil(status, "does not say that it ended") { $0.label.hasPrefix("Finished") }
    screenshotInBothAppearances("script output")
    app.buttons["scripts.output.close"].tap()
    try waitUntil(status, "is still there") { !$0.exists }

    app.buttons["scripts.script.Serve"].tap()
    try require(line("listening on port 4000"), "The server printed nothing.")
    screenshot("script running")
    app.buttons["scripts.output.stop"].tap()
    try waitUntil(status, "does not say that it stopped") { $0.label.hasPrefix("Finished") }
    app.buttons["Close"].firstMatch.tap()

    let run = app.buttons["scripts.run.Serve"]
    try require(run, "The run is not listed.")
    let field = app.textFields["scripts.command"]
    field.tap()
    field.typeText("echo typed here")
    app.buttons["scripts.command.run"].tap()
    try require(line("typed here"), "The typed command printed nothing.")
    app.buttons["Close"].firstMatch.tap()
    screenshot("scripts with runs")
  }

  private func line(_ text: String) -> XCUIElement {
    app.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch
  }
}
