import COniguruma
import Foundation

// A port of vscode-textmate (MIT, Copyright (c) Microsoft Corporation), the tokenizer inside Shiki
// and VS Code: same grammars, same regex engine, same colors. What it adds is sharing. Every
// pattern is compiled once however many rules use it, and remembers where it matches next in the
// current line, so a rule entered in the middle of a line finds most answers ready.

/// A compiled pattern.
final class Regex {
  let handle: OpaquePointer

  init(_ pattern: String) {
    var pattern = pattern
    handle = pattern.withUTF8 { ryco_regex_new($0.baseAddress ?? Self.empty, Int32($0.count)) }
  }

  deinit { ryco_regex_free(handle) }

  private nonisolated(unsafe) static let empty = UnsafePointer(
    UnsafeMutablePointer<UInt8>.allocate(capacity: 1))
}

/// A pattern as a rule uses it. `\A` and `\G` only match when the tokenizer says they may, which is
/// done by compiling a variant that cannot match them.
final class PatternSource {
  /// Which anchors may match, as an index: bit 0 is `\A`, bit 1 is `\G`.
  typealias Anchors = Int

  let source: String
  let hasAnchor: Bool
  let hasBackReferences: Bool

  init(_ pattern: String) {
    var source = ""
    var hasAnchor = false
    var hasBackReferences = false
    var characters = pattern.unicodeScalars.makeIterator()
    while let character = characters.next() {
      guard character == "\\", let next = characters.next() else {
        source.unicodeScalars.append(character)
        continue
      }
      switch next {
      case "z":
        source += "$(?!\\n)(?<!\\n)"
        continue
      case "A", "G": hasAnchor = true
      case "0"..."9": hasBackReferences = true
      default: break
      }
      source.unicodeScalars.append(character)
      source.unicodeScalars.append(next)
    }
    self.source = source
    self.hasAnchor = hasAnchor
    self.hasBackReferences = hasBackReferences
  }

  func resolved(_ anchors: Anchors) -> String {
    hasAnchor ? Self.resolve(source, anchors) : source
  }

  static func resolve(_ source: String, _ anchors: Anchors) -> String {
    var result = ""
    var characters = source.unicodeScalars.makeIterator()
    while let character = characters.next() {
      result.unicodeScalars.append(character)
      guard character == "\\", let next = characters.next() else { continue }
      let isBlocked = (next == "A" && anchors & 1 == 0) || (next == "G" && anchors & 2 == 0)
      result.unicodeScalars.append(isBlocked ? "\u{FFFF}" : next)
    }
    return result
  }
}

/// A rule of a grammar, with its includes resolved to rule ids.
final class Rule {
  typealias ID = Int

  struct Capture {
    let name: ScopeName?
    let contentName: ScopeName?
    /// Tokenizes the captured text again with this rule.
    let rule: ID?
  }

  enum Kind {
    case match(PatternSource, captures: [Capture?])
    case beginEnd(
      begin: PatternSource, beginCaptures: [Capture?],
      end: PatternSource, endCaptures: [Capture?], endLast: Bool)
    case beginWhile(
      begin: PatternSource, beginCaptures: [Capture?],
      while: PatternSource, whileCaptures: [Capture?])
    case group
  }

  let id: ID
  let name: ScopeName?
  let contentName: ScopeName?
  let kind: Kind
  let patterns: [ID]
  let hasMissingPatterns: Bool
  /// By anchors.
  fileprivate var scanners: [Scanner?] = [nil, nil, nil, nil]
  fileprivate var whileScanners: [Regex?] = [nil, nil, nil, nil]
  /// The patterns and whose they are, once resolved.
  fileprivate var collected: [(source: PatternSource, rule: ID)]?

  init(
    id: ID, name: ScopeName?, contentName: ScopeName?, kind: Kind, patterns: [ID] = [],
    hasMissingPatterns: Bool = false
  ) {
    self.id = id
    self.name = name
    self.contentName = contentName
    self.kind = kind
    self.patterns = patterns
    self.hasMissingPatterns = hasMissingPatterns
  }
}

/// Patterns to search for together. The end pattern of a rule can depend on what its begin pattern
/// captured; `end` has room for it.
private struct Scanner {
  enum End { case first, last }

  let regexes: [Regex]
  let rules: [Rule.ID]
  var handles: [OpaquePointer]
  let end: End?
}

/// A scope name, which may contain `$1`.
struct ScopeName {
  let text: String
  let hasCaptures: Bool

  init?(_ text: String?) {
    guard let text, !text.isEmpty else { return nil }
    self.text = text
    hasCaptures = text.contains("$")
  }

  func resolved(_ line: Line, _ captures: [Range<Int>?]) -> String {
    guard hasCaptures else { return text }
    var result = ""
    var rest = text[...]
    while let dollar = rest.firstIndex(of: "$") {
      result += rest[..<dollar]
      rest = rest[dollar...]
      guard let (length, group, command) = Self.reference(rest) else {
        result += "$"
        rest = rest.dropFirst()
        continue
      }
      // A group the pattern does not have stays as written; one that did not match is empty.
      if group < captures.count {
        var value = captures[group].map(line.text)?.drop { $0 == "." } ?? ""
        if command == "downcase" { value = value.lowercased()[...] }
        if command == "upcase" { value = value.uppercased()[...] }
        result += value
      } else {
        result += rest.prefix(length)
      }
      rest = rest.dropFirst(length)
    }
    return result + rest
  }

  /// Reads `$1` or `${1:/downcase}` at the start of `text`.
  private static func reference(_ text: Substring) -> (length: Int, group: Int, command: Substring)?
  {
    let body = text.dropFirst()
    let digits = body.prefix { $0.isASCII && $0.isNumber }
    if let group = Int(digits) { return (1 + digits.count, group, "") }
    guard body.first == "{", let close = body.firstIndex(of: "}") else { return nil }
    let parts = body[body.index(after: body.startIndex)..<close].split(separator: ":/")
    guard parts.count == 2, let group = Int(parts[0]), ["downcase", "upcase"].contains(parts[1])
    else { return nil }
    return (2 + body.distance(from: body.startIndex, to: close), group, parts[1])
  }
}

/// One line of code, with the line break the patterns expect.
struct Line {
  let bytes: ArraySlice<UInt8>
  /// Names the contents for the regexes' memory.
  let id: UInt64

  func text(_ range: Range<Int>) -> String {
    let start = bytes.startIndex
    return String(decoding: bytes[start + range.lowerBound..<start + range.upperBound], as: UTF8.self)
  }
}

/// The scopes at some place in the code, innermost first, with the style they give it. Scopes
/// entered from the same place are the same object.
final class ScopeStack: Sequence {
  let parent: ScopeStack?
  let scope: String
  let style: CodeStyle
  private var children: [String: ScopeStack] = [:]
  /// Which injections apply here, once asked.
  fileprivate var injections: [Injection]?

  init(parent: ScopeStack?, scope: String, style: CodeStyle) {
    self.parent = parent
    self.scope = scope
    self.style = style
  }

  func makeIterator() -> AnyIterator<String> {
    var node: ScopeStack? = self
    return AnyIterator {
      defer { node = node?.parent }
      return node?.scope
    }
  }

  func pushing(_ name: String?, _ grammar: Grammar) -> ScopeStack {
    guard let name else { return self }
    if name.utf8.contains(UInt8(ascii: " ")) {
      return name.split(separator: " ", omittingEmptySubsequences: false)
        .reduce(self) { $0.child(String($1), grammar) }
    }
    return child(name, grammar)
  }

  private func child(_ scope: String, _ grammar: Grammar) -> ScopeStack {
    if let child = children[scope] { return child }
    var style = style
    if let light = grammar.themes.light.style(of: scope, parents: self) {
      style.light = light.color ?? style.light
      style.lightTraits = light.traits ?? style.lightTraits
    }
    if let dark = grammar.themes.dark.style(of: scope, parents: self) {
      style.dark = dark.color ?? style.dark
      style.darkTraits = dark.traits ?? style.darkTraits
    }
    let child = ScopeStack(parent: self, scope: scope, style: style)
    // Deeply nested or strange code must not keep a copy of itself here.
    if grammar.keptScopes < 20_000 {
      grammar.keptScopes += 1
      children[scope] = child
    }
    return child
  }
}

/// The rules that are open at some place in the code.
final class RuleStack {
  let parent: RuleStack?
  let rule: Rule
  /// The end (or while) pattern with what the begin pattern captured filled in.
  let end: String?
  let beginReachedLineEnd: Bool
  let nameScopes: ScopeStack
  let contentScopes: ScopeStack
  // Only meaningful while the line they were set on is tokenized.
  fileprivate var enterPosition: Int
  fileprivate var anchorPosition: Int

  fileprivate init(
    parent: RuleStack?, rule: Rule, end: String? = nil, beginReachedLineEnd: Bool = false,
    nameScopes: ScopeStack, contentScopes: ScopeStack, enterPosition: Int = -1,
    anchorPosition: Int = -1
  ) {
    self.parent = parent
    self.rule = rule
    self.end = end
    self.beginReachedLineEnd = beginReachedLineEnd
    self.nameScopes = nameScopes
    self.contentScopes = contentScopes
    self.enterPosition = enterPosition
    self.anchorPosition = anchorPosition
  }

  fileprivate func with(contentScopes: ScopeStack, end: String? = nil) -> RuleStack {
    RuleStack(
      parent: parent, rule: rule, end: end ?? self.end, beginReachedLineEnd: beginReachedLineEnd,
      nameScopes: nameScopes, contentScopes: contentScopes, enterPosition: enterPosition,
      anchorPosition: anchorPosition)
  }

  fileprivate func forgetPositions() {
    var node: RuleStack? = self
    while let current = node {
      current.enterPosition = -1
      current.anchorPosition = -1
      node = current.parent
    }
  }

  fileprivate func hasSameRule(as other: RuleStack) -> Bool {
    var node: RuleStack? = self
    while let current = node, current.enterPosition == other.enterPosition {
      if current.rule === other.rule { return true }
      node = current.parent
    }
    return false
  }
}

private struct Injection {
  let selector: ScopeSelector
  let rule: Rule
}

/// A piece of a line that looks the same throughout. `end` is a byte offset in the line.
struct CodeToken: Equatable, Sendable {
  var end: Int
  var style: CodeStyle
}

/// The rules of one language, ready to tokenize. Confined to the highlighter's queue.
final class Grammar {
  struct Themes {
    let light: CodeTheme
    let dark: CodeTheme
  }

  let themes: Themes
  fileprivate var keptScopes = 0
  private var lastLine: UInt64 = 0
  /// How many captures being tokenized are inside each other.
  private var captureDepth = 0
  /// The shell grammar goes one deeper for every "<" in a row. Without a limit, a line of them
  /// overflows a worker's stack.
  private static let deepestCapture = 100
  private let root: RawGrammar
  /// Every grammar the language may include, by scope name.
  private let included: [String: RawGrammar]
  private var rules: [Rule?] = []
  private var ruleIDs: [ObjectIdentifier: Rule.ID] = [:]
  private var regexes: [String: Regex] = [:]
  private var injections: [Injection] = []
  private var initial: RuleStack!

  init(_ root: RawGrammar, included: [RawGrammar], themes: Themes) {
    self.root = root
    self.themes = themes
    self.included = Dictionary(included.map { ($0.scopeName, $0) }) { $1 }
    let repository = Repository(root, base: root.root)
    let rule = self.rule(compile(root.root, repository))
    injections = collectInjections(repository)
    let light = themes.light.style(of: root.scopeName, parents: [])
    let dark = themes.dark.style(of: root.scopeName, parents: [])
    let scopes = ScopeStack(
      parent: nil, scope: root.scopeName,
      style: CodeStyle(
        light: light?.color ?? themes.light.foreground, dark: dark?.color ?? themes.dark.foreground,
        lightTraits: light?.traits ?? [], darkTraits: dark?.traits ?? []))
    initial = RuleStack(parent: nil, rule: rule, nameScopes: scopes, contentScopes: scopes)
  }

  // MARK: Rules

  /// The rules an `include` can name.
  private final class Repository {
    let rules: [String: RawRule]
    let parent: Repository?
    let grammar: RawGrammar
    let base: RawRule

    init(_ grammar: RawGrammar, base: RawRule) {
      self.grammar = grammar
      self.base = base
      rules = grammar.repository
      parent = nil
    }

    init(_ rules: [String: RawRule], in parent: Repository) {
      self.rules = rules
      self.parent = parent
      grammar = parent.grammar
      base = parent.base
    }

    func rule(_ name: String) -> RawRule? { rules[name] ?? parent?.rule(name) }
  }

  private func rule(_ id: Rule.ID) -> Rule { rules[id]! }

  private func compile(_ raw: RawRule, _ repository: Repository) -> Rule.ID {
    if let id = ruleIDs[ObjectIdentifier(raw)] { return id }
    let id = rules.count
    // Rules include each other in circles, so the id exists before the rule does.
    ruleIDs[ObjectIdentifier(raw)] = id
    rules.append(nil)
    let name = ScopeName(raw.name)
    let contentName = ScopeName(raw.contentName)
    if let match = raw.match, !match.isEmpty {
      rules[id] = Rule(
        id: id, name: name, contentName: nil,
        kind: .match(PatternSource(match), captures: compile(raw.captures, repository)))
      return id
    }
    guard let begin = raw.begin else {
      let inner = raw.repository.map { Repository($0, in: repository) } ?? repository
      let (patterns, isMissing) = compile(
        raw.patterns ?? (raw.include == nil ? [] : [raw]), inner)
      rules[id] = Rule(
        id: id, name: name, contentName: contentName, kind: .group, patterns: patterns,
        hasMissingPatterns: isMissing)
      return id
    }
    let kind: Rule.Kind
    if let whilePattern = raw.whilePattern, !whilePattern.isEmpty {
      kind = .beginWhile(
        begin: PatternSource(begin), beginCaptures: compile(raw.beginCaptures, repository),
        while: PatternSource(whilePattern), whileCaptures: compile(raw.whileCaptures, repository))
    } else {
      let end = raw.end.flatMap { $0.isEmpty ? nil : $0 } ?? "\u{FFFF}"
      kind = .beginEnd(
        begin: PatternSource(begin), beginCaptures: compile(raw.beginCaptures, repository),
        end: PatternSource(end), endCaptures: compile(raw.endCaptures, repository),
        endLast: raw.applyEndPatternLast)
    }
    let (patterns, isMissing) = compile(raw.patterns ?? [], repository)
    rules[id] = Rule(
      id: id, name: name, contentName: contentName, kind: kind, patterns: patterns,
      hasMissingPatterns: isMissing)
    return id
  }

  private func compile(_ captures: [Int: RawRule], _ repository: Repository) -> [Rule.Capture?] {
    guard let last = captures.keys.max() else { return [] }
    return (0...last).map { index in
      captures[index].map { raw in
        Rule.Capture(
          name: ScopeName(raw.name), contentName: ScopeName(raw.contentName),
          rule: raw.patterns == nil ? nil : compile(raw, repository))
      }
    }
  }

  private func compile(
    _ patterns: [RawRule], _ repository: Repository
  ) -> (rules: [Rule.ID], hasMissing: Bool) {
    var result: [Rule.ID] = []
    for pattern in patterns {
      let id: Rule.ID?
      if let include = pattern.include, !include.isEmpty {
        id = resolve(include, repository)
      } else {
        id = compile(pattern, repository)
      }
      guard let id else { continue }
      // A group whose every include is missing has nothing to offer. Nil while it is being
      // compiled further up.
      if let rule = rules[id], rule.hasMissingPatterns, rule.patterns.isEmpty { continue }
      result.append(id)
    }
    return (result, result.count != patterns.count)
  }

  private func resolve(_ include: String, _ repository: Repository) -> Rule.ID? {
    if include == "$base" { return compile(repository.base, repository) }
    if include == "$self" { return compile(repository.grammar.root, repository) }
    if include.hasPrefix("#") {
      return repository.rule(String(include.dropFirst())).map { compile($0, repository) }
    }
    let parts = include.split(separator: "#", maxSplits: 1).map(String.init)
    guard let grammar = parts[0] == root.scopeName ? root : included[parts[0]] else { return nil }
    let other = self.repository(of: grammar, includedFrom: repository)
    guard parts.count == 2 else { return compile(grammar.root, other) }
    return other.rule(parts[1]).map { compile($0, other) }
  }

  private var repositories: [String: Repository] = [:]

  private func repository(of grammar: RawGrammar, includedFrom repository: Repository) -> Repository
  {
    if let known = repositories[grammar.scopeName] { return known }
    let new = Repository(grammar, base: repository.base)
    repositories[grammar.scopeName] = new
    return new
  }

  private func collectInjections(_ repository: Repository) -> [Injection] {
    var result: [Injection] = []
    for (selector, raw) in root.injections {
      let rule = rule(compile(raw, repository))
      result += ScopeSelector.parse(selector).map { Injection(selector: $0, rule: rule) }
    }
    for grammar in included.values.sorted(by: { $0.scopeName < $1.scopeName }) {
      guard let selector = grammar.injectionSelector,
        grammar.injectTo.contains(where: { ScopeSelector.scope(root.scopeName, isWithin: $0) })
      else { continue }
      let other = self.repository(of: grammar, includedFrom: repository)
      let rule = rule(compile(grammar.root, other))
      result += ScopeSelector.parse(selector).map { Injection(selector: $0, rule: rule) }
    }
    return result.enumerated().sorted {
      let left = $0.element.selector.priority.rawValue
      let right = $1.element.selector.priority.rawValue
      return left == right ? $0.offset < $1.offset : left < right
    }.map(\.element)
  }

  // MARK: Searching

  private func regex(_ pattern: String) -> Regex {
    if let regex = regexes[pattern] { return regex }
    let regex = Regex(pattern)
    regexes[pattern] = regex
    return regex
  }

  /// What a rule contributes where it is included: itself, or for a group its members.
  private func contribute(_ id: Rule.ID, to result: inout [(PatternSource, Rule.ID)]) {
    let rule = rule(id)
    switch rule.kind {
    case .match(let source, _), .beginEnd(let source, _, _, _, _), .beginWhile(let source, _, _, _):
      result.append((source, id))
    case .group:
      for pattern in rule.patterns { contribute(pattern, to: &result) }
    }
  }

  private func scanner(_ rule: Rule, _ anchors: PatternSource.Anchors) -> Scanner {
    if let scanner = rule.scanners[anchors] { return scanner }
    let collected: [(source: PatternSource, rule: Rule.ID)]
    if let known = rule.collected {
      collected = known
    } else {
      var patterns: [(PatternSource, Rule.ID)] = []
      if case .match(let source, _) = rule.kind {
        patterns = [(source, rule.id)]
      } else {
        for pattern in rule.patterns { contribute(pattern, to: &patterns) }
      }
      collected = patterns
      rule.collected = patterns
    }
    var regexes = collected.map { regex($0.source.resolved(anchors)) }
    var rules = collected.map(\.rule)
    var end: Scanner.End?
    if case .beginEnd(_, _, let source, _, let endLast) = rule.kind {
      end = endLast ? .last : .first
      let regex = regex(source.resolved(anchors))
      regexes.insert(regex, at: endLast ? regexes.count : 0)
      rules.insert(Self.endRule, at: endLast ? rules.count : 0)
    }
    let scanner = Scanner(regexes: regexes, rules: rules, handles: regexes.map(\.handle), end: end)
    rule.scanners[anchors] = scanner
    return scanner
  }

  private static let endRule: Rule.ID = -1

  private struct Match {
    let rule: Rule.ID
    /// Byte ranges of the match and its groups; nil for a group that took no part.
    let captures: [Range<Int>?]
    var range: Range<Int> { captures[0]! }
  }

  private func search(_ rule: Rule, end: String?, _ line: Line, _ position: Int, _ anchors: Int)
    -> Match?
  {
    var scanner = scanner(rule, anchors)
    if let end, let place = scanner.end, !scanner.handles.isEmpty {
      let regex = regex(PatternSource.resolve(end, anchors))
      scanner.handles[place == .first ? 0 : scanner.handles.count - 1] = regex.handle
    }
    return search(scanner.handles, line, position).map {
      Match(rule: scanner.rules[$0.index], captures: $0.captures)
    }
  }

  private func search(_ handles: [OpaquePointer], _ line: Line, _ position: Int)
    -> (index: Int, captures: [Range<Int>?])?
  {
    if handles.isEmpty { return nil }
    var regions: UnsafePointer<Int32>?
    var count: Int32 = 0
    let index = line.bytes.withUnsafeBufferPointer { bytes in
      handles.withUnsafeBufferPointer { handles in
        ryco_regex_search(
          UnsafeRawPointer(handles.baseAddress!).assumingMemoryBound(to: OpaquePointer.self),
          Int32(handles.count), bytes.baseAddress!, Int32(bytes.count), line.id, Int32(position),
          &regions, &count)
      }
    }
    guard index >= 0, let regions else { return nil }
    let captures = (0..<Int(count)).map { group -> Range<Int>? in
      let start = regions[2 * group]
      return start < 0 ? nil : Int(start)..<Int(regions[2 * group + 1])
    }
    return (Int(index), captures)
  }

  private static func anchors(isFirstLine: Bool, isAnchored: Bool) -> PatternSource.Anchors {
    (isFirstLine ? 1 : 0) | (isAnchored ? 2 : 0)
  }

  private func nextMatch(
    _ line: Line, _ position: Int, _ stack: RuleStack, _ anchors: PatternSource.Anchors
  ) -> Match? {
    let match = search(stack.rule, end: stack.end, line, position, anchors)
    if injections.isEmpty { return match }
    let applicable: [Injection]
    if let known = stack.contentScopes.injections {
      applicable = known
    } else {
      let scopes = Array(Array(stack.contentScopes).reversed())
      applicable = injections.filter { $0.selector.matches(scopes) }
      stack.contentScopes.injections = applicable
    }
    var best: (match: Match, priority: ScopeSelector.Priority)?
    for injection in applicable {
      guard let found = search(injection.rule, end: nil, line, position, anchors) else { continue }
      if let best, found.range.lowerBound >= best.match.range.lowerBound { continue }
      best = (found, injection.selector.priority)
      if found.range.lowerBound == position { break }
    }
    guard let best else { return match }
    guard let match else { return best.match }
    let start = best.match.range.lowerBound
    if start < match.range.lowerBound
      || (best.priority == .left && start == match.range.lowerBound)
    {
      return best.match
    }
    return match
  }

  // MARK: Tokenizing

  private func line(_ bytes: ArraySlice<UInt8>) -> Line {
    lastLine += 1
    return Line(bytes: bytes, id: lastLine)
  }

  /// Splits a line into styled pieces. The line ends with the line break, which no token covers.
  ///
  /// - Parameter state: where the previous line ended; nil for the first line.
  func tokenize(_ bytes: ArraySlice<UInt8>, state: RuleStack?)
    -> (tokens: [CodeToken], state: RuleStack)
  {
    let line = line(bytes)
    var output = Output()
    state?.forgetPositions()
    let end = tokenize(
      line, isFirstLine: state == nil, from: 0, state ?? initial, &output, checkWhile: true)
    return (output.tokens(length: line.bytes.count - 1), end)
  }

  private struct Output {
    private var pieces: [CodeToken] = []

    mutating func add(_ scopes: ScopeStack, until end: Int) {
      guard end > pieces.last?.end ?? 0 else { return }
      if pieces.last?.style == scopes.style {
        pieces[pieces.count - 1].end = end
      } else {
        pieces.append(CodeToken(end: end, style: scopes.style))
      }
    }

    /// The pieces without the line break.
    func tokens(length: Int) -> [CodeToken] {
      var result = pieces
      while let last = result.last, last.end > length {
        if result.count > 1, result[result.count - 2].end >= length {
          result.removeLast()
        } else {
          result[result.count - 1].end = length
        }
      }
      return length == 0 ? [] : result
    }
  }

  private func tokenize(
    _ line: Line, isFirstLine: Bool, from start: Int, _ startStack: RuleStack,
    _ output: inout Output, checkWhile: Bool
  ) -> RuleStack {
    let length = line.bytes.count
    var stack = startStack
    var position = start
    var isFirstLine = isFirstLine
    var anchor = -1
    if checkWhile {
      checkWhileRules(line, &isFirstLine, &position, &stack, &anchor, &output)
    }

    while true {
      let anchors = Self.anchors(isFirstLine: isFirstLine, isAnchored: position == anchor)
      guard let match = nextMatch(line, position, stack, anchors) else {
        output.add(stack.contentScopes, until: length)
        return stack
      }
      let range = match.range
      let hasAdvanced = range.upperBound > position
      output.add(stack.contentScopes, until: range.lowerBound)

      if match.rule == Self.endRule {
        let popped = stack.with(contentScopes: stack.nameScopes)
        if case .beginEnd(_, _, _, let captures, _) = popped.rule.kind {
          add(captures, match, line, isFirstLine, popped, &output)
        }
        output.add(popped.contentScopes, until: range.upperBound)
        anchor = popped.anchorPosition
        // The grammar went in and out of a rule without moving: it would do so forever.
        if !hasAdvanced, popped.enterPosition == position {
          output.add(popped.contentScopes, until: length)
          return popped
        }
        guard let parent = popped.parent else { return popped }
        stack = parent
      } else {
        let rule = rule(match.rule)
        let before = stack
        let scopes = stack.contentScopes.pushing(
          rule.name?.resolved(line, match.captures), self)
        stack = RuleStack(
          parent: before, rule: rule, beginReachedLineEnd: range.upperBound == length,
          nameScopes: scopes, contentScopes: scopes, enterPosition: position, anchorPosition: anchor)
        switch rule.kind {
        case .beginEnd(_, let captures, let end, _, _),
          .beginWhile(_, let captures, let end, _):
          add(captures, match, line, isFirstLine, stack, &output)
          output.add(stack.contentScopes, until: range.upperBound)
          anchor = range.upperBound
          stack = stack.with(
            contentScopes: scopes.pushing(rule.contentName?.resolved(line, match.captures), self),
            end: end.hasBackReferences ? Self.fill(end.source, line, match.captures) : nil)
          if !hasAdvanced, before.hasSameRule(as: stack) {
            output.add(before.contentScopes, until: length)
            return before
          }
        case .match(_, let captures):
          add(captures, match, line, isFirstLine, stack, &output)
          output.add(stack.contentScopes, until: range.upperBound)
          stack = before
          if !hasAdvanced {
            let end = before.parent ?? before
            output.add(end.contentScopes, until: length)
            return end
          }
        case .group:
          return before
        }
      }
      if range.upperBound > position {
        position = range.upperBound
        isFirstLine = false
      }
    }
  }

  /// A rule with a while pattern stays open only as long as each line starts with it.
  private func checkWhileRules(
    _ line: Line, _ isFirstLine: inout Bool, _ position: inout Int, _ stack: inout RuleStack,
    _ anchor: inout Int, _ output: inout Output
  ) {
    anchor = stack.beginReachedLineEnd ? 0 : -1
    var open: [(stack: RuleStack, source: PatternSource, captures: [Rule.Capture?])] = []
    var node: RuleStack? = stack
    while let current = node {
      if case .beginWhile(_, _, let source, let captures) = current.rule.kind {
        open.append((current, source, captures))
      }
      node = current.parent
    }
    for (whileStack, source, captures) in open.reversed() {
      let anchors = Self.anchors(isFirstLine: isFirstLine, isAnchored: position == anchor)
      let regex: Regex
      if source.hasBackReferences {
        regex = self.regex(PatternSource.resolve(whileStack.end ?? "\u{FFFF}", anchors))
      } else if let known = whileStack.rule.whileScanners[anchors] {
        regex = known
      } else {
        regex = self.regex(source.resolved(anchors))
        whileStack.rule.whileScanners[anchors] = regex
      }
      guard let found = search([regex.handle], line, position) else {
        stack = whileStack.parent ?? whileStack
        return
      }
      let match = Match(rule: Self.endRule, captures: found.captures)
      output.add(whileStack.contentScopes, until: match.range.lowerBound)
      add(captures, match, line, isFirstLine, whileStack, &output)
      output.add(whileStack.contentScopes, until: match.range.upperBound)
      anchor = match.range.upperBound
      if match.range.upperBound > position {
        position = match.range.upperBound
        isFirstLine = false
      }
    }
  }

  private func add(
    _ captures: [Rule.Capture?], _ match: Match, _ line: Line, _ isFirstLine: Bool,
    _ stack: RuleStack, _ output: inout Output
  ) {
    var open: [(scopes: ScopeStack, end: Int)] = []
    for (capture, range) in zip(captures, match.captures) {
      guard let capture, let range, !range.isEmpty else { continue }
      // A lookahead can capture past the match.
      if range.lowerBound > match.range.upperBound { break }
      while let last = open.last, last.end <= range.lowerBound {
        output.add(last.scopes, until: last.end)
        open.removeLast()
      }
      output.add(open.last?.scopes ?? stack.contentScopes, until: range.lowerBound)
      let name = capture.name?.resolved(line, match.captures)
      if let id = capture.rule, captureDepth < Self.deepestCapture {
        let nameScopes = stack.contentScopes.pushing(name, self)
        let contentScopes = nameScopes.pushing(
          capture.contentName?.resolved(line, match.captures), self)
        let inner = RuleStack(
          parent: stack, rule: rule(id), nameScopes: nameScopes, contentScopes: contentScopes,
          enterPosition: range.lowerBound)
        captureDepth += 1
        defer { captureDepth -= 1 }
        _ = tokenize(
          self.line(line.bytes.prefix(range.upperBound)), isFirstLine: isFirstLine && range.lowerBound == 0,
          from: range.lowerBound, inner, &output, checkWhile: false)
      } else if let name {
        let base = open.last?.scopes ?? stack.contentScopes
        open.append((base.pushing(name, self), range.upperBound))
      }
    }
    while let last = open.popLast() { output.add(last.scopes, until: last.end) }
  }

  /// `source` with `\1` replaced by what group 1 matched.
  private static func fill(_ source: String, _ line: Line, _ captures: [Range<Int>?]) -> String {
    var result = ""
    var rest = source[...]
    while let slash = rest.firstIndex(of: "\\") {
      result += rest[..<slash]
      rest = rest[rest.index(after: slash)...]
      let digits = rest.prefix { $0.isASCII && $0.isNumber }
      guard let group = Int(digits) else {
        result += "\\"
        if let next = rest.popFirst() { result.append(next) }
        continue
      }
      rest = rest.dropFirst(digits.count)
      guard captures.indices.contains(group), let range = captures[group] else { continue }
      for character in line.text(range) {
        if "-\\{}*+?|^$.,[]()#".contains(character) || character.isWhitespace { result += "\\" }
        result.append(character)
      }
    }
    return result + rest
  }
}
