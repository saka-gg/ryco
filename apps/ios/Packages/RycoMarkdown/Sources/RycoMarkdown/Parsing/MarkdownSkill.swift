/// An agent skill that markdown may mention as `$name`.
public struct MarkdownSkill: Hashable, Sendable {
  public var name: String
  public var displayName: String?

  public init(name: String, displayName: String? = nil) {
    self.name = name
    self.displayName = displayName
  }

  var label: String {
    if let name = displayName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
      return name
    }
    return name.split { " :_-".contains($0) }.map { $0.prefix(1).uppercased() + $0.dropFirst() }
      .joined(separator: " ")
  }
}
