import RycoDesign
import RycoRuntime
import SwiftUI

/// What the machine does about the chat's pull request while nobody looks.
struct ThreadWatchSheet: View {
  @Environment(ThreadActions.self) private var actions
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      TopicReader(
        ThreadPullRequestWatchTopic(
          environmentId: actions.environmentId, threadId: actions.threadId)
      ) { _, state in
        ScrollView {
          if let watch = state.watch {
            content(watch).padding(.ryco.x4)
          }
        }
        .navigationTitle(state.watch?.title ?? "")
        // The pull request may leave the chat while its watch is open.
        .onChange(of: state.watch == nil) { _, isGone in if isGone { dismiss() } }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.ryco.screen)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { RycoDismissButton(.close) { dismiss() } }
    }
    .presentationDetents([.medium, .large])
  }

  private func content(_ watch: ThreadPullRequestWatch) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      VStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: .ryco.x2) {
          if let autoFix = watch.autoFix {
            Toggle(
              autoFix.label,
              isOn: Binding {
                autoFix.isOn
              } set: {
                actions.watch($0 ? .autoFixOn : .autoFixOff)
              }
            )
            .rycoFont(.body, .medium)
            .tint(.ryco.accentStrong)
            .disabled(!watch.enabled)
            .accessibilityIdentifier("watch.auto-fix")
          }
          HStack(alignment: .firstTextBaseline, spacing: .ryco.x2) {
            Circle().fill(color(watch.tone)).frame(width: 8, height: 8)
            Text(watch.status).rycoFont(.footnote).foregroundStyle(.ryco.foregroundSecondary)
              .fixedSize(horizontal: false, vertical: true)
          }
          .accessibilityElement(children: .combine)
          .accessibilityIdentifier("watch.status")
          if let detail = watch.detail {
            Text(detail).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
              .padding(.leading, .ryco.x4)
          }
        }
        .padding(.ryco.x4)
        ForEach(watch.actions, id: \.id) { action in
          Divider().overlay(Color.ryco.border)
          Button {
            actions.watch(action.id)
          } label: {
            VStack(alignment: .leading, spacing: .ryco.x0_5) {
              Text(action.label).rycoFont(.body, .medium).foregroundStyle(.ryco.foreground)
              Text(action.detail).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .padding(.horizontal, .ryco.x4)
            .padding(.vertical, .ryco.x2)
            .contentShape(.rect)
          }
          .buttonStyle(.rycoPress)
          .disabled(!watch.enabled)
          .opacity(watch.enabled ? 1 : 0.4)
          .accessibilityIdentifier("watch.\(action.id.rawValue)")
        }
      }
      .background(.ryco.card, in: .ryco(.panel))
      if let error = watch.error {
        Text(error).rycoFont(.footnote).foregroundStyle(.ryco.dangerForeground)
          .padding(.horizontal, .ryco.x2)
          .accessibilityIdentifier("watch.error")
      }
      if let note = watch.note {
        Text(note).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          .padding(.horizontal, .ryco.x2)
          .accessibilityIdentifier("watch.note")
      }
    }
  }

  private func color(_ tone: ThreadStatusTone) -> Color {
    switch tone {
    case .working: .ryco.accentStrong
    case .attention: .ryco.warning
    case .ready: .ryco.success
    case .muted: .ryco.iconSubtle
    }
  }
}
