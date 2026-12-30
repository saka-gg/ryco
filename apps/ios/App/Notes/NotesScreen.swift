import RycoDesign
import RycoRuntime
import SwiftUI

/// The notes of a checkout and of its project. They save themselves; the line under the switch says
/// whether they have.
struct NotesScreen: View {
  let topic: NotesPageTopic

  @Environment(RycoCore.self) private var core
  @Environment(\.scenePhase) private var scenePhase
  @State private var scope = NotesScope.worktree
  @State private var fields = Fields()
  @State private var showsOther = false
  @State private var headHeight: CGFloat = 0
  @FocusState private var isTyping: Bool

  @MainActor private final class Fields {
    let worktree = NoteField()
    let project = NoteField()

    subscript(scope: NotesScope) -> NoteField {
      switch scope {
      case .worktree: worktree
      case .project: project
      }
    }
  }

  var body: some View {
    TopicReader(topic) { _, state in
      Group {
        if let missing = state.missing {
          RycoEmptyState(missing.title, detail: missing.detail, variant: .plain)
            .frame(maxHeight: .infinity)
            .accessibilityIdentifier("notes.missing")
        } else if let document = state.documents.first(where: { $0.scope == scope }) {
          page(document, state)
        }
      }
      .navigationTitle(state.title)
      .onChange(of: state.documents, initial: true) { _, documents in
        for document in documents { follow(document) }
      }
    }
    .navigationTitle("")
    .onChange(of: scenePhase) { if scenePhase != .active { pushAll() } }
    .onDisappear { pushAll() }
  }

  private func page(_ document: NotesDocument, _ state: NotesPageTopic.State) -> some View {
    VStack(spacing: 0) {
      // As tall as it is, and scrolled where the text is so large that nothing would be left to
      // write in.
      ScrollView {
        head(document, state).onGeometryChange(for: CGFloat.self) {
          $0.size.height
        } action: {
          headHeight = $0
        }
      }
      .scrollBounceBehavior(.basedOnSize)
      .frame(maxHeight: headHeight)
      .layoutPriority(1)
      editor(document).frame(minHeight: 120)
    }
    .toolbar {
      if isTyping {
        ToolbarItem(placement: .confirmationAction) {
          Button(state.done) { isTyping = false }.accessibilityIdentifier("notes.done")
        }
      }
    }
  }

  private func head(_ document: NotesDocument, _ state: NotesPageTopic.State) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2_5) {
      RycoSegmentedControl(
        state.documents.map { RycoChoice($0.label, value: $0.scope) }, selection: $scope
      )
      .accessibilityIdentifier("notes.scope")
      status(document, state)
      if let choice = document.choice { choiceCard(choice, document.scope) }
    }
    .padding(.horizontal, .ryco.pageInset)
    .padding(.vertical, .ryco.x3)
  }

  private func status(_ document: NotesDocument, _ state: NotesPageTopic.State) -> some View {
    RycoFlow(spacing: .ryco.x2) {
      Text("\(state.place) · \(document.status)")
        .rycoFont(.label)
        .foregroundStyle(document.isProblem ? .ryco.dangerForeground : .ryco.foregroundMuted)
        .accessibilityLabel(document.status)
        .accessibilityIdentifier("notes.status")
      if let retry = document.retry {
        Button(retry) {
          core.send(
            NotesRefreshCommand(
              environmentId: topic.environmentId, projectId: topic.projectId,
              worktreeId: topic.worktreeId))
        }
        .buttonStyle(.rycoRowAction)
        .accessibilityIdentifier("notes.retry")
      }
    }
    .padding(.horizontal, .ryco.x1)
  }

  private func choiceCard(_ choice: NotesChoice, _ scope: NotesScope) -> some View {
    RycoNotice(choice.detail, title: choice.title, tone: .warning) {
      VStack(alignment: .leading, spacing: .ryco.x2) {
        DisclosureGroup(choice.otherTitle, isExpanded: $showsOther) {
          ScrollView {
            Text(choice.other)
              .rycoFont(.footnote)
              .frame(maxWidth: .infinity, alignment: .leading)
              .textSelection(.enabled)
          }
          .frame(maxHeight: 140)
          .accessibilityIdentifier("notes.other")
        }
        .rycoFont(.footnote, .medium)
        .tint(.ryco.icon)
        RycoFlow(spacing: .ryco.x2) {
          Button(choice.keep) {
            Task {
              await fields[scope].push()
              await core.attempt(
                NotesKeepMineCommand(
                  environmentId: topic.environmentId, projectId: topic.projectId,
                  worktreeId: topic.worktreeId, scope: scope))
            }
          }
          .buttonStyle(.rycoNotice(isPrimary: true))
          .accessibilityIdentifier("notes.keep")
          Button(choice.discard) {
            Task {
              await fields[scope].push()
              await core.attempt(
                NotesDiscardMineCommand(
                  environmentId: topic.environmentId, projectId: topic.projectId,
                  worktreeId: topic.worktreeId, scope: scope))
            }
          }
          .buttonStyle(.rycoNotice())
          .accessibilityIdentifier("notes.discard")
        }
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("notes.choice")
  }

  @ViewBuilder private func editor(_ document: NotesDocument) -> some View {
    @Bindable var field = fields[document.scope]
    if field.isReady {
      TextEditor(text: $field.text)
        .rycoFont(.body, leading: .relaxed)
        .foregroundStyle(.ryco.foreground)
        .tint(.ryco.accent)
        .scrollContentBackground(.hidden)
        .focused($isTyping)
        .disabled(!document.canEdit)
        .scrollDismissesKeyboard(.interactively)
        .overlay(alignment: .topLeading) {
          if field.text.isEmpty {
            Text(document.placeholder)
              .rycoFont(.body, leading: .relaxed)
              .foregroundStyle(.ryco.placeholder)
              // Where the editor starts its own text.
              .padding(.horizontal, 5)
              .padding(.vertical, 8)
              .allowsHitTesting(false)
              .accessibilityHidden(true)
          }
        }
        .padding(.horizontal, .ryco.pageInset - 5)
        .accessibilityLabel(document.accessibilityLabel)
        .accessibilityIdentifier("notes.text")
        // Each document has its own cursor and undo.
        .id(document.scope)
    } else {
      Spacer()
    }
  }

  private func follow(_ document: NotesDocument) {
    let scope = document.scope
    fields[scope].update(document) { [core, topic] text, revision in
      // Nothing to say when the core is not there: the field keeps the text and hands it over again.
      let answer = try? await core.run(
        NotesWriteCommand(
          environmentId: topic.environmentId, projectId: topic.projectId,
          worktreeId: topic.worktreeId, scope: scope, text: text, textRevision: revision))
      return answer.map { ($0.text, $0.textRevision) }
    }
  }

  private func pushAll() {
    let fields = fields
    Task {
      await fields.worktree.push()
      await fields.project.push()
    }
  }
}
