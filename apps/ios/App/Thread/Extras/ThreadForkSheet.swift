import RycoDesign
import RycoRuntime
import SwiftUI

/// Starts another chat from a reply: its name, where it works, and what it starts from.
struct ThreadForkSheet: View {
  let messageId: String

  @Environment(ThreadActions.self) private var actions

  var body: some View {
    TopicReader(
      ThreadForkTopic(
        environmentId: actions.environmentId, threadId: actions.threadId, messageId: messageId)
    ) { _, state in ForkForm(messageId: messageId, state: state) }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Color.ryco.screen)
  }
}

private struct ForkForm: View {
  let messageId: String
  let state: ThreadForkTopic.State

  @Environment(RycoCore.self) private var core
  @Environment(ThreadActions.self) private var actions
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  @State private var name = ""
  @State private var baseRef: String?

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: .ryco.x5) {
          intro
          VStack(alignment: .leading, spacing: .ryco.x2) {
            Text(state.nameLabel).rycoFont(.label, .medium)
              .foregroundStyle(.ryco.foregroundMuted)
              .padding(.horizontal, .ryco.x2)
            RycoTextField(state.namePlaceholder, text: $name)
              .submitLabel(.done)
              .disabled(!state.editable)
              .accessibilityLabel(state.nameLabel)
              .accessibilityIdentifier("thread.fork.name")
          }
          options(state.destinationLabel, state.destinations) { edit(destination: $0) }
          options(state.startLabel, state.starts) { edit(start: $0) }
          if state.baseRef != nil {
            RycoTextField(actions.words.branchOrCommit, text: base)
              .autocorrectionDisabled()
              .textInputAutocapitalization(.never)
              .disabled(!state.editable)
              .accessibilityIdentifier("thread.fork.base")
          }
          if let notice = state.notice {
            RycoNotice(
              notice.message, title: notice.title, tone: notice.warning ? .warning : .info
            )
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("thread.fork.notice")
          }
          if let problem = state.problem {
            RycoErrorBanner(problem).accessibilityIdentifier("thread.fork.problem")
          }
          if !state.providerNote.isEmpty {
            Text(state.providerNote).rycoFont(.footnote).foregroundStyle(.ryco.foregroundTertiary)
          }
          Button(state.submitLabel) {
            core.send(
              ThreadSubmitForkCommand(
                environmentId: actions.environmentId, threadId: actions.threadId,
                messageId: messageId, name: name), orSay: actions.words.forkFailed)
          }
          .buttonStyle(.rycoDecision(isPrimary: true))
          .disabled(!state.canSubmit)
          .accessibilityIdentifier("thread.fork.submit")
        }
        .padding(.ryco.x4)
      }
      .scrollDismissesKeyboard(.interactively)
      .background(Color.ryco.screen)
      .navigationTitle(state.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if state.canDismiss { RycoDismissButton(.cancel) { dismiss() } }
      }
    }
    .interactiveDismissDisabled(!state.canDismiss)
    .onChange(of: state.forkedThreadId, initial: true) { _, threadId in
      if let threadId { open(threadId) }
    }
  }

  private var intro: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      Text(state.description).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      VStack(alignment: .leading, spacing: .ryco.x1) {
        Text(state.sourceTitle).rycoFont(.label, .medium)
        if !state.excerpt.isEmpty {
          Text(state.excerpt).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted).lineLimit(3)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.ryco.x3)
      .background(.ryco.subtle, in: .ryco(.card))
    }
  }

  @ViewBuilder private func options(
    _ title: String, _ options: [ThreadForkOption], choose: @escaping (String) -> Void
  ) -> some View {
    if !options.isEmpty {
      VStack(alignment: .leading, spacing: .ryco.x2) {
        Text(title).rycoFont(.label, .medium).foregroundStyle(.ryco.foregroundMuted)
          .accessibilityAddTraits(.isHeader)
          .padding(.horizontal, .ryco.x2)
        ForEach(options, id: \.id) { option in
          RycoOptionRow(
            option.label, detail: option.detail, isSelected: option.selected, detailLines: 3,
            action: { choose(option.id) }
          ) {
            if let icon = option.icon {
              RycoSymbol(icon, size: 17).foregroundStyle(.ryco.iconMuted)
            }
          }
          .disabled(!option.enabled || !state.editable)
          .accessibilityIdentifier("thread.fork.option.\(option.id)")
        }
      }
    }
  }

  private var base: Binding<String> {
    Binding {
      baseRef ?? state.baseRef ?? ""
    } set: {
      baseRef = $0
      edit(baseRef: $0)
    }
  }

  private func edit(destination: String? = nil, start: String? = nil, baseRef: String? = nil) {
    core.send(
      ThreadEditForkCommand(
        environmentId: actions.environmentId, threadId: actions.threadId, messageId: messageId,
        destination: destination, start: start, baseRef: baseRef),
      orSay: actions.words.forkEditFailed)
  }

  private func open(_ threadId: String) {
    if let problem = state.nameProblem {
      CoreNotices.shared.say(actions.words.forkOtherName, detail: problem)
    }
    dismiss()
    router.open(ThreadRoute(environmentId: actions.environmentId, threadId: threadId))
  }
}
