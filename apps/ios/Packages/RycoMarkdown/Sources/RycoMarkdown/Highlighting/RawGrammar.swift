import Foundation

/// A rule as the grammar file writes it.
final class RawRule {
  let name: String?
  let contentName: String?
  let match: String?
  let begin: String?
  let end: String?
  let whilePattern: String?
  let include: String?
  let applyEndPatternLast: Bool
  let patterns: [RawRule]?
  let captures: [Int: RawRule]
  let beginCaptures: [Int: RawRule]
  let endCaptures: [Int: RawRule]
  let whileCaptures: [Int: RawRule]
  let repository: [String: RawRule]?

  init(_ json: [String: Any]) {
    name = json["name"] as? String
    contentName = json["contentName"] as? String
    match = json["match"] as? String
    begin = json["begin"] as? String
    end = json["end"] as? String
    whilePattern = json["while"] as? String
    include = json["include"] as? String
    applyEndPatternLast = json["applyEndPatternLast"] as? Bool ?? false
    patterns = (json["patterns"] as? [[String: Any]])?.map(RawRule.init)
    let shared = Self.captures(json["captures"])
    captures = shared ?? [:]
    beginCaptures = Self.captures(json["beginCaptures"]) ?? shared ?? [:]
    endCaptures = Self.captures(json["endCaptures"]) ?? shared ?? [:]
    whileCaptures = Self.captures(json["whileCaptures"]) ?? shared ?? [:]
    repository = (json["repository"] as? [String: [String: Any]])?.mapValues(RawRule.init)
  }

  /// A rule that only holds others: what `$self` stands for.
  init(name: String, patterns: [RawRule]) {
    self.name = name
    self.patterns = patterns
    contentName = nil
    match = nil
    begin = nil
    end = nil
    whilePattern = nil
    include = nil
    applyEndPatternLast = false
    captures = [:]
    beginCaptures = [:]
    endCaptures = [:]
    whileCaptures = [:]
    repository = nil
  }

  /// Captures are keyed by group number; some grammars write them as an array.
  private static func captures(_ json: Any?) -> [Int: RawRule]? {
    if let list = json as? [[String: Any]] {
      return Dictionary(uniqueKeysWithValues: list.enumerated().map { ($0, RawRule($1)) })
    }
    guard let map = json as? [String: Any] else { return nil }
    var result: [Int: RawRule] = [:]
    for (key, value) in map {
      guard let index = Int(key), let value = value as? [String: Any] else { continue }
      result[index] = RawRule(value)
    }
    return result
  }
}

/// A TextMate grammar file.
final class RawGrammar {
  let scopeName: String
  let root: RawRule
  let repository: [String: RawRule]
  /// By scope selector, in a fixed order.
  let injections: [(selector: String, rule: RawRule)]
  let injectTo: [String]
  let injectionSelector: String?

  init?(json data: Data) {
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let scopeName = json["scopeName"] as? String
    else { return nil }
    self.scopeName = scopeName
    let patterns = (json["patterns"] as? [[String: Any]] ?? []).map(RawRule.init)
    root = RawRule(name: scopeName, patterns: patterns)
    repository = (json["repository"] as? [String: [String: Any]] ?? [:]).mapValues(RawRule.init)
    injections = (json["injections"] as? [String: [String: Any]] ?? [:])
      .sorted { $0.key < $1.key }
      .map { ($0.key, RawRule($0.value)) }
    injectTo = json["injectTo"] as? [String] ?? []
    injectionSelector = json["injectionSelector"] as? String
  }
}
