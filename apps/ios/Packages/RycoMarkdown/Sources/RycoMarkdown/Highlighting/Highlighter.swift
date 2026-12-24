import Foundation
import os

/// Colors code. All grammar work happens on one queue, in short turns, so blocks of several
/// replies share it. Call it from a worker, never from the main thread: a language's first use
/// takes tens of milliseconds.
final class Highlighter: Sendable {
  static let shared = Highlighter()

  /// How many lines are colored before another block may have a turn.
  private static let turn = 20
  /// A line this long is minified or data. It stays plain, as in the Expo app.
  static let longestLine = 1000

  private let queue = DispatchQueue(label: "ryco.markdown.highlighter", qos: .userInitiated)
  /// Only used on `queue`.
  nonisolated(unsafe) private var library: GrammarLibrary?

  private let loaded = OSAllocatedUnfairLock<Set<String>>(initialState: [])

  private init() {}

  /// Loads the grammars most replies need, so the first block with one appears in color sooner.
  func warmUp(languages: [String] = ["typescript", "bash", "json", "diff"]) {
    for language in languages {
      queue.async { [self] in
        let line = Array("const a = { b: \"c\" } // d\n".utf8)
        _ = grammar(language)?.tokenize(line[...], state: nil)
      }
    }
  }

  private func grammar(_ language: String) -> Grammar? {
    if library == nil { library = GrammarLibrary() }
    defer { loaded.withLock { _ = $0.insert(language) } }
    return library?.grammar(language)
  }

  /// The tokens of one block while it grows. Owned by whoever lays the block out.
  final class Session {
    private(set) var lines: [[CodeToken]] = []
    /// How many lines are complete, so their tokens are final.
    private(set) var settledCount = 0

    private let language: String
    private var offset = 0
    private var ruleStack: RuleStack?
    /// Where the last complete line began, to go back there.
    private var last: (offset: Int, ruleStack: RuleStack?)?
    private var hasStarted = false

    init(language: String) { self.language = language }

    /// Makes the session ready for code that shares only its first `count` bytes with the last.
    /// The two backticks of a closing fence are code until the third arrives, so a growing block
    /// does lose its last line.
    ///
    /// - Returns: false when that is too far back.
    func rewind(to count: Int) -> Bool {
      if count >= offset { return true }
      guard let last, count >= last.offset else { return false }
      (offset, ruleStack) = last
      self.last = nil
      settledCount -= 1
      return true
    }

    /// Colors `code`, which continues the code of the last call, until `deadline`.
    ///
    /// - Returns: whether everything is colored, as far as it can be.
    func update(_ code: [UInt8], until deadline: ContinuousClock.Instant) -> Bool {
      if !hasStarted {
        hasStarted = true
        // The first use of a language takes longest, so the code is shown before it is colored.
        let highlighter = Highlighter.shared
        if !highlighter.loaded.withLock({ [language] in $0.contains(language) }) {
          highlighter.warmUp(languages: [language])
          return false
        }
      }
      lines.removeSubrange(settledCount...)
      while true {
        let isComplete = Highlighter.shared.queue.sync {
          guard let grammar = Highlighter.shared.grammar(language) else { return true }
          return advance(code, grammar)
        }
        if isComplete { return true }
        if ContinuousClock.now > deadline { return false }
      }
    }

    private func advance(_ code: [UInt8], _ grammar: Grammar) -> Bool {
      for _ in 0..<Highlighter.turn {
        let end = code[offset...].firstIndex(of: .newline)
        let line = code[offset..<(end ?? code.endIndex)]
        var next = ruleStack
        if line.isEmpty {
          lines.append([])
        } else if Self.length(line) >= Highlighter.longestLine {
          // Like Shiki, which goes on after it as if it were not there.
          lines.append([])
        } else {
          let result = grammar.tokenize(line + [.newline], state: ruleStack)
          lines.append(result.tokens)
          next = result.state
        }
        guard let end else { return true }
        last = (offset, ruleStack)
        ruleStack = next
        offset = end + 1
        settledCount += 1
      }
      return false
    }

    /// In UTF-16 units, as the other clients count.
    private static func length(_ line: ArraySlice<UInt8>) -> Int {
      if line.count < Highlighter.longestLine { return line.count }
      return line.reduce(0) { $0 + ($1 & 0xc0 == 0x80 ? 0 : $1 >= 0xf0 ? 2 : 1) }
    }
  }
}
