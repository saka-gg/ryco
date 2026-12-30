import RycoRuntime
import Testing

@testable import Ryco

/// The Hub's types and the paired machines' are generated apart; the shared views need the same
/// names in both.
@MainActor @Suite struct HubTypesTests {
  @Test func everyNameHasItsCounterpart() {
    func names<Value: CaseIterable & RawRepresentable>(_: Value.Type) -> Set<String>
    where Value.RawValue == String { Set(Value.allCases.map(\.rawValue)) }
    #expect(names(HubMachineKind.self) == names(ConnectionMachineKind.self))
    #expect(names(HubMachineTone.self) == names(ConnectionMachineTone.self))
    #expect(names(HubMachineActionId.self) == names(ConnectionMachineActionId.self))
  }

  @Test func aHubPageKeepsWhatItOffers() {
    let page = ConnectionMachinePage(
      HubMachinePage(
        label: "Studio", kind: .miniPc, tone: .connecting, dimmed: true, statusLine: "Connecting",
        hint: "hint", notices: ["notice"],
        actions: [
          .init(
            id: .verify, label: "Verify", symbol: "lock", enabled: false,
            accessibilityLabel: "Verify Studio")
        ],
        connection: [
          .init(label: "Direct", value: nil, isOn: true, enabled: true, action: .removeDirect)
        ], connectionFooter: nil, providersSummary: "2", agentsSummary: "3", systemSummary: "4", settingsFooter: nil,
        renameEnabled: true, icon: nil, iconLabel: "Automatic", iconEditable: false,
        iconFooter: "footer",
        enrollment: .init(
          title: "Hub", idLabel: "Node ID", platform: "Linux", copyLabel: "Copy ID",
          revokeLabel: "Revoke", detail: "", question: nil),
        blocker: nil, securityEnabled: true, renameNote: "", accessTitle: "", securityTitle: ""))
    #expect(page.kind == .miniPc && page.tone == .connecting && page.dimmed)
    #expect(page.actions.map(\.id) == [.verify] && page.actions.map(\.enabled) == [false])
    #expect(page.connection.map(\.action) == [.removeDirect])
    #expect(page.connection.map(\.isOn) == [true])
    #expect(page.icon == nil && page.iconFooter == "footer")
    #expect(page.forget == nil)
  }

  /// Only the two decisions run here; the third leads to the verification.
  @Test func onlyVerifyingHasAScreen() {
    let withScreen = HubSecurityActionId.allCases.filter {
      HubSecurityDecision(rawValue: $0.rawValue) == nil
    }
    #expect(withScreen == [.verify])
  }
}
