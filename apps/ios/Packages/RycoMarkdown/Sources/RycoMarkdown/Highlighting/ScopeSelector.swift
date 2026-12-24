/// A TextMate scope selector, such as `L:meta.tag - (comment, string)`: when an injected grammar
/// applies.
struct ScopeSelector {
  /// Which wins when an injection and the grammar match at the same place.
  enum Priority: Int { case left = -1, normal = 0, right = 1 }

  private indirect enum Matcher {
    /// Scopes that appear in this order, not necessarily next to each other.
    case path([String])
    case not(Matcher)
    case all([Matcher])
    case any([Matcher])
  }

  let priority: Priority
  private let matcher: Matcher

  /// The comma-separated selectors of `text`.
  static func parse(_ text: String) -> [ScopeSelector] {
    var parser = Parser(text)
    return parser.selectors()
  }

  func matches(_ scopes: [String]) -> Bool { Self.matches(matcher, scopes) }

  private static func matches(_ matcher: Matcher, _ scopes: [String]) -> Bool {
    switch matcher {
    case .path(let names):
      var next = 0
      return names.allSatisfy { name in
        while next < scopes.count {
          defer { next += 1 }
          if scope(scopes[next], isWithin: name) { return true }
        }
        return false
      }
    case .not(let inner): return !matches(inner, scopes)
    case .all(let parts): return parts.allSatisfy { matches($0, scopes) }
    case .any(let parts): return parts.contains { matches($0, scopes) }
    }
  }

  /// `string.quoted.double` is within `string` and `string.quoted`.
  static func scope(_ scope: String, isWithin pattern: String) -> Bool {
    let scope = scope.utf8
    let pattern = pattern.utf8
    guard scope.starts(with: pattern) else { return false }
    return scope.count == pattern.count || scope.dropFirst(pattern.count).first == UInt8(ascii: ".")
  }

  private struct Parser {
    private var tokens: ArraySlice<String>

    init(_ text: String) {
      var tokens: [String] = []
      var word = ""
      func flush() {
        if !word.isEmpty { tokens.append(word) }
        word = ""
      }
      for character in text {
        if character.isLetter || character.isNumber || character == "_" || character == "."
          || character == ":" || (character == "-" && !word.isEmpty)
        {
          word.append(character)
          if word == "L:" || word == "R:" { flush() }
        } else {
          flush()
          if ",|-()".contains(character) { tokens.append(String(character)) }
        }
      }
      flush()
      self.tokens = tokens[...]
    }

    mutating func selectors() -> [ScopeSelector] {
      var result: [ScopeSelector] = []
      while let token = tokens.first {
        var priority = Priority.normal
        if token == "L:" || token == "R:" {
          priority = token == "L:" ? .left : .right
          tokens.removeFirst()
        }
        result.append(ScopeSelector(priority: priority, matcher: conjunction()))
        guard tokens.first == "," else { break }
        tokens.removeFirst()
      }
      return result
    }

    private mutating func conjunction() -> Matcher {
      var parts: [Matcher] = []
      while let part = operand() { parts.append(part) }
      return .all(parts)
    }

    private mutating func operand() -> Matcher? {
      guard let token = tokens.first else { return nil }
      if token == "-" {
        tokens.removeFirst()
        return operand().map(Matcher.not) ?? .any([])
      }
      if token == "(" {
        tokens.removeFirst()
        var parts = [conjunction()]
        while tokens.first == "|" || tokens.first == "," {
          tokens.removeFirst()
          parts.append(conjunction())
        }
        if tokens.first == ")" { tokens.removeFirst() }
        return .any(parts)
      }
      var names: [String] = []
      while let name = tokens.first, let first = name.first,
        first.isLetter || first.isNumber || "._:".contains(first)
      {
        names.append(name)
        tokens.removeFirst()
      }
      return names.isEmpty ? nil : .path(names)
    }
  }
}
