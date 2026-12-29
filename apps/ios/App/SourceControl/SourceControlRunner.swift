import Observation
import RycoDesign
import RycoRuntime
import SwiftUI

/// The checkout source control works in: a project's own folder, or one of its worktrees.
struct SourceControlPlace: Hashable, Sendable {
  var environmentId: String
  var projectId: String
  var worktreeId: String?

  var status: SourceControlStatusTopic {
    SourceControlStatusTopic(
      environmentId: environmentId, projectId: projectId, worktreeId: worktreeId)
  }

  var refresh: SourceControlRefreshCommand {
    SourceControlRefreshCommand(
      environmentId: environmentId, projectId: projectId, worktreeId: worktreeId)
  }
}

/// Runs one action at a time, asks what the machine's owner has to decide first, and keeps how the
/// last one went.
@MainActor @Observable final class SourceControlRunner {
  struct Question: Identifiable {
    let action: SourceControlActionId
    let message: String
    let confirmation: SourceControlConfirmation
    var id: String { action.rawValue }
  }

  private(set) var isBusy = false
  private(set) var error: String?
  private(set) var done: SourceControlMessage?
  var question: Question?

  func run(
    _ action: SourceControlActionId, message: String = "", choice: SourceControlChoice? = nil,
    branch: String? = nil, in place: SourceControlPlace, on core: RycoCore
  ) {
    guard !isBusy else { return }
    isBusy = true
    (error, done) = (nil, nil)
    Task {
      defer { isBusy = false }
      do throws(CommandError<SourceControlRunCommand.Failure>) {
        let result = try await core.run(
          SourceControlRunCommand(
            environmentId: place.environmentId, projectId: place.projectId,
            worktreeId: place.worktreeId, action: action, message: message,
            branch: branch, choice: choice))
        if let confirmation = result.confirmation {
          question = Question(action: action, message: message, confirmation: confirmation)
        }
        done = result.done
      } catch {
        if case .cancelled = error { return }
        self.error = error.message
      }
    }
  }
}

extension View {
  /// Asks before the default branch takes a push or a pull request.
  func sourceControlQuestion(
    _ runner: SourceControlRunner, in place: SourceControlPlace, on core: RycoCore
  ) -> some View {
    let isPresented = Binding {
      runner.question != nil
    } set: {
      if !$0 { runner.question = nil }
    }
    func answer(_ question: SourceControlRunner.Question, _ choice: SourceControlChoice) {
      runner.run(
        question.action, message: question.message, choice: choice,
        branch: question.confirmation.branch, in: place, on: core)
    }
    return rycoAlert(
      runner.question?.confirmation.title ?? "", isPresented: isPresented,
      presenting: runner.question
    ) { question in
      if let feature = question.confirmation.featureLabel {
        Button(feature) { answer(question, .feature) }
      }
      Button(question.confirmation.continueLabel) {
        answer(question, .continue)
      }
      Button(question.confirmation.cancelLabel, role: .cancel) {}
    } message: { question in
      Text(question.confirmation.detail)
    }
  }
}

/// How the last action went: what it did, or the machine's sentence on why it did not.
struct SourceControlOutcome: View {
  let runner: SourceControlRunner

  var body: some View {
    if let error = runner.error {
      RycoErrorBanner(error).accessibilityIdentifier("git.error")
    } else if let done = runner.done {
      VStack(alignment: .leading, spacing: .ryco.x1) {
        Text(done.title).rycoFont(.footnote, .bold).foregroundStyle(.ryco.foreground)
        if !done.detail.isEmpty {
          Text(done.detail).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.ryco.x3_5)
      .background(.ryco.subtle, in: .ryco(.control))
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("git.done")
    }
  }
}
