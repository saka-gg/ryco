import RycoDesign
import RycoRuntime
import SwiftUI

/// What one step printed and the files it changed, read while it is open.
struct StepDetail: View {
  let topic: ThreadStepTopic

  @Environment(ThreadActions.self) private var actions

  var body: some View {
    TopicReader(topic) { _, state in
      VStack(alignment: .leading, spacing: .ryco.x1) {
        if state.output != nil || state.loading || state.note != nil {
          output(state)
        }
        if !state.files.isEmpty {
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            ForEach(state.files, id: \.self) { file in
              Text(file).rycoMono(.caption).foregroundStyle(.ryco.foregroundTertiary)
                .lineLimit(1)
                .truncationMode(.middle)
            }
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("thread.step-detail")
  }

  private func output(_ state: ThreadStepTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      if let output = state.output {
        Text(output).rycoMono(.caption).foregroundStyle(.ryco.foregroundMuted)
          .textSelection(.enabled)
          .accessibilityIdentifier("thread.step-output")
      }
      if state.loading {
        Text("Loading…").rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
      }
      if let note = state.note {
        if state.canRetry {
          Button("\(note) Tap to retry.") { actions.retryStep(topic.stepId) }
            .rycoFont(.caption).foregroundStyle(.ryco.dangerForeground)
            .buttonStyle(.rycoPress)
        } else {
          Text(note).rycoFont(.caption).foregroundStyle(.ryco.foregroundTertiary)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, .ryco.x2_5)
    .padding(.vertical, .ryco.x2)
    .background(.ryco.subtle, in: .ryco(.block))
  }
}
