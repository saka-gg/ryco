import RycoRuntime
import SwiftUI

extension View {
  /// Asks what the core has to know before a send, a stop or a switch goes on, one question at a
  /// time. Once for the app: a question can outlive the chat it came from.
  func composerQuestions() -> some View { modifier(ComposerQuestions()) }

  /// Shows the question while this stack is the one on top: an alert from below a sheet would close
  /// the sheet.
  /// The same goes for a card a screen shows over itself, which has this modifier too.
  func composerQuestionAlert(on stage: Stage, isInCard: Bool = false) -> some View {
    modifier(ComposerQuestionAlert(stage: stage, isInCard: isInCard))
  }
}

private struct ComposerQuestions: ViewModifier {
  @Environment(RycoCore.self) private var core
  @State private var store: TopicStore<ComposerQuestionsTopic>?
  @State private var asked = AskedQuestion()

  func body(content: Content) -> some View {
    let open = store?.lists.open.rows.map(\.value) ?? []
    content
      .environment(asked)
      .onAppear { store = store ?? core.subscribe(to: ComposerQuestionsTopic()) }
      .onChange(of: open, initial: true) { asked.update(open: open, core: core) }
  }
}

private struct ComposerQuestionAlert: ViewModifier {
  let stage: Stage
  let isInCard: Bool

  @Environment(AskedQuestion.self) private var asked: AskedQuestion?
  @Environment(Router.self) private var router

  func body(content: Content) -> some View {
    content.rycoAlert(
      asked?.question?.title ?? "", isPresented: isPresented, presenting: asked?.question
    ) { question in
      ForEach(question.choices, id: \.id) { choice in
        Button(choice.label, role: choice.role.button) { asked?.answer(question, choice.id) }
      }
    } message: {
      Text($0.message)
    }
  }

  private var isOnTop: Bool { router.top === stage && stage.hasCard == isInCard }

  private var isPresented: Binding<Bool> {
    Binding {
      asked?.isAsking == true && isOnTop
    } set: {
      // Not when the sheet it was shown on went away: the stack below asks again.
      if !$0, isOnTop { asked?.close() }
    }
  }
}

@MainActor @Observable private final class AskedQuestion {
  /// Stays while its alert closes, and is not asked twice while the answer is on its way.
  private(set) var question: ComposerQuestion?
  private(set) var isAsking = false
  /// An alert that is still closing keeps the next one from opening.
  @ObservationIgnored private var isClosing = false
  @ObservationIgnored private var answered: Set<String> = []
  @ObservationIgnored private var open: [ComposerQuestion] = []
  @ObservationIgnored private var core: RycoCore?

  func update(open: [ComposerQuestion], core: RycoCore) {
    (self.open, self.core) = (open, core)
    // Nobody waits for this answer any more.
    if isAsking, !open.contains(where: { $0.id == question?.id }) { close() }
    askNext()
  }

  func close() {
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
      let next = open.first(where: { !answered.contains($0.id) })
    else { return }
    question = next
    isAsking = true
  }

  func answer(_ question: ComposerQuestion, _ choice: String?) {
    guard answered.insert(question.id).inserted else { return }
    core?.send(ComposerAnswerQuestionCommand(id: question.id, choice: choice), orSay: "Not answered")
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
