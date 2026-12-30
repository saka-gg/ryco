import SwiftUI
import Testing

@testable import Ryco
@testable import RycoRuntime

@MainActor @Suite struct LatestTopicReaderTests {
  /// Several changes within one frame, and answers before SwiftUI has read the view again: it
  /// tells an `onChange` of neither.
  @Test func showsTheLastTopicHoweverFastTheyChange() async throws {
    let scripted = try ScriptedCore(
      """
      topics["connection.machine"] =
        { state: { loading: false, page: null, iconChoices: [] }, lists: {} };
      """)
    await scripted.core.start()
    let screen = Screen()
    let window = try TestWindow(Host(screen: screen).environment(scripted.core))
    defer { window.close() }

    for round in 0..<60 {
      for letter in 0..<5 {
        screen.environmentID = "\(round) \(letter)"
        // From within one frame to over several.
        try await Task.sleep(for: .microseconds(round * 500))
      }
      try await eventually("Round \(round) stayed at \(screen.shown ?? "nothing").") {
        screen.shown == screen.environmentID
      }
    }
  }

  /// Asking happens while the view is read, which must not ask again.
  @Test func asksOnceForATopic() async throws {
    let scripted = try ScriptedCore()
    await scripted.core.start()
    let screen = Screen()
    screen.environmentID = "a"
    let window = try TestWindow(Host(screen: screen).environment(scripted.core))
    defer { window.close() }

    for (index, id) in ["a", "b"].enumerated() {
      screen.environmentID = id
      try await Task.sleep(for: .milliseconds(200))
      let value = "{ state: { loading: \(index == 0), page: null, iconChoices: [] }, lists: {} }"
      for _ in 0..<3 {
        try await scripted.play("snapshot('connection.machine', \(value)); ''")
        try await Task.sleep(for: .milliseconds(100))
      }
      #expect(screen.shown == id)
      #expect(try await scripted.count(of: "connection.machine") == index + 1)
    }
  }

  @MainActor @Observable final class Screen {
    var environmentID = ""
    @ObservationIgnored var shown: String?
  }

  private struct Host: View {
    let screen: Screen

    var body: some View {
      LatestTopicReader(topic: ConnectionMachineTopic(environmentId: screen.environmentID)) {
        // Said here: an `onChange` would miss some as well.
        let _ = screen.shown = $0?.topic.environmentId
        Text(screen.shown ?? "")
      }
    }
  }
}
