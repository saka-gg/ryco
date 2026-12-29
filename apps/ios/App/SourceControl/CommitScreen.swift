import RycoDesign
import RycoRuntime
import SwiftUI

/// A message, or none for one the machine writes, and how far the commit goes.
struct CommitScreen: View {
  let place: SourceControlPlace

  @Environment(RycoCore.self) private var core
  @State private var runner = SourceControlRunner()
  @State private var message = ""
  @FocusState private var isWriting: Bool

  var body: some View {
    TopicReader(place.status) { _, state in
      ScrollView {
        VStack(alignment: .leading, spacing: .ryco.x4) {
          SourceControlOutcome(runner: runner)
          if runner.done == nil {
            VStack(alignment: .leading, spacing: .ryco.x1) {
              Text(state.branch).rycoFont(.label, .bold).foregroundStyle(.ryco.foreground)
              Text(state.changesLabel)
                .rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
            }
            .accessibilityElement(children: .combine)
            RycoTextField(state.messagePlaceholder, text: $message, axis: .vertical)
              .lineLimit(3...8)
              .focused($isWriting)
              .disabled(runner.isBusy)
              .accessibilityHint(state.messageHint)
              .accessibilityIdentifier("commit.message")
            Text(state.messageHint)
              .rycoFont(.footnote)
              .foregroundStyle(.ryco.foregroundMuted)
              .accessibilityHidden(true)
            // Why nothing below can be tapped.
            if let reason = state.empty?.detail ?? state.notice {
              Text(reason)
                .rycoFont(.footnote)
                .foregroundStyle(.ryco.foregroundMuted)
                .accessibilityIdentifier("commit.notice")
            }
            if let progress = state.progress {
              HStack(spacing: .ryco.x2) {
                ProgressView().controlSize(.small).tint(.ryco.spinner)
                Text(progress).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
              }
              .accessibilityElement(children: .combine)
              .accessibilityIdentifier("commit.progress")
            }
            Text(state.commitChoicesHeader)
              .rycoFont(.footnote, .medium)
              .foregroundStyle(.ryco.foregroundMuted)
              .accessibilityAddTraits(.isHeader)
            VStack(spacing: .ryco.x2) {
              ForEach(state.commitChoices, id: \.id) { choice(for: $0) }
            }
          }
        }
        .padding(.ryco.pageInset)
      }
      .scrollDismissesKeyboard(.interactively)
      .navigationTitle(state.commitTitle)
    }
    .navigationTitle("")
    .interactiveDismissDisabled(runner.isBusy)
    .sourceControlQuestion(runner, in: place, on: core)
  }

  private func choice(for action: SourceControlAction) -> some View {
    Button {
      // How it went shows at the top, not behind the keyboard.
      isWriting = false
      runner.run(
        action.id, message: message.trimmingCharacters(in: .whitespacesAndNewlines), in: place,
        on: core)
    } label: {
      HStack(spacing: .ryco.x3) {
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(action.title).rycoFont(.body, .bold).foregroundStyle(.ryco.foreground)
          Text(action.detail).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if action.running {
          ProgressView().controlSize(.small).tint(.ryco.spinner)
        } else {
          RycoRowChevron()
        }
      }
      .padding(.ryco.x4)
      .frame(minHeight: .ryco.touchTarget)
      .background(.ryco.card, in: .ryco(.card))
      .opacity(action.enabled || action.running ? 1 : 0.45)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .disabled(!action.enabled || runner.isBusy)
    .accessibilityIdentifier("commit.\(action.id.rawValue)")
  }
}
