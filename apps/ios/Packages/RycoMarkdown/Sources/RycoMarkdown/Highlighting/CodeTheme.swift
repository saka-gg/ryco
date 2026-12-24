/// How a piece of code looks, in both appearances. Resolving both at once lets a block follow the
/// system's appearance without being tokenized again.
struct CodeStyle: Hashable, Sendable {
  struct FontTraits: OptionSet, Hashable, Sendable {
    let rawValue: UInt8
    static let italic = FontTraits(rawValue: 1)
    static let bold = FontTraits(rawValue: 2)
    static let underline = FontTraits(rawValue: 4)
    static let strikethrough = FontTraits(rawValue: 8)
  }

  /// `0xRRGGBBAA`
  var light: UInt32
  var dark: UInt32
  var lightTraits: FontTraits = []
  var darkTraits: FontTraits = []
}

/// A VS Code color theme's rules for scopes, looked up the way vscode-textmate does.
final class CodeTheme {
  struct Style {
    var color: UInt32?
    var traits: CodeStyle.FontTraits?
  }

  private struct Rule {
    var depth: Int
    /// From the nearest parent outward; ">" means the next one must be the direct parent.
    var parents: [String]
    var style: Style

    mutating func overwrite(depth: Int, style: Style) {
      self.depth = depth
      self.style.color = style.color ?? self.style.color
      self.style.traits = style.traits ?? self.style.traits
    }
  }

  /// A trie over the dot-separated parts of a scope name.
  private final class Node {
    var main: Rule
    var withParents: [Rule]
    var children: [Substring: Node] = [:]

    init(main: Rule, withParents: [Rule]) {
      self.main = main
      self.withParents = withParents
    }

    func insert(_ parts: ArraySlice<Substring>, depth: Int, parents: [String], style: Style) {
      if let head = parts.first {
        let child = children[head] ?? Node(main: main, withParents: withParents)
        children[head] = child
        child.insert(parts.dropFirst(), depth: depth + 1, parents: parents, style: style)
      } else if parents.isEmpty {
        main.overwrite(depth: depth, style: style)
      } else if let index = withParents.firstIndex(where: { $0.parents == parents }) {
        withParents[index].overwrite(depth: depth, style: style)
      } else {
        let inherited = Style(
          color: style.color ?? main.style.color, traits: style.traits ?? main.style.traits)
        withParents.append(Rule(depth: depth, parents: parents, style: inherited))
      }
    }

    /// Most specific first.
    var candidates: [Rule] {
      // `sorted` is stable, as the original's sort is.
      (withParents + [main]).enumerated().sorted { left, right in
        let order = Node.specificity(left.element, right.element)
        return order == 0 ? left.offset < right.offset : order < 0
      }.map(\.element)
    }

    private static func specificity(_ a: Rule, _ b: Rule) -> Int {
      if a.depth != b.depth { return b.depth - a.depth }
      var i = 0
      var j = 0
      while true {
        if i < a.parents.count, a.parents[i] == ">" { i += 1 }
        if j < b.parents.count, b.parents[j] == ">" { j += 1 }
        guard i < a.parents.count, j < b.parents.count else { break }
        let difference = b.parents[j].utf8.count - a.parents[i].utf8.count
        if difference != 0 { return difference }
        i += 1
        j += 1
      }
      return b.parents.count - a.parents.count
    }
  }

  let foreground: UInt32
  private let root = Node(main: Rule(depth: 0, parents: [], style: Style()), withParents: [])
  private var candidates: [String: [Rule]] = [:]

  init(_ source: Source) {
    foreground = Self.color(source.foreground) ?? 0xff
    var rules: [(scope: String, parents: [String], index: Int, style: Style)] = []
    for (index, entry) in source.settings.enumerated() {
      let style = Style(
        color: entry.settings.foreground.flatMap(Self.color),
        traits: entry.settings.fontStyle.map(Self.traits))
      for selector in entry.scope.names {
        let segments = selector.split(separator: " ").map(String.init)
        guard let scope = segments.last else { continue }
        rules.append((scope, segments.dropLast().reversed(), index, style))
      }
    }
    // The order decides which rule a later one overwrites.
    rules.sort {
      if $0.scope != $1.scope { return $0.scope < $1.scope }
      if $0.parents != $1.parents {
        if $0.parents.count != $1.parents.count { return $0.parents.count < $1.parents.count }
        return $0.parents.lexicographicallyPrecedes($1.parents)
      }
      return $0.index < $1.index
    }
    for rule in rules {
      let parts = rule.scope.split(separator: ".", omittingEmptySubsequences: false)
      root.insert(parts[...], depth: 0, parents: rule.parents, style: rule.style)
    }
  }

  /// The style of `scope` inside `parents` (nearest first), or nil when no rule names it.
  func style(of scope: String, parents: some Sequence<String>) -> Style? {
    let rules = candidates[scope] ?? lookUp(scope)
    return rules.first { Self.matches($0.parents, parents) }?.style
  }

  private func lookUp(_ scope: String) -> [Rule] {
    var node = root
    for part in scope.split(separator: ".", omittingEmptySubsequences: false) {
      guard let child = node.children[part] else { break }
      node = child
    }
    let rules = node.candidates
    candidates[scope] = rules
    return rules
  }

  private static func matches(_ patterns: [String], _ parents: some Sequence<String>) -> Bool {
    if patterns.isEmpty { return true }
    var parents = parents.makeIterator()
    var index = 0
    while index < patterns.count {
      var mustBeDirect = false
      if patterns[index] == ">" {
        index += 1
        mustBeDirect = true
        if index == patterns.count { return false }
      }
      while true {
        guard let parent = parents.next() else { return false }
        if ScopeSelector.scope(parent, isWithin: patterns[index]) { break }
        if mustBeDirect { return false }
      }
      index += 1
    }
    return true
  }

  private static func color(_ hex: String) -> UInt32? {
    var digits = hex.dropFirst()
    if digits.count == 3 { digits = digits.map { "\($0)\($0)" }.joined()[...] }
    guard hex.hasPrefix("#"), let value = UInt32(digits, radix: 16) else { return nil }
    return digits.count == 8 ? value : value << 8 | 0xff
  }

  private static func traits(_ names: String) -> CodeStyle.FontTraits {
    names.split(separator: " ").reduce(into: []) { traits, name in
      switch name {
      case "italic": traits.insert(.italic)
      case "bold": traits.insert(.bold)
      case "underline": traits.insert(.underline)
      case "strikethrough": traits.insert(.strikethrough)
      default: break
      }
    }
  }
}

extension CodeTheme {
  /// A theme as `Scripts/sync-grammars.mjs` writes it.
  struct Source: Decodable {
    struct Entry: Decodable {
      struct Settings: Decodable {
        let foreground: String?
        let fontStyle: String?
      }
      let scope: Scope
      let settings: Settings
    }

    struct Scope: Decodable {
      let names: [String]

      init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let list = try? container.decode([String].self) {
          names = list
        } else {
          names = try container.decode(String.self).split(separator: ",").map(String.init)
        }
      }
    }

    let foreground: String
    let settings: [Entry]
  }
}
