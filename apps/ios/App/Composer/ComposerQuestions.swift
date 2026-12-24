import RycoRuntime
import SwiftUI

extension View {
  /// Asks what the core has to know before a send, a stop or a switch goes on, one question at a
  /// time. Once for the app: a question can outlive the chat it came from.
  func composerQuestions() -> some View { modifier(ComposerQuestions()) }
}

private struct ComposerQuestions: ViewModifier {
  @Environment(RycoCore.self) private var core
  @State private var store: TopicStore<ComposerQuestionsTopic>?
  /// Stays while its alert closes, and is not asked twice while the answer is on its way.
  @State private var question: ComposerQuestion?
  @State private var isAsking = false
  /// An alert that is still closing keeps the next one from opening.
  @State private var isClosing = false
  @State private var answered: Set<String> = []

  func body(content: Content) -> some View {
    let open = store?.lists.open.rows.map(\.value) ?? []
    content
      .onAppear { store = store ?? core.subscribe(to: ComposerQuestionsTopic()) }
      .onChange(of: open, initial: true) {
        // Nobody waits for this answer any more.
        if isAsking, !open.contains(where: { $0.id == question?.id }) { close() }
        askNext()
      }
      .rycoAlert(
        question?.title ?? "", isPresented: Binding { isAsking } set: { if !$0 { close() } },
        presenting: question
      ) { question in
        ForEach(question.choices, id: \.id) { choice in
          Button(choice.label, role: choice.role.button) { answer(question, choice.id) }
        }
      } message: {
        Text($0.message)
      }
  }

  private func close() {
    guard isAsking else { return }
    (isAsking, isClosing) = (false, true)
    let closed = question
    Task {
      try? await Task.sleep(for: .milliseconds(400))
      // Closed by the system, without a choice: a chosen answer is in by now.
      if let closed { answer(closed, nil) }
      isClosing = false
      askNext()
    }
  }

  private func askNext() {
    guard !isAsking, !isClosing,
      let next = store?.lists.open.rows.first(where: { !answered.contains($0.value.id) })
    else { return }
    question = next.value
    isAsking = true
  }

  private func answer(_ question: ComposerQuestion, _ choice: String?) {
    guard answered.insert(question.id).inserted else { return }
    Task { _ = try? await core.run(ComposerAnswerQuestionCommand(id: question.id, choice: choice)) }
  }
}

extension ComposerQuestionRole {
  fileprivate var button: ButtonRole? {
    switch self {
    case .default: nil
    case .cancel: .cancel
    case .destructive: .destructive
    }
  }
}
