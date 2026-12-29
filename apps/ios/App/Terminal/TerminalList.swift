import RycoDesign
import RycoRuntime
import SwiftUI

/// A terminal somebody wants to close, and what to ask first.
struct TerminalClosing: Equatable {
  let terminalId: String
  let deletes: Bool
  /// Nil when nothing would be lost.
  let question: TerminalQuestion?

  init(_ session: TerminalSession, deletes: Bool) {
    terminalId = session.id
    self.deletes = deletes
    question = deletes ? session.deleteQuestion : session.closeQuestion
  }
}

/// The chat's terminals: the person's and the agent's, and whether something runs in them.
struct TerminalList: View {
  let model: TerminalModel

  @Environment(\.dismiss) private var dismiss
  @State private var closing: TerminalClosing?

  var body: some View {
    if let state = model.store.state {
      let terminals = model.store.lists.terminals.rows
      NavigationStack {
        List {
          Section {
            ForEach(terminals) { row($0.value, state) }
          } footer: {
            if let hint = state.createHint {
              Text(hint).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
            }
          }
          .listRowBackground(Color.ryco.card)
        }
        .scrollContentBackground(.hidden)
        .background(.ryco.sheet)
        .navigationTitle(state.labels.list)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          RycoDismissButton { dismiss() }
          ToolbarItem(placement: .primaryAction) {
            Button {
              model.run(TerminalCreateCommand.init)
              dismiss()
            } label: {
              RycoSymbol("plus", size: 17, weight: .medium)
            }
            .tint(.ryco.icon)
            .disabled(!state.canCreate)
            .accessibilityLabel(state.labels.newTerminal)
            .accessibilityIdentifier("terminal.new")
          }
        }
        .terminalClosing($closing, state.labels) { close($0) }
      }
      .presentationDetents([.medium, .large])
      .onChange(of: terminals.isEmpty) { if terminals.isEmpty { dismiss() } }
    }
  }

  private func row(_ session: TerminalSession, _ state: TerminalScreenTopic.State) -> some View {
    Button {
      model.show(session.id)
      dismiss()
    } label: {
      HStack(spacing: .ryco.x3) {
        icon(session.state)
          .frame(width: 24)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(session.label).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground)
          Text(session.stateLabel).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if session.isShown {
          RycoSymbol("checkmark", size: 15, weight: .semibold).foregroundStyle(.ryco.accentStrong)
        }
      }
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(session.isShown ? .isSelected : [])
    .accessibilityIdentifier("terminal.row.\(session.id)")
    .swipeActions {
      if state.canChange {
        // Asked first, so the row does not leave by itself.
        Button(state.labels.close) { ask(session, deletes: false) }.tint(.ryco.dangerForeground)
      }
    }
    .contextMenu {
      if state.canChange {
        Button(state.labels.close, systemImage: "xmark") { ask(session, deletes: false) }
        Button(state.labels.closeAndDelete, systemImage: "trash", role: .destructive) {
          ask(session, deletes: true)
        }
      }
    }
  }

  @ViewBuilder private func icon(_ state: TerminalSessionState) -> some View {
    switch state {
    case .starting, .working: ProgressView().controlSize(.small).tint(.ryco.spinner)
    case .waiting: RycoSymbol("hand.raised", size: 19).foregroundStyle(.ryco.warning)
    case .idle: RycoSymbol("terminal", size: 19).foregroundStyle(.ryco.icon)
    case .ended: RycoSymbol("stop.circle", size: 19).foregroundStyle(.ryco.iconMuted)
    case .failed:
      RycoSymbol("exclamationmark.triangle", size: 19).foregroundStyle(.ryco.dangerForeground)
    }
  }

  private func ask(_ session: TerminalSession, deletes: Bool) {
    let next = TerminalClosing(session, deletes: deletes)
    if next.question == nil { close(next) } else { closing = next }
  }

  private func close(_ closing: TerminalClosing) {
    model.close(closing.terminalId, deletingOutput: closing.deletes)
  }
}

extension View {
  func terminalClosing(
    _ closing: Binding<TerminalClosing?>, _ labels: TerminalLabels,
    confirmed: @escaping (TerminalClosing) -> Void
  ) -> some View {
    alert(
      closing.wrappedValue?.question?.title ?? "",
      isPresented: Binding(
        get: { closing.wrappedValue != nil }, set: { if !$0 { closing.wrappedValue = nil } }),
      presenting: closing.wrappedValue
    ) { value in
      Button(value.question?.confirm ?? "", role: .destructive) { confirmed(value) }
      Button(labels.cancel, role: .cancel) {}
    } message: {
      Text($0.question?.message ?? "")
    }
  }
}
