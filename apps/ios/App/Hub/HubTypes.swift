import RycoDesign
import RycoRuntime

// A Hub machine's row and page have the fields of a paired one, from the same schemas under
// another name, and are drawn by the same views. `HubTypesTests` holds the names together.

extension ConnectionMachineKind {
  init(_ kind: HubMachineKind) { self = Self(rawValue: kind.rawValue)! }
}

extension HubMachineKind {
  init(_ kind: ConnectionMachineKind) { self = Self(rawValue: kind.rawValue)! }
}

extension ConnectionMachineTone {
  init(_ tone: HubMachineTone) { self = Self(rawValue: tone.rawValue)! }
}

extension ConnectionMachineActionId {
  init(_ id: HubMachineActionId) { self = Self(rawValue: id.rawValue)! }
}

extension HubMachineActionId {
  init(_ id: ConnectionMachineActionId) { self = Self(rawValue: id.rawValue)! }
}

extension ConnectionConfirmation {
  init(_ question: HubConfirmation) {
    self.init(
      title: question.title, message: question.message, confirmLabel: question.confirmLabel)
  }
}

extension ConnectionIconChoice {
  init(_ choice: HubIconChoice) {
    self.init(kind: choice.kind.map { .init($0) }, label: choice.label)
  }
}

extension ConnectionMachineRow {
  init(_ row: HubMachineRow) {
    self.init(
      id: row.id, label: row.label, kind: .init(row.kind), tone: .init(row.tone),
      status: row.status, statusConnecting: row.statusConnecting, detailRest: row.detailRest,
      notice: row.notice, hint: row.hint, dimmed: row.dimmed, selected: row.selected,
      accessibilityLabel: row.accessibilityLabel)
  }
}

extension ConnectionMachinePage {
  /// Without what only a paired machine has: the Hub's list is not this phone's to edit.
  init(_ page: HubMachinePage) {
    self.init(
      label: page.label, kind: .init(page.kind), tone: .init(page.tone), dimmed: page.dimmed,
      statusLine: page.statusLine, hint: page.hint, notices: page.notices,
      actions: page.actions.map {
        .init(
          id: .init($0.id), label: $0.label, symbol: $0.symbol, enabled: $0.enabled,
          accessibilityLabel: $0.accessibilityLabel)
      },
      connection: page.connection.map {
        .init(
          label: $0.label, value: $0.value, isOn: $0.isOn, enabled: $0.enabled,
          action: $0.action.map { .init($0) })
      },
      connectionFooter: page.connectionFooter, providersSummary: page.providersSummary,
      agentsSummary: page.agentsSummary, systemSummary: page.systemSummary,
      importLabel: page.importLabel,
      settingsFooter: page.settingsFooter, accessFooter: "",
      renameEnabled: page.renameEnabled, icon: page.icon.map { .init($0) },
      iconLabel: page.iconLabel, iconEditable: page.iconEditable, iconFooter: page.iconFooter,
      forget: nil, forgetFooter: "")
  }
}

extension RycoStatusPill {
  /// The Hub's own word for the connection, in the color the core gave it.
  init(_ status: HubStatus) {
    let tone: Tone =
      switch status.tone {
      case .success: .success
      case .warning: .warning
      case .info: .accent
      case .danger: .danger
      case .neutral: .neutral
      }
    self.init(status.label, tone: tone, size: .compact)
  }
}
