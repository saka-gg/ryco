import Foundation

/// The app's SQLite files, where expo-sqlite 57.0.2 keeps them: directly in
/// `Documents/SQLite`, named without an added extension
/// (`defaultDatabaseDirectory` in `ios/SQLiteModule.swift`).
public struct AppDatabases: Sendable {
  /// expo-sqlite's kv-store (`src/Storage.ts`).
  static let keyValueStoreName = "ExpoSQLiteStorage"
  /// `apps/mobile/src/persistence/snapshotDb.ts`.
  static let clientCacheName = "ryco-client-cache.db"

  let directory: URL

  /// The app container's own folder.
  public init() {
    self.init(documentsDirectory: .documentsDirectory)
  }

  public init(documentsDirectory: URL) {
    directory = documentsDirectory.appending(path: "SQLite", directoryHint: .isDirectory)
  }

  /// In backups: preferences, drafts and messages waiting to be sent are nowhere else.
  ///
  /// Make one per app and share it: each call opens its own connection.
  public func keyValueStore() -> KeyValueStore {
    KeyValueStore(path: path(Self.keyValueStoreName))
  }

  /// The snapshot cache, opened without a schema: the TypeScript persistence
  /// code sets its journal mode and owns its tables and migrations. Not in backups:
  /// the machines have all of it.
  public func clientCache() -> SQLiteDatabase {
    SQLiteDatabase(path: path(Self.clientCacheName), isExcludedFromBackup: true)
  }

  private func path(_ name: String) -> String {
    directory.appending(path: name, directoryHint: .notDirectory).path(percentEncoded: false)
  }
}
