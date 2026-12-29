import Foundation

/// A chat as Shortcuts lists it: its title and the path that opens it.
public struct KnownChat: Codable, Equatable, Sendable {
  public var id: String
  public var environmentId: String
  public var title: String
  public var path: String

  public init(id: String, environmentId: String, title: String, path: String) {
    self.id = id
    self.environmentId = environmentId
    self.title = title
    self.path = path
  }
}

/// The chats Shortcuts can offer without the app being open. The core decides which, and has them
/// removed when the workspace locks.
public struct KnownChats: Sendable {
  private let directory: URL
  private var file: URL { directory.appending(path: "chats.json") }

  package init(directory: URL) { self.directory = directory }

  /// Nil when the build is not signed for the App Group.
  public static func fromMainBundle() -> KnownChats? {
    HandOverFolder.named("known-chats").map(KnownChats.init(directory:))
  }

  public func read() -> [KnownChat] {
    guard let data = try? Data(contentsOf: file) else { return [] }
    return (try? JSONDecoder().decode([KnownChat].self, from: data)) ?? []
  }

  public func write(_ chats: [KnownChat]) throws {
    try HandOverFolder.make(directory)
    try HandOverFolder.write(JSONEncoder().encode(chats), to: file)
  }

  /// Removes the chats of every other machine.
  public func keepOnly(_ machines: Set<String>) {
    let chats = read()
    let kept = chats.filter { machines.contains($0.environmentId) }
    if kept.isEmpty {
      removeAll()
    } else if kept.count < chats.count {
      do { try write(kept) } catch { removeAll() }
    }
  }

  public func removeAll() { try? FileManager.default.removeItem(at: directory) }
}
