import XCTest

/// The app's own settings: what they change, and that it holds.
@MainActor final class SettingsTests: UITestCase {
  func testListsEveryPageAndOpensThem() async throws {
    try await launch()
    for row in ["account", "machines", "appearance", "notifications", "storage", "about"] {
      try require(row, "The list misses \(row).")
    }
    screenshotInBothAppearances("settings")
    app.swipeUp()
    screenshotInBothAppearances("settings end")

    for (row, title) in [
      ("inbox", "Chats"), ("provider-accounts", "Provider accounts"),
      ("workspace", "New task defaults"), ("about", "About"), ("diagnostics", "Diagnostics"),
    ] {
      try openPage(row, titled: title)
      screenshotInBothAppearances("settings \(row)")
      goBack()
    }
  }

  func testChoosesTheThemeAndKeepsIt() async throws {
    XCUIDevice.shared.appearance = .light
    try await launch()
    try openPage("appearance", titled: "Appearance")
    screenshotInBothAppearances("settings appearance")

    XCUIDevice.shared.appearance = .light
    let dark = control("theme.dark")
    let page = app.scrollViews["settings.page.appearance"]
    XCTAssertFalse(try isDark(page), "The app is not as light as the phone.")
    dark.tap()
    try await eventually("The app did not turn dark.") { try self.isDark(page) }
    XCTAssertTrue(dark.isSelected)
    // A sheet has the window's theme as well.
    try reach(control("voice"))
    control("voice").tap()
    let voices = app.scrollViews["settings.page.voices"]
    try require(voices, "The voices did not open.")
    XCTAssertTrue(try isDark(voices), "The sheet is not dark.")
    screenshot("settings voices dark")
    app.buttons["shell.close"].tap()

    relaunch()
    try require(app.tabBars.firstMatch, "The app did not start again.", within: 30)
    XCTAssertTrue(try isDark(app.windows.firstMatch), "The theme did not survive the relaunch.")
    screenshot("dark after the relaunch")
    app.tabBars.buttons["Settings"].tap()
    try openPage("appearance", titled: "Appearance")
    control("theme.system").tap()
    try await eventually("The app did not follow the phone again.") { try !self.isDark(page) }
  }

  func testChangesTheTextSizeAndTheIcon() async throws {
    try await launch()
    try openPage("appearance", titled: "Appearance")
    let larger = app.buttons["Increase base font size"]
    try reach(larger)
    let title = app.staticTexts["16pt"].firstMatch
    try require(title, "The size is not the default.")
    larger.tap()
    larger.tap()
    try require(app.staticTexts["18pt"].firstMatch, "The size did not change.")
    screenshot("settings appearance larger text")

    let icon = control("app-icon.ignition")
    try reach(icon)
    screenshotInBothAppearances("settings app icon")
    icon.tap()
    // iOS says so itself.
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let confirm = [app.alerts.buttons.firstMatch, springboard.alerts.buttons.firstMatch]
    try await eventually("iOS did not change the icon.") { confirm.contains { $0.exists } }
    screenshot("app icon changed")
    confirm.first { $0.exists }?.tap()
    // A tap while the alert still fades out goes nowhere.
    try await eventually("The alert stayed.") { !confirm.contains { $0.exists } }
    XCTAssertTrue(icon.isSelected)
    // The simulator is shared: the next run starts with the app's own icon.
    let own = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'settings.app-icon.'")
    ).firstMatch
    // iOS can still swallow the first tap: the alert is out of the tree before it is off the screen.
    own.tap()
    try await eventually("iOS did not change the icon back.") {
      if confirm.contains(where: { $0.waitForExistence(timeout: 2) }) { return true }
      own.tap()
      return false
    }
    confirm.first { $0.exists }?.tap()
  }

  func testSpeaksAnotherLanguage() async throws {
    try await launch()
    try openPage("appearance", titled: "Appearance")
    let german = control("language.de")
    try reach(german)
    german.tap()
    try require(app.navigationBars["Darstellung"], "The page did not change its language.")
    screenshotInBothAppearances("settings appearance german")
    goBack()
    try require(app.staticTexts["Darstellung"].firstMatch, "The list did not change its language.")
    try require(app.navigationBars["Einstellungen"], "The list has no German title.")
    screenshot("settings german")
    try openPage("notifications", titled: "Benachrichtigungen")
    screenshot("settings notifications german")

    relaunch()
    try require(app.tabBars.buttons["Settings"], "The app did not start again.", within: 30)
    app.tabBars.buttons["Settings"].tap()
    try openPage("appearance", titled: "Darstellung")
    try reach(control("language.system"))
    control("language.system").tap()
    try require(app.navigationBars["Appearance"], "The phone's language did not come back.")
  }

  func testGroupsProjectsOfOneRepositoryUntilToldNotTo() async throws {
    let node = try ScratchNode()
    let second = try await node.secondNodePairingLink()
    try await launch(node)
    app.launchEnvironment["RYCO_PAIRING_URL"] = second
    relaunch()
    app.launchEnvironment = [:]
    try waitUntil(app.buttons["chats.machines"], "does not count both machines", within: 30) {
      $0.exists && $0.label.contains("2 machines") && $0.label.contains("All online")
    }
    let byProject = app.buttons["By project"].firstMatch
    try require(byProject, "The chats have no filters.")
    byProject.tap()
    let projects = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'chats.project.'"))
    try require(projects.firstMatch, "The projects are missing.")
    try await eventually("The checkouts on two machines are not one project.") { projects.count == 1 }

    app.tabBars.buttons["Settings"].tap()
    try openPage("storage", titled: "Storage & cache")
    let group = app.switches["settings.group-projects"].firstMatch
    try require(group, "There is no switch for the grouping.")
    XCTAssertEqual(group.value as? String, "1")
    flip(group)
    try await eventually("The switch did not turn off.") { group.value as? String == "0" }
    goBack()
    chatsTab.tap()
    try await eventually("The checkouts are still one project.") { projects.count == 2 }
    screenshotInBothAppearances("projects apart")
  }

  func testAsksBeforeItClearsWhatThePhoneKeeps() async throws {
    let node = try ScratchNode()
    try await launch(node)
    // Something to clear: a new task shows its project's picture.
    chatsTab.tap()
    _ = try showChatRow(node)
    app.buttons["chats.new"].tap()
    let newTask = app.navigationBars["New Task"]
    try require(newTask, "New task did not open.")
    try await Task.sleep(for: .seconds(2))
    app.buttons["shell.close"].tap()
    try requireGone(newTask, "New task did not close.")

    app.tabBars.buttons["Settings"].tap()
    try openPage("storage", titled: "Storage & cache")
    let clear = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'settings.' AND identifier ENDSWITH '.clear'")
    ).firstMatch
    try reach(clear)
    screenshotInBothAppearances("settings storage")
    clear.tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Nothing asked before clearing.")
    screenshot("settings storage asks")
    alert.buttons["Cancel"].tap()
    XCTAssertFalse(app.staticTexts.matching(cleared).firstMatch.exists)

    clear.tap()
    try require(alert, "The second tap did not ask.")
    alert.buttons.element(boundBy: alert.buttons.count - 1).tap()
    if alert.waitForExistence(timeout: 1) { alert.buttons.firstMatch.tap() }
    try require(app.descendants(matching: .any).matching(cleared).firstMatch, "Nothing was cleared.")
    screenshot("settings storage cleared")
  }

  func testListsLicensesAndOpensOne() async throws {
    try await launch()
    try openPage("about", titled: "About")
    try reach(control("licenses"))
    control("licenses").tap()
    let list = app.navigationBars["Open source licenses"]
    try require(list, "The licenses did not open.")
    screenshotInBothAppearances("settings licenses")
    let search = app.textFields["licenses.search"]
    search.tap()
    search.typeText("onig")
    let entry = app.buttons["licenses.entry.Oniguruma"]
    try require(entry, "The list misses Oniguruma.")
    XCTAssertFalse(app.buttons["licenses.entry.effect"].exists)
    entry.tap()
    let notice = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'K.Kosako'"))
    try require(notice.firstMatch, "The license has no notice.")
    screenshotInBothAppearances("settings license")
  }

  func testSearchesTheModelsNewTasksStartWith() async throws {
    try await launch()
    try openPage("workspace", titled: "New task defaults")
    let model = app.buttons.matching(
      NSPredicate(format: "identifier BEGINSWITH 'settings.' AND label BEGINSWITH 'Provider and model'")
    ).firstMatch
    try reach(model)
    screenshotInBothAppearances("settings new tasks")
    model.tap()
    let page = app.scrollViews["settings.page.new-task-model"]
    try require(page, "The models did not open.")
    screenshotInBothAppearances("settings new task model")
    let search = app.textFields["settings.search"]
    try require(search, "The models cannot be searched.")
    search.tap()
    search.typeText("nothing like this")
    try require(app.staticTexts["No model matches."], "The search did not narrow the models.")
  }

  func testSignsAProviderIn() async throws {
    let node = try ScratchNode()
    try await changeCore(of: node, with: Self.signingIn)
    try await launch(node)
    try openPage("provider-accounts", titled: "Provider accounts")
    let account = app.buttons["settings.demo"]
    try require(account, "The account is missing.")
    account.tap()
    let start = app.buttons["settings.sign-in.start"]
    try require(start, "The sign-in did not open.")
    screenshotInBothAppearances("settings sign-in")
    start.tap()
    try require(app.staticTexts["Sign-in code ABCD-1234"], "There is no code to enter.")
    XCTAssertTrue(app.buttons["Open sign-in page"].exists)
    screenshotInBothAppearances("settings sign-in code")
    app.buttons["settings.sign-in.cancel"].tap()
    let reply = app.textFields["Reply to the sign-in"]
    try require(reply, "The terminal cannot be answered.")
    screenshotInBothAppearances("settings sign-in terminal")
    reply.tap()
    reply.typeText("yes")
    app.buttons["Send reply"].tap()
    try require(app.staticTexts["Signed in with: yes"], "The answer did not arrive.")
  }

  func testHidesAChatWhileSharing() async throws {
    let node = try ScratchNode()
    try await changeCore(of: node, with: Self.sharing)
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node).tap()
    let show = app.buttons["Show thread"]
    try require(show, "The chat is not hidden.")
    let reply = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS %@", node.reply))
    XCTAssertFalse(reply.firstMatch.exists, "The chat shows through.")
    screenshotInBothAppearances("chat hidden while sharing")
    show.tap()
    try require(reply.firstMatch, "The chat did not come back.")
  }

  // MARK: Scripts

  /// Answers some topics and commands itself. `answers[topic]` is what a subscription gets,
  /// `commands[name]` runs instead of the core's and may show more.
  private static func answering(_ script: String) -> String {
    """
    (() => {
      const host = globalThis.__rycoHost;
      const core = globalThis.__rycoCore;
      const { receive } = core;
      const open = {};
      const answers = {};
      const commands = {};
      const show = (name, value) => {
        answers[name] = value;
        const topic = open[name];
        if (!topic) return;
        topic.seq += 1;
        host.send("snapshot", topic.id, JSON.stringify({ seq: topic.seq, ...value }));
      };
      core.receive = (json) => {
        const message = JSON.parse(json);
        const isOurs = message.params?.page === undefined || message.params.page === "accounts";
        if (message.type === "subscribe" && answers[message.topic] && isOurs) {
          open[message.topic] = { id: message.id, seq: 0 };
          return show(message.topic, answers[message.topic]);
        }
        const run = commands[message.name];
        if (!run) return receive(json);
        run(message.payload);
        host.send("result", message.id, JSON.stringify({ value: {} }));
      };
      \(script)
    })();
    """
  }

  /// A real sign-in needs an account.
  private static let signingIn = answering(
    """
    const control = {
      kind: "open", target: { kind: "sign-in", environmentId: "machine", instanceId: "demo" },
    };
    const row = {
      id: "demo", label: "Demo provider", detail: null, value: "Sign in", symbol: null,
      isEnabled: true, isDestructive: false, confirm: null, control,
    };
    const section = { id: "machine", title: "Studio", footer: null, rows: [row] };
    show("settings.page", {
      state: {
        loading: null, title: "Provider accounts", intro: null, footer: null,
        searchPlaceholder: null, cancelLabel: "Cancel", changeFailed: "Not changed",
      },
      lists: { sections: [section] },
    });
    const button = (label) => ({ label, isEnabled: true, isBusy: false });
    const signIn = (state, output = []) =>
      show("settings.signIn", {
        state: {
          title: "Demo provider", subtitle: "On Studio", message: null, isWorking: false,
          code: null, terminal: null, expiresIn: null, error: null, start: null, cancel: null,
          footer: "The sign-in goes on when you close this.", ...state,
        },
        lists: { output },
      });
    signIn({ message: "Studio opens the provider's own sign-in.", start: button("Sign in") });
    commands["settings.runSignIn"] = ({ action, text }) => {
      if (action === "start") {
        const code = { url: "https://example.com/device", code: "ABCD-1234", opens: true };
        signIn({ code, expiresIn: "14:59", cancel: button("Cancel sign-in") });
      } else if (action === "cancel") {
        const terminal = { placeholder: "Reply", link: "https://example.com/login" };
        const said = "Open https://example.com/login\\nPaste the code here:";
        signIn({ terminal, cancel: button("Cancel sign-in") }, [{ id: "output", text: said }]);
      } else {
        signIn({ message: `Signed in with: ${text}` });
      }
    };
    """)

  private static let sharing = answering(
    """
    const hidden = {
      title: "Hidden while sharing", detail: "One of its tags is hidden.",
      showLabel: "Show thread",
    };
    show("settings.chatPrivacy", { state: { hidden }, lists: {} });
    commands["settings.showHiddenChat"] = () =>
      show("settings.chatPrivacy", { state: { hidden: null }, lists: {} });
    """)

  // MARK: Helpers

  private let cleared = NSPredicate(format: "label BEGINSWITH 'Cache cleared for'")

  private func launch(_ node: ScratchNode? = nil) async throws {
    let node = try node ?? ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try require(app.tabBars.buttons["Settings"], "The workspace never appeared.", within: 30)
    app.tabBars.buttons["Settings"].tap()
  }

  private func control(_ id: String) -> XCUIElement { app.buttons["settings.\(id)"].firstMatch }

  private func require(_ row: String, _ message: String) throws {
    try require(control(row), message)
  }

  private func openPage(_ row: String, titled title: String) throws {
    try reach(control(row))
    control(row).tap()
    try require(app.navigationBars[title], "\(title) did not open.")
  }

  private func goBack() { app.navigationBars.buttons.firstMatch.tap() }

  /// Scrolls the page until the element can be tapped.
  private func reach(_ element: XCUIElement) throws {
    let tabs = app.tabBars.firstMatch
    let bottom = tabs.exists ? tabs.frame.minY : app.frame.maxY - 40
    for swipe in 0..<24 {
      if element.exists, element.isHittable, element.frame.maxY < bottom { return }
      if swipe < 12 { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
    }
    screenshot("failure")
    throw Missing(errorDescription: "\(element) cannot be reached.")
  }

  /// A tap in the middle of a switch's row does nothing.
  private func flip(_ element: XCUIElement) {
    let inner = element.switches.firstMatch
    (inner.exists ? inner : element).tap()
  }

  private func eventually(_ message: String, _ holds: () throws -> Bool) async throws {
    let end = Date.now.addingTimeInterval(20)
    while Date.now < end {
      if try holds() { return }
      try await Task.sleep(for: .milliseconds(200))
    }
    screenshot("failure")
    throw Missing(errorDescription: message)
  }

  /// By the background at the left edge, which has nothing on it.
  private func isDark(_ element: XCUIElement) throws -> Bool {
    let image = try XCTUnwrap(element.screenshot().image.cgImage)
    let edge = try XCTUnwrap(
      image.cropping(to: CGRect(x: 4, y: image.height / 2, width: 1, height: 1)))
    var pixel = [UInt8](repeating: 0, count: 4)
    let context = try XCTUnwrap(
      CGContext(
        data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(edge, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    return pixel[0] < 80
  }
}
