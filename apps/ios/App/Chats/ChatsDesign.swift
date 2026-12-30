import RycoDesign
import RycoRuntime
import SwiftUI

// What the core's names look like.

extension RycoMachineKind {
  init(_ kind: ChatsMachineKind) {
    // Both carry the names of the contract, which `ChatsTests` checks.
    self = RycoMachineKind(rawValue: kind.rawValue) ?? .desktop
  }
}

extension RycoMachine {
  init(_ machine: ChatsMachine) {
    let tone: RycoMachineTone =
      switch machine.state {
      case .online: .connected
      case .reconnecting: .connecting
      case .offline: .offline
      }
    self.init(
      id: machine.id, name: machine.label, kind: .init(machine.kind), kindName: machine.kindLabel,
      tone: tone, state: machine.stateLabel)
  }
}

extension RycoInboxTone {
  init(_ tone: ChatsTone) {
    self =
      switch tone {
      case .plain: .plain
      case .accent: .accent
      case .warning: .warning
      case .danger: .danger
      case .open: .open
      case .merged: .merged
      }
  }
}

extension RycoLineGlyph {
  init(_ icon: ChatsRowIcon) {
    self =
      switch icon {
      case .approval: .approval
      case .question: .question
      case .plan: .plan
      case .delivery: .warning
      case .group: .group
      case .temporary: .temporary
      case .pinned: .pin
      case .queued: .queue
      case .pullRequest, .pullRequestClosed: .pullRequest
      case .pullRequestDraft: .pullRequestDraft
      case .pullRequestMerged: .merge
      }
  }

  init(_ icon: ChatsActionIcon) {
    self =
      switch icon {
      case .approval: .approval
      case .pencil: .pencil
      case .undo: .undo
      case .pin: .pin
      case .clock: .clock
      case .check: .check
      case .eye: .eyeOff
      case .archive: .archive
      case .copy: .copy
      }
  }

  init(_ icon: ChatsLineIcon) {
    self =
      switch icon {
      case .disconnected: .disconnected
      case .limit: .gauge
      }
  }

  init(_ shelf: ChatsShelf) {
    self =
      switch shelf {
      case .snoozed: .clock
      case .settled: .check
      case .hidden: .eyeOff
      }
  }
}

extension RycoInboxRow.Now {
  init(_ now: ChatsRowNow) {
    self.init(
      now.label, tone: .init(now.tone), glyph: now.icon.map(RycoLineGlyph.init),
      waited: now.waited, startedAt: now.startedAt.flatMap(ThreadDate.parse))
  }
}

extension RycoInboxRow.Part {
  init(_ part: ChatsRowPart) {
    self.init(
      part.text, tone: .init(part.tone), glyph: part.icon.map(RycoLineGlyph.init),
      glyphTone: .init(part.iconTone), isJoined: part.joined,
      startedAt: part.startedAt.flatMap(ThreadDate.parse), isLoading: part.loading, hit: part.hit)
  }
}

extension RycoPanelEntry {
  init(_ action: ChatsRowAction) {
    self.init(
      id: action.id, title: action.title, detail: action.detail, glyph: .init(action.icon),
      isDisabled: !action.enabled)
  }
}

extension RycoMenuAction {
  init(_ action: ChatsRowAction) {
    self.init(id: action.id, title: action.title, isDisabled: !action.enabled)
  }
}
