import RycoDesign
import RycoRuntime
import SwiftUI

/// What one run prints, as it comes. It stays with the newest line until the reader scrolls up.
struct ScriptOutputSheet: View {
  let environmentId: String
  let threadId: String
  let runId: String

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var typeSize
  @State private var runner = CommandRunner()
  @State private var position = ScrollPosition(edge: .bottom)
  @State private var followsNewest = true
  @State private var copies = 0

  var body: some View {
    NavigationStack {
      TopicReader(
        ScriptsOutputTopic(environmentId: environmentId, threadId: threadId, runId: runId)
      ) { store, state in
        Group {
          if let missing = state.missing {
            RycoEmptyState(missing.title, detail: missing.detail, variant: .plain)
              .frame(maxHeight: .infinity)
          } else {
            VStack(spacing: 0) {
              heading(state)
              output(store.lists.lines.rows, state)
              if state.canStop || state.canForce || state.canClose { actions(state) }
            }
          }
        }
        .navigationTitle(state.title)
        .toolbar {
          if !store.lists.lines.rows.isEmpty {
            ToolbarItem(placement: .primaryAction) {
              Button(state.texts.copy, systemImage: "doc.on.doc") {
                copy(store.lists.lines.rows, saying: state.texts.copied)
              }
              .accessibilityIdentifier("scripts.output.copy")
            }
          }
        }
      }
      .navigationTitle("")
      .navigationBarTitleDisplayMode(.inline)
      .screenBackground()
      .toolbar { RycoDismissButton { dismiss() } }
    }
    .presentationDragIndicator(.visible)
    .sensoryFeedback(.success, trigger: copies)
  }

  private func heading(_ state: ScriptsOutputTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      if state.command != state.title {
        Text(state.command)
          .rycoMono(.caption)
          .foregroundStyle(.ryco.foregroundMuted)
          // The sheet belongs to the output.
          .lineLimit(typeSize.isAccessibilitySize ? 1 : 3)
      }
      HStack(spacing: .ryco.x2) {
        ScriptRunMark(tone: state.tone)
        Text(state.status)
          .rycoFont(.footnote, .medium)
          .foregroundStyle(state.tone == .failed ? .ryco.dangerForeground : .ryco.foreground)
          .monospacedDigit()
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("scripts.output.status")
      }
      if let problem = runner.error ?? state.notice {
        RycoNotice(problem, tone: runner.error == nil && state.tone != .failed ? .info : .danger)
          .accessibilityIdentifier("scripts.output.notice")
      }
    }
    // The output takes what is left; it would else shorten the words to one line.
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, .ryco.pageInset)
    .padding(.vertical, .ryco.x3)
    .overlay(alignment: .bottom) { Rectangle().fill(.ryco.borderSubtle).frame(height: 1) }
  }

  private func output(
    _ lines: [KeyedRow<ScriptsOutputLine>], _ state: ScriptsOutputTopic.State
  ) -> some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        if let note = state.cut ?? state.empty {
          Text(note)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .padding(.bottom, .ryco.x2)
        }
        ForEach(lines) { OutputLine(line: $0) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, .ryco.pageInset)
      .padding(.vertical, .ryco.x3)
      .textSelection(.enabled)
    }
    .scrollPosition($position)
    .onScrollGeometryChange(for: Bool.self) {
      $0.visibleRect.maxY >= $0.contentSize.height - 40
    } action: { _, isAtEnd in
      if isAtEnd { followsNewest = true }
    }
    .onScrollPhaseChange { _, phase, context in
      // Only a finger leaves the end; more output does not.
      if phase == .interacting || phase == .decelerating {
        let geometry = context.geometry
        followsNewest = geometry.visibleRect.maxY >= geometry.contentSize.height - 40
      }
    }
    .onChange(of: Newest(count: lines.count, line: lines.last?.value)) {
      if followsNewest { position.scrollTo(edge: .bottom) }
    }
    .overlay(alignment: .bottomTrailing) {
      if !followsNewest {
        Button {
          followsNewest = true
          withAnimation { position.scrollTo(edge: .bottom) }
        } label: {
          RycoSymbol("arrow.down", size: 16, weight: .medium)
            .foregroundStyle(.ryco.icon)
            .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
            .rycoGlass(in: .circle)
        }
        .buttonStyle(.rycoPress)
        .padding(.ryco.x4)
        .accessibilityLabel(state.texts.newest)
        .accessibilityIdentifier("scripts.output.newest")
      }
    }
    .accessibilityIdentifier("scripts.output.lines")
  }

  private struct Newest: Equatable {
    let count: Int
    let line: ScriptsOutputLine?
  }

  private func actions(_ state: ScriptsOutputTopic.State) -> some View {
    VStack(spacing: .ryco.x2) {
      if let terminalId = state.terminalId {
        // Colours, and whatever the program asks for.
        Button(state.texts.openTerminal) {
          router.openOverSheets(
            ThreadTerminalRoute(
              environmentId: environmentId, threadId: threadId, terminalId: terminalId))
        }
        .accessibilityIdentifier("scripts.output.terminal")
      }
      if state.canStop {
        Button(state.texts.stop) {
          runner.run(
            ScriptsStopCommand(environmentId: environmentId, threadId: threadId, runId: runId),
            on: core)
        }
        .accessibilityIdentifier("scripts.output.stop")
      } else {
        Button(state.canForce ? state.texts.force : state.texts.close) {
          runner.run(
            ScriptsCloseCommand(environmentId: environmentId, threadId: threadId, runId: runId),
            on: core
          ) { _ in dismiss() }
        }
        .accessibilityIdentifier("scripts.output.close")
      }
    }
    .buttonStyle(.rycoDecision(isPrimary: false))
    .disabled(runner.isBusy)
    .fixedSize(horizontal: false, vertical: true)
    .padding(.horizontal, .ryco.pageInset)
    .padding(.vertical, .ryco.x3)
  }

  private func copy(_ lines: [KeyedRow<ScriptsOutputLine>], saying copied: String) {
    UIPasteboard.general.string = lines.map(\.value.text).joined(separator: "\n")
    copies += 1
    AccessibilityNotification.Announcement(copied).post()
  }
}

private struct OutputLine: View {
  let line: KeyedRow<ScriptsOutputLine>

  var body: some View {
    // An empty line keeps its height.
    Text(line.value.text.isEmpty ? " " : line.value.text)
      .rycoMono(.caption)
      .foregroundStyle(.ryco.foreground)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}
