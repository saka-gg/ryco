import Foundation

/// One entry of a ``RycoMenu`` or a ``RycoMenuPanel``.
public struct RycoMenuAction: Identifiable, Hashable, Sendable {
  public enum Role: Sendable {
    case destructive
    /// A choice to think about, such as full access: a panel colors its title. A native menu
    /// cannot.
    case caution
    /// A small muted title over the entries below it. It cannot be chosen.
    case heading
  }

  public var id: String
  public var title: String
  public var subtitle: String?
  /// An SF Symbol.
  public var systemImage: String?
  public var role: Role?
  /// Whether this choice is on; nil for an entry that is not a choice.
  public var isOn: Bool?
  public var isDisabled: Bool
  public var isHidden: Bool
  /// Puts a divider above the entry.
  public var startsGroup: Bool
  /// Entries behind this one. An entry with children opens them instead of being chosen.
  public var children: [RycoMenuAction]

  public init(
    id: String, title: String, subtitle: String? = nil, systemImage: String? = nil,
    role: Role? = nil, isOn: Bool? = nil, isDisabled: Bool = false, isHidden: Bool = false,
    startsGroup: Bool = false, children: [RycoMenuAction] = []
  ) {
    self.id = id
    self.title = title
    self.subtitle = subtitle
    self.systemImage = systemImage
    self.role = role
    self.isOn = isOn
    self.isDisabled = isDisabled
    self.isHidden = isHidden
    self.startsGroup = startsGroup
    self.children = children
  }
}

/// A run of entries between two dividers, as a native menu groups them.
struct RycoMenuSection: Identifiable, Equatable {
  let id: Int
  var heading: String?
  var actions: [RycoMenuAction] = []

  static func split(_ actions: [RycoMenuAction]) -> [RycoMenuSection] {
    var sections: [RycoMenuSection] = []
    for action in actions where !action.isHidden {
      if sections.isEmpty || action.startsGroup || action.role == .heading {
        sections.append(RycoMenuSection(id: sections.count))
      }
      if action.role == .heading {
        sections[sections.count - 1].heading = action.title
      } else {
        sections[sections.count - 1].actions.append(action)
      }
    }
    return sections
  }
}

/// What a menu panel shows for where the reader is and what they typed.
enum RycoMenuLevel {
  /// The submenu `path` leads to, read from the current actions, so checkmarks stay fresh. Nil at
  /// the top level, and when a level of the path is gone.
  static func parent(in actions: [RycoMenuAction], path: [String]) -> RycoMenuAction? {
    var parent: RycoMenuAction?
    var level = actions
    for id in path {
      guard let next = level.first(where: { $0.id == id }) else { return nil }
      parent = next
      level = next.children
    }
    return parent
  }

  /// The entries to list: the level's own, or, while the reader searches, every matching entry
  /// of the whole menu. A result keeps its id, says which submenu it is from, and stays disabled
  /// when that submenu is.
  static func actions(
    in actions: [RycoMenuAction], parent: RycoMenuAction?, query: String
  ) -> [RycoMenuAction] {
    let query = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !query.isEmpty else { return (parent?.children ?? actions).filter { !$0.isHidden } }
    return actions.flatMap { root -> [RycoMenuAction] in
      if root.isHidden || root.role == .heading { return [] }
      let candidates =
        root.children.isEmpty
        ? [root] : leaves(of: root.children, root: root, isDisabled: root.isDisabled)
      return candidates.filter {
        "\($0.title) \($0.subtitle ?? "")".lowercased().contains(query)
      }
    }
  }

  private static func leaves(
    of children: [RycoMenuAction], root: RycoMenuAction, isDisabled: Bool
  ) -> [RycoMenuAction] {
    children.flatMap { child -> [RycoMenuAction] in
      if child.isHidden || child.role == .heading { return [] }
      let isDisabled = isDisabled || child.isDisabled
      if !child.children.isEmpty {
        return leaves(of: child.children, root: root, isDisabled: isDisabled)
      }
      var leaf = child
      leaf.subtitle = child.subtitle ?? root.title
      leaf.isDisabled = isDisabled
      leaf.startsGroup = false
      return [leaf]
    }
  }
}
