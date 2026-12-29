import XCTest

/// The account on a Hub and a machine's entry there, from states the core's own tests wrote
/// (`accountStates.test.ts`): nobody can test with a real account.
@MainActor final class HubAccountTests: SettingsTestCase {
  func testShowsHowTheAccountSignsInAndItsDevices() async throws {
    let node = try ScratchNode()
    try await open(node, page: "full")
    screenshotInBothAppearances("account")
    let device = app.buttons["Options for Ada's iPhone"].firstMatch
    for part in 2...4 {
      app.swipeUp()
      screenshotInBothAppearances("account \(part)")
    }

    // Two are called that, a passkey and a device: only the device has details.
    let options = app.buttons.matching(NSPredicate(format: "label == %@", device.label))
    try await eventually("The device is not listed.") { options.count == 2 }
    let last = options.element(boundBy: 1)
    try reach(last)
    last.tap()
    try require(app.buttons["Show details"], "The device has no details.")
    screenshot("account device menu")
    app.buttons["Show details"].tap()
    let fact = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS 'AAAA-BBBB'"))
    try require(fact.firstMatch, "The device's fingerprint is missing.")
    screenshotInBothAppearances("account device")

    last.tap()
    app.buttons["Rename"].tap()
    let name = app.textFields["account.rename.name"]
    try require(name, "The device cannot be renamed.")
    screenshotInBothAppearances("account device rename")
    app.navigationBars.buttons["Cancel"].firstMatch.tap()

    last.tap()
    app.buttons["Revoke"].tap()
    let alert = app.alerts.firstMatch
    try require(alert, "Nothing asked before the device was revoked.")
    screenshotInBothAppearances("account device revoke asks")
    alert.buttons["Cancel"].tap()

    try reach(app.buttons["account.sign-out"])
    app.buttons["account.sign-out"].tap()
    try require(alert, "Nothing asked before signing out.")
    screenshot("account sign-out asks")
    alert.buttons["Cancel"].tap()
  }

  func testAsksBeforeEveryChange() async throws {
    let node = try ScratchNode()
    try await open(node, page: "full")
    for (row, isDestructive) in [
      ("disconnect-github", true), ("add-passkey", false), ("regenerate-recovery-codes", true),
      ("remove-password", true), ("revoke-totp", true), ("confirm-email-code", false),
      ("resend-email", false), ("verify-email", false), ("cancel-email-change", true),
      ("delete-account", true),
    ] {
      let button = app.buttons["account.row.\(row)"]
      try reach(button)
      button.tap()
      let submit = app.buttons["account.prompt.submit"]
      try require(submit, "\(row) asks nothing.")
      let message = app.staticTexts["account.prompt.message"]
      XCTAssertGreaterThan(message.label.count, 20, "\(row) does not say what happens.")
      if isDestructive {
        screenshotInBothAppearances("prompt \(row)")
      } else {
        screenshot("prompt \(row)")
      }
      app.buttons["account.prompt.dismiss"].tap()
      try await eventually("\(row) stayed open.") { !submit.exists }
    }

    // Deleting wants the account named, and ends the session.
    let delete = app.buttons["account.row.delete-account"]
    try reach(delete)
    delete.tap()
    let submit = app.buttons["account.prompt.submit"]
    try require(submit, "Deleting asks nothing.")
    XCTAssertFalse(submit.isEnabled, "It can be deleted without naming it.")
    app.textFields["account.prompt.text"].tap()
    app.textFields["account.prompt.text"].typeText("ada")
    try await eventually("It cannot be deleted.") { submit.isEnabled }
    submit.tap()
    try require(app.buttons["account.sign-in"], "The account is still open.")
    XCTAssertFalse(submit.exists, "The question outlived its session.")
    screenshotInBothAppearances("account deleted")
  }

  func testSetsUpAnAuthenticatorApp() async throws {
    let node = try ScratchNode()
    try await open(node, page: "empty")
    screenshotInBothAppearances("account new")
    try reach(app.buttons["account.row.enroll-totp"])
    app.buttons["account.row.enroll-totp"].tap()
    let submit = app.buttons["account.prompt.submit"]
    try require(submit, "The setup did not open.")
    screenshot("authenticator start")
    submit.tap()
    let code = app.descendants(matching: .any)["account.prompt.code"].firstMatch
    try require(code, "There is no code to scan.")
    XCTAssertEqual(code.label, "Two-factor setup QR code", "VoiceOver would read the secret.")
    XCTAssertTrue(app.staticTexts["account.prompt.key"].exists, "The key is not written out.")
    screenshotInBothAppearances("authenticator")
    XCTAssertFalse(submit.isEnabled, "It goes on without a code.")
    let entry = app.textFields["account.prompt.text"]
    try reach(entry)
    entry.tap()
    entry.typeText("123456")
    try await eventually("The code is not taken.") { submit.isEnabled }
    screenshot("authenticator code")
    // The script answers with a key that cannot be drawn.
    submit.tap()
    try require(
      app.staticTexts["account.prompt.no-code"], "Nothing says that there is no code.")
    XCTAssertFalse(code.exists)
    screenshotInBothAppearances("authenticator without a code")
  }

  func testSetsAPassword() async throws {
    let node = try ScratchNode()
    try await open(node, page: "empty")
    try reach(app.buttons["account.row.set-password"])
    app.buttons["account.row.set-password"].tap()
    let submit = app.buttons["account.prompt.submit"]
    try require(submit, "The question did not open.")
    XCTAssertFalse(submit.isEnabled)
    screenshotInBothAppearances("password")
    for id in ["text", "secondary"] {
      app.secureTextFields["account.prompt.\(id)"].tap()
      app.secureTextFields["account.prompt.\(id)"].typeText("correct horse battery")
    }
    try await eventually("The password is not taken.") { submit.isEnabled }
    submit.tap()
    try require(app.buttons["account.prompt.stop"], "Nothing says that it waits.")
    screenshotInBothAppearances("password waits")
    let error = app.descendants(matching: .any)["account.prompt.error"].firstMatch
    try require(error, "The refusal is not said.")
    screenshotInBothAppearances("password refused")
    try await eventually("It cannot be tried again.") { submit.isEnabled }
    submit.tap()
    let message = app.staticTexts["account.prompt.message"]
    try await eventually("It does not say that it was saved.") {
      message.exists && message.label == "Your password was saved."
    }
    screenshotInBothAppearances("password saved")
  }

  func testNewRecoveryCodesStayUntilTheyAreSaved() async throws {
    let node = try ScratchNode()
    try await open(node, page: "codes")
    let saved = app.buttons["account.codes.saved"]
    try require(saved, "The codes are missing.")
    XCTAssertTrue(app.staticTexts["alfa-1111-aaaa"].exists)
    screenshotInBothAppearances("recovery codes")
    saved.tap()
    try await eventually("The codes stayed.") { !saved.exists }
    XCTAssertFalse(app.staticTexts["alfa-1111-aaaa"].exists)
  }

  func testAHubThatIsAskedOrDoesNotAnswer() async throws {
    let node = try ScratchNode()
    try await open(node, page: "asking")
    screenshotInBothAppearances("account asking")
    app.swipeUp()
    screenshot("account asking end")

    try await change(to: "stale", of: node)
    relaunch()
    try openAccount()
    try require(app.buttons["account.refresh"], "The Hub cannot be asked again.")
    screenshotInBothAppearances("account stale")
  }

  func testRevokesAMachine() async throws {
    let node = try ScratchNode()
    try await changeCore(of: node, with: Self.hubMachine)
    launchFresh(pairingLink: try await node.pairingLink())
    try require(app.tabBars.buttons["Settings"], "The workspace never appeared.", within: 30)
    openLink("connections")
    try require(app.buttons["hub.row.studio-environment"], "The Hub's machine is not listed.")
    app.buttons["hub.row.studio-environment"].tap()
    try require(app.staticTexts["machine.title"], "The machine did not open.")
    screenshotInBothAppearances("hub machine")
    let revoke = app.buttons["machine.hub.revoke"]
    try reach(revoke)
    screenshotInBothAppearances("hub machine end")
    revoke.tap()
    let confirm = app.buttons["machine.revoke.confirm"]
    try require(confirm, "It asked nothing.")
    screenshotInBothAppearances("revoke asks")
    app.buttons["machine.revoke.cancel"].tap()
    try await eventually("The question stayed.") { !confirm.exists }

    // The Hub refuses, then answers.
    revoke.tap()
    try require(confirm, "The second tap asked nothing.")
    try reach(confirm)
    confirm.tap()
    let error = app.descendants(matching: .any)["machine.revoke.error"].firstMatch
    try require(error, "The failure is not said.")
    screenshotInBothAppearances("revoke failed")
    try reach(confirm)
    confirm.tap()
    let notice = app.staticTexts["machine.revoke.notice"]
    try require(notice, "Nothing says that it is revoked.")
    screenshotInBothAppearances("revoked")
    app.buttons["machine.revoke.done"].tap()
    try await eventually("The page of the revoked machine stayed.") {
      !self.app.staticTexts["machine.title"].exists
    }
  }

  func testTheLargestText() async throws {
    let node = try ScratchNode()
    try await open(node, page: "full", largestText: true)
    for part in 1...5 {
      screenshot("largest account \(part)")
      app.swipeUp()
    }
    let row = app.buttons["account.row.delete-account"]
    try reach(row, swipes: 80)
    row.tap()
    try require(app.buttons["account.prompt.dismiss"], "The question did not open.")
    screenshot("largest account delete 1")
    app.swipeUp()
    screenshot("largest account delete 2")

    try await change(to: "empty", of: node)
    relaunch()
    try openAccount()
    try reach(app.buttons["account.row.enroll-totp"], swipes: 80)
    app.buttons["account.row.enroll-totp"].tap()
    let submit = app.buttons["account.prompt.submit"]
    try reach(submit)
    submit.tap()
    try require(app.staticTexts["account.prompt.key"], "The key is missing.")
    for part in 1...3 {
      screenshot("largest authenticator \(part)")
      app.swipeUp()
    }

    try await changeCore(of: node, with: Self.hubMachine)
    relaunch()
    try require(app.tabBars.buttons["Settings"], "The app did not start again.", within: 30)
    openLink("connections")
    let machine = app.buttons["hub.row.studio-environment"]
    try reach(machine)
    machine.tap()
    let revoke = app.buttons["machine.hub.revoke"]
    try require(app.staticTexts["machine.title"], "The machine did not open.")
    try reach(revoke, swipes: 60)
    screenshot("largest hub machine")
    revoke.tap()
    for part in 1...3 {
      screenshot("largest revoke \(part)")
      app.swipeUp()
    }
  }

  // MARK: Helpers

  private func open(_ node: ScratchNode, page: String, largestText: Bool = false) async throws {
    try await change(to: page, of: node)
    launchFresh(pairingLink: try await node.pairingLink())
    if largestText {
      try require(app.tabBars.buttons["Settings"], "The workspace never appeared.", within: 30)
      app.launchArguments += Self.largestText
      try await change(to: page, of: node)
      relaunch()
    }
    try openAccount()
  }

  private func openAccount() throws {
    try require(app.tabBars.buttons["Settings"], "The workspace never appeared.", within: 30)
    app.tabBars.buttons["Settings"].tap()
    let account = app.buttons["settings.account"]
    try reach(account)
    account.tap()
    try require(app.staticTexts["account.title"], "The account did not open.")
  }

  /// Has the next launch show the account as `page` of the states.
  private func change(to page: String, of node: ScratchNode) async throws {
    let states = try Self.fixture("HubAccountStates")
    try await changeCore(of: node, with: Self.account(states, page: page))
  }

  /// Moves through the states as a Hub's answers would.
  private static func account(_ states: String, page: String) -> String {
    answering(
      """
      const states = \(states);
      const session = (more) => show("hub.session", { state: { ...states.session, ...more }, lists: {} });
      session({
        phase: "signed-in", accountTitle: "Ada Example", accountDetail: "Signed in to your Hub.",
        account: { displayName: "Ada Example", role: "Owner" }, canSignOut: true,
        signOut: {
          title: "Sign out of your Hub?", confirmLabel: "Sign out",
          message: "This device forgets its Hub session. Machines you paired directly stay.",
        },
      });
      let state = states["\(page)"];
      const update = (more) => {
        state = { ...state, ...more };
        show("hub.account", { state, lists: {} });
      };
      const ask = (name) => update({ prompt: states.prompts[name] });
      update({});
      commands["hub.refreshAccount"] = () => {};
      commands["hub.openAccountPrompt"] = ({ row }) => void ask(row);
      commands["hub.removeAccountItem"] = ({ item }) => void ask(item);
      commands["hub.dismissAccountPrompt"] = () => void update({ prompt: null });
      commands["hub.dismissRecoveryCodes"] = () => void update({ recoveryCodes: null });
      commands["hub.editAccountPrompt"] = ({ texts }) => {
        const isEnabled = texts.every(({ text }) => text !== "");
        const { prompt } = state;
        if (prompt?.submit && prompt.submit.isEnabled !== isEnabled) {
          update({ prompt: { ...prompt, submit: { ...prompt.submit, isEnabled } } });
        }
      };
      let tries = 0;
      commands["hub.submitAccountPrompt"] = ({ prompt }) => {
        if (prompt === "enroll-totp") {
          return void ask(state.prompt.setup ? "setup without a code" : "setup");
        }
        if (prompt === "set-password") {
          tries += 1;
          if (tries > 1) return void ask("password/saved");
          ask("password/busy");
          return void setTimeout(() => {
            ask("password/refused");
            const refused = state.prompt;
            update({ prompt: { ...refused, submit: { ...refused.submit, isEnabled: true } } });
          }, 5000);
        }
        update({ prompt: null });
        if (prompt === "delete-account") {
          session({
            phase: "signed-out", accountTitle: "Not signed in",
            accountDetail: "Sign in to reach your machines from anywhere.",
            signInLabel: "Continue in browser",
          });
        }
      };
      """)
  }

  /// A machine on the Hub, which refuses the first time it is asked to revoke it.
  private static let hubMachine = answering(
    """
    const label = "Studio";
    const id = "nd_5fJ2kQ8vX1mR7tY3wZ9bLc";
    const node = { id, environmentId: "studio-environment", label, kind: "laptop", tone: "connected" };
    const machine = {
      ...node, status: "Connected", statusConnecting: false, detailRest: " · Owner", notice: null,
      hint: null, dimmed: false, selected: true, accessibilityLabel: label, online: true,
      trust: "verified", blocker: null,
    };
    const machines = {
      phase: "ready", title: "Hub nodes", loading: false, empty: null, status: null,
      canRefresh: true, canLeave: true, canRetry: false,
      words: {
        leave: "All nodes", refresh: "Refresh", retry: "Retry", notLeft: "Not left",
        notRefreshed: "Not refreshed", notConnected: "Not connected", notReached: "Not reached",
      },
    };
    show("hub.machines", { state: machines, lists: { rows: [machine] } });
    const action = (id, label, symbol) => ({
      id, label, symbol, enabled: true, accessibilityLabel: `${label} Studio`,
    });
    const page = {
      label, kind: node.kind, tone: node.tone, dimmed: false, statusLine: "Connected · Owner",
      hint: null, notices: [],
      actions: [
        action("in-use", "In use", "checkmark"), action("disconnect", "Disconnect", "bolt.slash"),
        action("verify", "Verify", "checkmark.shield"), action("rename", "Rename", "pencil"),
      ],
      connection: [
        { label: "Connection", value: "Through your Hub", isOn: null, enabled: true, action: null },
      ],
      connectionFooter: null, providersSummary: "1 on", agentsSummary: "On",
      systemSummary: "Ryco 0.1.78", settingsFooter: null, renameEnabled: true, icon: null,
      iconLabel: "Automatic", iconEditable: true, iconFooter: null,
      enrollment: {
        title: "Hub", idLabel: "Node ID", platform: "macOS (arm64)", copyLabel: "Copy node ID",
        revokeLabel: "Revoke from Hub…",
        detail: "Removes this node from the Hub for every account. It cannot be undone.",
        question: {
          title: "Revoke this node?",
          subjectPrompt: "Check the node ID below against the machine itself: a label is only what somebody typed.",
          facts: [
            { label: "Node", value: label, isIdentifier: false },
            { label: "Node ID", value: id, isIdentifier: true },
            { label: "Platform", value: "macOS (arm64)", isIdentifier: false },
          ],
          consequences: [
            "Every Hub grant on this node stops working immediately, for everyone authorized through this Hub — not only for you — and any relay channel it has open right now closes.",
            "Clients paired directly with that machine are separate and keep working. Those are managed on the machine itself, with the ryco auth command.",
            "It leaves the directory for every account on this Hub, not only yours, and stays gone. There is no undo here and no state it can return to.",
          ],
          confirmLabel: "Revoke this node", pendingLabel: "Revoking…", cancelLabel: "Cancel",
          dismissLabel: "Close", doneLabel: "Done",
          unanswered: "The Hub did not answer. Check the list before you try again.",
        },
      },
      blocker: null, securityEnabled: true,
    };
    show("hub.machine", { state: { loading: false, page, iconChoices: [] }, lists: {} });
    let asked = 0;
    commands["hub.revokeMachine"] = () => {
      asked += 1;
      if (asked === 1) throw { code: "failed", message: "The Hub is busy. Nothing was changed." };
      show("hub.machine", { state: { loading: false, page: null, iconChoices: [] }, lists: {} });
      return { notice: "Studio is revoked. The list may still show it for a moment." };
    };
    """)
}
