import CryptoKit
import Foundation

/// What a background alert asked of the person (`docs/push-alerts.md`): the notification service
/// extension leaves the excerpt of an approval or question alert here, one small file per chat in
/// the App Group, and the app shows it when that chat opens, before any connection is up.
///
/// A file is readable after the first unlock, because the extension runs while the phone is
/// locked. A newer alert of the chat replaces it, it expires with the alert, and all go with the
/// push key.
public struct AlertExcerptStore: Sendable {
  /// The app's and the extension's Info.plist name the shared group here.
  public static let appGroupInfoKey = "RycoAppGroup"
  /// Far above any record the extension writes; anything bigger is not one of them.
  static let maxRecordBytes = 16 * 1024

  let directory: URL

  package init(directory: URL) { self.directory = directory }

  /// Nil when the build is not signed for the group.
  public static func fromMainBundle() -> AlertExcerptStore? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: appGroupInfoKey) as? String,
      let container = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: group)
    else { return nil }
    return AlertExcerptStore(
      directory: container.appending(path: "alert-excerpts", directoryHint: .isDirectory))
  }

  /// Named by a hash, so that no id ever becomes a path.
  private func file(_ environmentId: String, _ threadId: String) -> URL {
    let digest = SHA256.hash(data: Data("\(environmentId)\n\(threadId)".utf8))
    let name = digest.prefix(16).map { String(format: "%02x", $0) }.joined()
    return directory.appending(path: "\(name).json")
  }

  /// Replaces the chat's record in one step, so the app never reads half of one.
  func write(_ record: Data, environmentId: String, threadId: String) throws {
    guard record.count <= Self.maxRecordBytes else { return }
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    // It says what an agent wants to do on a machine: no backup needs that.
    var directory = directory
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try directory.setResourceValues(values)
    #if os(iOS)
      let options: Data.WritingOptions = [
        .atomic, .completeFileProtectionUntilFirstUserAuthentication,
      ]
    #else
      let options: Data.WritingOptions = [.atomic]
    #endif
    try record.write(to: file(environmentId, threadId), options: options)
  }

  public func read(environmentId: String, threadId: String) -> String? {
    guard let data = try? Data(contentsOf: file(environmentId, threadId)),
      data.count <= Self.maxRecordBytes
    else { return nil }
    return String(data: data, encoding: .utf8)
  }

  public func remove(environmentId: String, threadId: String) {
    try? FileManager.default.removeItem(at: file(environmentId, threadId))
  }

  public func removeAll() {
    try? FileManager.default.removeItem(at: directory)
  }
}
