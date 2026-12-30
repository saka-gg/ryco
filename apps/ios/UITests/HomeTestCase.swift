import XCTest

/// Tests of the Chats tab on one of the days of `scripts/busyDay.ts`.
@MainActor class HomeTestCase: UITestCase {
  func launch(
    _ scene: ScratchNode.Scene, on node: ScratchNode, machines: Int, largestText: Bool = false
  ) async throws {
    let links = try await node.startScene(scene)
    XCTAssertEqual(links.count, machines)
    let control = app.buttons["chats.machines"]
    for (index, link) in links.enumerated() {
      if index == 0 {
        launchFresh(pairingLink: link)
      } else {
        app.launchEnvironment["RYCO_PAIRING_URL"] = link
        relaunch()
        app.launchEnvironment = [:]
      }
      try waitUntil(control, "does not count machine \(index + 1)", within: 60) {
        $0.exists && $0.label.contains(index == 0 ? "MacBook M5" : "\(index + 1) machines")
          && $0.label.localizedCaseInsensitiveContains("online")
      }
    }
    if largestText {
      app.launchArguments += [
        "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
      ]
      relaunch()
      try require(control, "The list did not come back.", within: 30)
    }
    if scene != .empty {
      let anyRow = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'chats.row.'"))
      try require(anyRow.firstMatch, "The chats did not arrive.", within: 30)
    }
    // The texts of what waits come after the list.
    try await Task.sleep(for: .seconds(3))
  }

  /// A group's row, by the group's name.
  func groupRow(_ title: String) -> XCUIElement {
    app.buttons.matching(
      NSPredicate(format: "\(Self.isGroup) AND label BEGINSWITH %@", "Group \(title)")
    ).firstMatch
  }

  /// The row's middle may be its button.
  func tapTitle(of group: XCUIElement) {
    group.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0)).withOffset(
      CGVector(dx: 0, dy: 20)
    ).tap()
  }

  private static let isGroup =
    "(identifier BEGINSWITH 'chats.group:' OR identifier BEGINSWITH 'chats.found:')"

  /// The chats and groups on the screen from above, by what VoiceOver says of them.
  var titles: [String] { titles(where: "identifier BEGINSWITH 'chats.row.' OR \(Self.isGroup)") }

  /// Without the groups.
  var chatTitles: [String] { titles(where: "identifier BEGINSWITH 'chats.row.'") }

  private func titles(where condition: String) -> [String] {
    let rows = app.buttons.matching(NSPredicate(format: condition))
    return rows.allElementsBoundByIndex.compactMap { try? $0.snapshot() }
      .sorted { $0.frame.minY < $1.frame.minY }.map(\.label)
  }

  func requireOrder(_ wanted: [String]) throws {
    try waitUntil(app, "does not list the chats in their order") { _ in
      zip(self.titles, wanted).allSatisfy { $0.hasPrefix($1) } && self.titles.count >= wanted.count
    }
  }

  func count(of chip: String) -> Int? {
    self.chip(chip).label.split(whereSeparator: { !$0.isNumber }).first.flatMap { Int($0) }
  }

  /// Prints where things are, to compare with the design.
  func measure(_ name: String) {
    guard let screen = try? app.snapshot() else { return }
    func walk(_ element: any XCUIElementSnapshot) {
      let id = element.identifier
      if ["chats.", "machines.", "panel.", "chips"].contains(where: id.hasPrefix)
        || [.button, .staticText].contains(element.elementType), element.frame.height > 0
      {
        let frame = element.frame
        print(
          "MEASURE \(name)|\(id)|\(element.label.prefix(40))|\(frame.minX)|\(frame.minY)|\(frame.width)|\(frame.height)"
        )
      }
      element.children.forEach(walk)
    }
    walk(screen)
  }
}
