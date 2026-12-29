import Observation
import RycoRuntime
import SwiftUI

/// The fixed labels of the Tasks screens, in the person's language.
@MainActor @Observable @dynamicMemberLookup final class TaskWords {
  fileprivate var words: TasksWordsTopic.State

  fileprivate init(_ words: TasksWordsTopic.State) { self.words = words }

  subscript(dynamicMember word: KeyPath<TasksWordsTopic.State, String>) -> String {
    words[keyPath: word]
  }
}

/// Shows its content once the labels are there, which is at once, and gives them to it.
struct TaskWordsReader<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    TopicReader(TasksWordsTopic()) { _, words in Holder(words: words, content: content) }
  }

  private struct Holder: View {
    let words: TasksWordsTopic.State
    let content: Content
    /// One object as long as the screen lives: a new one would draw every row again.
    @State private var held: TaskWords

    init(words: TasksWordsTopic.State, content: Content) {
      self.words = words
      self.content = content
      _held = State(initialValue: TaskWords(words))
    }

    var body: some View {
      content.environment(held).onChange(of: words) { held.words = words }
    }
  }
}
