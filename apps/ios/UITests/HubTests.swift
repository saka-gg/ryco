import XCTest

/// The Hub's screens where there is no Hub: what `HubLiveTests` cannot show.
@MainActor final class HubTests: UITestCase {
  func testAHubThatDoesNotAnswer() throws {
    // Nothing listens there.
    app.launchEnvironment["RYCO_HUB_URL"] = "https://localhost:1"
    app.launchEnvironment["RYCO_HUB_RELYING_PARTY"] = "localhost"
    launchFresh()
    let start = app.buttons["access.sign-in.browser"]
    try require(start, "A build with a Hub offers no sign-in.")
    XCTAssertTrue(app.buttons["access.add-machine"].exists, "There is no way in without the Hub.")
    start.tap()
    let failure = app.descendants(matching: .any)["access.failure"].firstMatch
    try require(failure, "The failed sign-in said nothing.", within: 60)
    XCTAssertTrue(start.waitForExistence(timeout: 5), "It cannot be tried again.")
    screenshotInBothAppearances("sign-in failed")
  }

  func testABuildWithoutAHub() async throws {
    let node = try ScratchNode()
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)

    openLink("connections")
    try require(
      app.descendants(matching: .any)["hub.empty"].firstMatch, "Machines says nothing of the Hub.")
    XCTAssertTrue(app.buttons["machines.row.\(node.environmentID)"].exists)
    screenshotInBothAppearances("machines without a Hub")
    app.buttons["shell.close"].firstMatch.tap()

    app.tabBars.buttons["Settings"].tap()
    app.buttons["settings.account"].tap()
    try require(app.staticTexts["account.title"], "The account did not open.")
    XCTAssertFalse(app.buttons["account.sign-in"].exists, "There is nothing to sign in to.")
    XCTAssertFalse(app.buttons["account.sign-out"].exists)
    screenshotInBothAppearances("account without a Hub")
  }

  func testMachinesOfAHubAndARefreshThatFails() async throws {
    let node = try ScratchNode()
    try await changeCore(of: node, with: Self.twoMachines)
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    openLink("connections")
    try require(app.buttons["hub.row.studio-environment"], "The Hub's machine is not listed.")
    XCTAssertTrue(app.buttons["hub.row.attic-environment"].exists)
    XCTAssertTrue(app.buttons["machines.row.\(node.environmentID)"].exists)
    XCTAssertFalse(app.descendants(matching: .any)["hub.empty"].exists)
    screenshotInBothAppearances("Hub machines")

    app.buttons["hub.refresh"].tap()
    let notice = app.buttons["core.notice"]
    try require(notice, "The refresh failed without a word.")
    XCTAssertTrue(notice.label.contains("Not refreshed"), notice.label)
    XCTAssertTrue(notice.label.contains("The Hub is busy."), notice.label)
  }

  /// Answers for the list of machines: a real one needs a Hub.
  private static let twoMachines = """
    (() => {
      const host = globalThis.__rycoHost;
      const core = globalThis.__rycoCore;
      const { receive } = core;
      const machine = (label, kind, blocker) => ({
        id: `${label.toLowerCase()}-node`, environmentId: `${label.toLowerCase()}-environment`,
        label, kind, tone: blocker ? "offline" : "connected",
        status: blocker ? "Needs verification" : "Connected", statusConnecting: false,
        detailRest: " · Owner", notice: blocker?.message ?? null, hint: null, dimmed: false,
        selected: !blocker, accessibilityLabel: label, online: true,
        trust: blocker ? "unverified" : "verified", blocker,
      });
      const rows = [
        machine("Studio", "laptop", null),
        machine("Attic", "server",
          { code: "not-verified", message: "Verify Attic before you use it." }),
      ];
      const state = {
        phase: "ready", title: "Hub nodes", loading: false, empty: null,
        status: { label: "Verified", tone: "success", text: "Encrypted · Verified" },
        canRefresh: true, canLeave: true, canRetry: false,
        words: {
          leave: "All nodes", refresh: "Refresh", retry: "Retry", notLeft: "Not left",
          notRefreshed: "Not refreshed", notConnected: "Not connected", notReached: "Not reached",
        },
      };
      core.receive = (json) => {
        const message = JSON.parse(json);
        if (message.type === "subscribe" && message.topic === "hub.machines") {
          return host.send("snapshot", message.id, JSON.stringify({ seq: 1, state, lists: { rows } }));
        }
        if (message.name !== "hub.refreshMachines") return receive(json);
        const error = { code: "internal", message: "The Hub is busy." };
        host.send("error", message.id, JSON.stringify({ error }));
      };
    })();
    """

  /// Nothing is checked beyond the way there: the pictures show whether a word is cut or broken.
  func testTheLargestText() async throws {
    let node = try ScratchNode()
    try await changeCore(of: node, with: Self.twoMachines)
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    // Every launch reads the core anew.
    try await changeCore(of: node, with: Self.twoMachines)
    useLargestText()
    try require(app.tabBars.buttons["Settings"], "The app did not start again.", within: 30)
    openLink("connections")
    try require(app.buttons["hub.row.studio-environment"], "The Hub's machines did not open.")
    for part in 1...3 {
      screenshotInBothAppearances("largest machines \(part)")
      app.swipeUp()
    }
    openLink("settings")
    try require(app.buttons["settings.account"], "The settings did not open.")
    for part in 1...4 {
      screenshotInBothAppearances("largest settings \(part)")
      app.swipeUp()
    }
    openLink("settings/appearance")
    try require(app.scrollViews["settings.page.appearance"], "Appearance did not open.")
    for part in 1...4 {
      screenshotInBothAppearances("largest appearance \(part)")
      app.swipeUp()
    }
  }

  /// The core refuses an answer for a number that is not the current one any more. The screen says
  /// so, shows the new number and wants it compared.
  func testAChangedSafetyNumberIsComparedAgain() async throws {
    let node = try ScratchNode()
    try await changeCore(of: node, with: Self.changingNumber)
    launchFresh(pairingLink: try await node.pairingLink())
    try showChatRow(node)
    openLink("settings/node-verification/\(node.environmentID)/a-node")

    let number = app.descendants(matching: .any)["verification.number"].firstMatch
    try require(number, "There is no number to compare.")
    XCTAssertTrue(number.label.contains("11111"), number.label)
    let affirm = app.descendants(matching: .any)["verification.affirm"].firstMatch
    affirm.tap()
    let error = app.descendants(matching: .any)["verification.error"].firstMatch
    try require(error, "Nothing says that the number changed.")
    XCTAssertTrue(error.label.contains("The number is another one."), error.label)
    // The script answers with what it was told, so this is what the screen had shown.
    XCTAssertTrue(app.staticTexts["Compared 11111 22222"].exists, "It named another number.")
    XCTAssertTrue(number.label.contains("33333"), number.label)
    XCTAssertEqual(affirm.value as? String, "Not checked")
    XCTAssertFalse(app.buttons["verification.confirm"].exists, "The old answer still counts.")
    screenshotInBothAppearances("verification changed number")

    affirm.tap()
    try require(app.buttons["verification.confirm"], "The new number cannot be confirmed.")
    XCTAssertTrue(app.staticTexts["Compared 33333 44444"].exists, "It named another number.")
    XCTAssertFalse(error.exists, "It still says that the number changed.")
  }

  /// Answers for the verification itself: a real one needs a Hub. The number changes once the
  /// screen shows it, and only the core knows.
  private static let changingNumber = """
    (() => {
      const host = globalThis.__rycoHost;
      const core = globalThis.__rycoCore;
      const { receive } = core;
      const changed = "The number is another one.";
      let topic = 0;
      let seq = 0;
      const show = (number, acknowledged, error, note) => {
        const state = {
          loading: false, unavailable: null, path: "recovery", title: "Compare",
          machineLabel: "Studio", message: "Compare both numbers.", messageTone: "neutral",
          busy: false, error, switchPathLabel: null, approval: null, cancelRequestLabel: null,
          safetyNumber: { groups: number.split(" "), value: number, caption: "On both devices." },
          identities: [], fingerprint: null,
          comparison: { affirmation: "Every group is the same.", acknowledged },
          confirmLabel: acknowledged ? "Verify" : null, notes: note ? [note] : [],
        };
        seq += 1;
        const body = { seq, state, ...(seq === 1 ? { lists: {} } : {}) };
        host.send(seq === 1 ? "snapshot" : "delta", topic, JSON.stringify(body));
      };
      core.receive = (json) => {
        const message = JSON.parse(json);
        if (message.type === "subscribe" && message.topic === "hub.verification") {
          topic = message.id;
          seq = 0;
          return show("11111 22222", false, null, null);
        }
        if (message.name !== "hub.acknowledgeComparison") return receive(json);
        const { safetyNumber, acknowledged } = message.payload;
        const isCurrent = safetyNumber === "33333 44444";
        show("33333 44444", isCurrent && acknowledged, isCurrent ? null : changed,
          `Compared ${safetyNumber}`);
        const error = { code: "number-changed", message: changed };
        if (isCurrent) host.send("result", message.id, JSON.stringify({ value: {} }));
        else host.send("error", message.id, JSON.stringify({ error }));
      };
    })();
    """
}
