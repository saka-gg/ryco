import Testing

@testable import RycoTerminal

/// What a screen would have been told.
@MainActor private final class Listener {
  let player = TerminalPlayer()
  private(set) var pictures: [TerminalEmulator?] = []
  private(set) var progress: [Int] = []
  private(set) var replies: [String] = []

  init() {
    player.onPicture = { [unowned self] in pictures.append($0) }
    player.onProgress = { [unowned self] in progress.append($0) }
    player.onReply = { [unowned self] in replies.append("\($0): \($1)") }
    player.reset(palette: .forTests)
  }

  var text: String? { pictures.last.flatMap { $0?.wholeText } }

  func wait(_ condition: () -> Bool) async throws {
    let end = ContinuousClock.now + .seconds(20)
    while !condition() {
      try #require(ContinuousClock.now < end)
      try await Task.sleep(for: .milliseconds(2))
    }
  }
}

private func step(_ number: Int, _ kind: TerminalStep.Kind, in terminal: String = "a")
  -> TerminalStep
{
  TerminalStep(number: number, terminal: terminal, kind: kind)
}

@MainActor struct PlayerTests {
  @Test func readsNothingBeforeItKnowsItsSize() async throws {
    let listener = Listener()
    listener.player.show("a")
    listener.player.add([step(1, .replace("early"))])
    try await Task.sleep(for: .milliseconds(30))
    #expect(listener.progress.isEmpty)
    listener.player.resize(columns: 20, rows: 4)
    try await listener.wait { listener.progress == [1] }
    #expect(listener.text == "early")
  }

  @Test func readsInOrder() async throws {
    let listener = Listener()
    listener.player.resize(columns: 40, rows: 4)
    listener.player.show("a")
    for number in 1...200 { listener.player.add([step(number, .write("\(number)\r\n"))]) }
    try await listener.wait { listener.progress.last == 200 }
    #expect(listener.text == (1...200).map(String.init).joined(separator: "\n"))
    #expect(listener.progress == listener.progress.sorted())
  }

  /// Old output asks its old questions again; only the running program waits for an answer.
  @Test func answersOnlyWhatIsAskedNow() async throws {
    let listener = Listener()
    listener.player.resize(columns: 20, rows: 4)
    listener.player.add([step(1, .replace("\u{1B}[6n"))])
    listener.player.add([step(2, .write("\u{1B}[5n"), in: "b")])
    try await listener.wait { listener.progress.last == 2 }
    #expect(listener.replies == ["b: \u{1B}[0n"])
  }

  @Test func showsOneTerminalAndKeepsTheOthers() async throws {
    let listener = Listener()
    listener.player.resize(columns: 20, rows: 4)
    listener.player.show("a")
    listener.player.add([step(1, .replace("one")), step(2, .replace("two"), in: "b")])
    try await listener.wait { listener.text == "one" }
    listener.player.show("b")
    try await listener.wait { listener.text == "two" }
    listener.player.add([step(3, .clear, in: "b")])
    try await listener.wait { listener.text == "" }
    listener.player.add([step(4, .forget, in: "b")])
    try await listener.wait { listener.pictures.last.map { $0 == nil } ?? false }
    listener.player.show("a")
    try await listener.wait { listener.text == "one" }
  }

  @Test func aNewStartForgetsEverything() async throws {
    let listener = Listener()
    listener.player.resize(columns: 20, rows: 4)
    listener.player.show("a")
    listener.player.add([step(1, .replace("old"))])
    listener.player.reset(palette: .forTests)
    try await listener.wait { listener.pictures.last.map { $0 == nil } ?? false }
    #expect(listener.progress.isEmpty)
    listener.player.add([step(1, .replace("new"))])
    try await listener.wait { listener.text == "new" }
  }

  /// A program that draws a whole frame at once is not shown halfway, unless it never ends it.
  @Test func waitsForTheEndOfAFrame() async throws {
    let listener = Listener()
    listener.player.resize(columns: 20, rows: 4)
    listener.player.show("a")
    listener.player.add([step(1, .replace("before"))])
    try await listener.wait { listener.text == "before" }
    listener.player.add([step(2, .write("\u{1B}[?2026h\u{1B}[2J\u{1B}[Hhalf"))])
    try await listener.wait { listener.progress.last == 2 }
    #expect(listener.text == "before")
    listener.player.add([step(3, .write(" and whole\u{1B}[?2026l"))])
    try await listener.wait { listener.progress.last == 3 }
    #expect(listener.text == "half and whole")
    listener.player.add([step(4, .write("\u{1B}[?2026h\u{1B}[2J\u{1B}[Hstuck"))])
    try await listener.wait { listener.text == "stuck" }
  }
}
