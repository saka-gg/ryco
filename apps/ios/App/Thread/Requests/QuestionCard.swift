import RycoDesign
import RycoRuntime
import SwiftUI

/// Questions the agent waits on. The core keeps the draft, so it is there again when the chat is
/// opened the next time.
struct QuestionCard: View {
  let question: ThreadQuestion

  @Environment(ThreadActions.self) private var actions

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      CardTitle(question.title, color: .ryco.accentStrong)
      if let hint = question.hint {
        Text(hint).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x1)
      }
      ForEach(question.fields, id: \.id) { field in
        QuestionField(field: field, requestId: question.id)
          .padding(.top, .ryco.x3)
      }
      .disabled(!question.editable)
      if let note = question.note {
        Text(note).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x2)
      }
      CardError(text: question.error)
      Button(question.submitting ? "Sending…" : "Submit") { actions.submitAnswers(question.id) }
        .buttonStyle(.rycoDecision(isPrimary: true))
        .disabled(!question.canSubmit)
        .padding(.top, .ryco.x4)
        .accessibilityIdentifier("thread.question.submit")
      if question.canDismiss {
        CardPlainButton("Dismiss") { actions.dismissQuestion(question.id) }
      }
    }
    .rycoPromptCard(.accent)
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x1_5)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("thread.question")
  }
}

private struct QuestionField: View {
  let field: ThreadQuestionField
  let requestId: String

  @Environment(ThreadActions.self) private var actions
  @Environment(\.openURL) private var openURL

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !field.header.isEmpty {
        Text(field.header).rycoFont(.label, .medium).foregroundStyle(.ryco.foregroundMuted)
      }
      Text(field.question).rycoFont(.body)
      if let link = field.link, let url = URL(string: link) {
        Button { openURL(url) } label: {
          Text(link).rycoFont(.footnote).foregroundStyle(.ryco.accentStrong)
            .multilineTextAlignment(.leading)
            .frame(minHeight: 44)
        }
        .buttonStyle(.rycoPress)
        .accessibilityAddTraits(.isLink)
      }
      if !field.options.isEmpty {
        VStack(spacing: .ryco.x2) {
          ForEach(field.options, id: \.label) { option($0) }
        }
        .padding(.top, .ryco.x2)
      }
      if let answer = field.customAnswer {
        AnswerField(answer: answer, placeholder: field.customPlaceholder) {
          actions.write($0, for: field.id, of: requestId)
        }
        .padding(.top, .ryco.x2)
      }
    }
  }

  private func option(_ option: ThreadQuestionOption) -> some View {
    Button { actions.choose(option.label, for: field.id, of: requestId) } label: {
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(option.label).rycoFont(.footnote, .medium)
        if !option.description.isEmpty, option.description != option.label {
          Text(option.description).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        }
      }
      .multilineTextAlignment(.leading)
      .padding(.horizontal, .ryco.x3)
      .padding(.vertical, .ryco.x2_5)
      .frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
      .rycoSurface(
        option.selected ? .ryco.primary.opacity(0.1) : .ryco.card,
        border: option.selected ? .ryco.primary : .ryco.border, radius: .control)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .accessibilityAddTraits(option.selected ? .isSelected : [])
    .accessibilityIdentifier("thread.question.option")
  }
}

/// A written answer. Each change goes to the core, which answers with the draft; what is typed
/// meanwhile is newer than that answer and stays.
private struct AnswerField: View {
  let answer: String
  let placeholder: String
  let write: (String) -> Void

  @State private var text = ""
  @State private var onTheirWay: [String] = []

  var body: some View {
    TextField(
      placeholder, text: $text, prompt: Text(placeholder).foregroundStyle(.ryco.placeholder),
      axis: .vertical
    )
    .textFieldStyle(.plain)
    .rycoFont(.body)
    .lineLimit(1...5)
    .padding(.horizontal, .ryco.x3)
    .padding(.vertical, .ryco.x2)
    .rycoSurface(.ryco.input, border: .ryco.inputBorder, radius: .control)
    .accessibilityIdentifier("thread.question.answer")
    .onAppear { text = answer }
    .onChange(of: text) {
      guard text != onTheirWay.last ?? answer else { return }
      onTheirWay.append(text)
      write(text)
    }
    .onChange(of: answer) {
      if let index = onTheirWay.firstIndex(of: answer) {
        onTheirWay.removeSubrange(...index)
      } else {
        // Not from here: an option took its place, or the draft was sent.
        onTheirWay = []
        text = answer
      }
    }
  }
}
