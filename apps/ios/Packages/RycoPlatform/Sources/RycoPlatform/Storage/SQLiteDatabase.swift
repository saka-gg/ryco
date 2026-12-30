import Foundation
import SQLite3

/// A value SQLite stores or returns.
public enum SQLiteValue: Equatable, Sendable {
  case null
  case integer(Int64)
  case real(Double)
  case text(String)
  case blob(Data)

  /// A JavaScript number: whole numbers in the exact range are stored as integers.
  public init(number: Double) {
    if let integer = Int64(exactly: number), abs(number) <= 9_007_199_254_740_991 {
      self = .integer(integer)
    } else {
      self = .real(number)
    }
  }
}

public struct SQLiteRow: Equatable, Sendable {
  public let columns: [String]
  public let values: [SQLiteValue]

  public subscript(column: String) -> SQLiteValue? {
    columns.firstIndex(of: column).map { values[$0] }
  }
}

public struct SQLiteRunResult: Equatable, Sendable {
  public let changes: Int
  public let lastInsertRowId: Int64
}

public struct SQLiteError: Error, Equatable, LocalizedError {
  public let code: Int32
  public let message: String

  public var errorDescription: String? { "SQLite error \(code): \(message)" }
}

/// One database file and one connection, used on one serial queue in call order.
///
/// The file opens on first use; a failed open is tried again by the next call.
/// The asynchronous calls mirror expo-sqlite's (`execAsync`, `runAsync`,
/// `getAllAsync`, `getFirstAsync`), so the TypeScript that owns the snapshot
/// cache's schema runs on them unchanged, `BEGIN` and `COMMIT` through
/// `execute` included. A caller that drives transactions that way must not also
/// use `transaction` on the same database: SQLite has no nested `BEGIN`.
public final class SQLiteDatabase: Sendable {
  public let path: String
  private let isReplaceable: Bool
  private let queue: DispatchQueue
  private let prepare: @Sendable (SQLiteConnection) throws -> Void
  /// Read and written on `queue` only.
  private nonisolated(unsafe) var connection: SQLiteConnection?
  /// The files that carry the backup mark already. On `queue` only.
  private nonisolated(unsafe) var marked: Set<String> = []

  /// `prepare` runs once after each open, before any other statement.
  /// `isReplaceable` is for what the app can fetch again: it stays out of backups, and a file that
  /// cannot be read any more is removed and started over.
  public init(
    path: String, isReplaceable: Bool = false,
    prepare: @escaping @Sendable (SQLiteConnection) throws -> Void = { _ in }
  ) {
    self.path = path
    self.isReplaceable = isReplaceable
    self.prepare = prepare
    queue = DispatchQueue(label: "dev.ryco.platform.sqlite", qos: .userInitiated)
  }

  /// Runs `body` with the connection. Everything in it happens before the next call.
  public func perform<Output: Sendable>(
    _ body: @escaping @Sendable (SQLiteConnection) throws -> Output
  ) async throws -> Output {
    try await withCheckedThrowingContinuation { continuation in
      queue.async {
        let result = Result { try body(self.openConnection()) }
        if case .failure(let error) = result { self.removeIfUnreadable(after: error) }
        self.markForBackup()
        continuation.resume(with: result)
      }
    }
  }

  /// `perform` for callers that need the answer at once. Waits for the calls
  /// before it; never call it from inside a `perform` or `transaction` body.
  public func performSync<Output>(_ body: (SQLiteConnection) throws -> Output) throws -> Output {
    dispatchPrecondition(condition: .notOnQueue(queue))
    return try queue.sync {
      defer { markForBackup() }
      return try body(openConnection())
    }
  }

  /// The mark is on each file, and SQLite makes and removes the log as it goes.
  private func markForBackup() {
    guard isReplaceable, connection != nil else { return }
    for suffix in ["", "-wal", "-shm"] where !marked.contains(suffix) {
      var file = URL(fileURLWithPath: path + suffix)
      guard FileManager.default.fileExists(atPath: path + suffix) else { continue }
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      if (try? file.setResourceValues(values)) != nil { marked.insert(suffix) }
    }
  }

  /// Runs one or more statements without parameters.
  public func execute(_ sql: String) async throws {
    try await perform { try $0.execute(sql) }
  }

  @discardableResult
  public func run(_ sql: String, _ parameters: [SQLiteValue] = []) async throws -> SQLiteRunResult {
    try await perform { try $0.run(sql, parameters) }
  }

  public func all(_ sql: String, _ parameters: [SQLiteValue] = []) async throws -> [SQLiteRow] {
    try await perform { try $0.all(sql, parameters) }
  }

  public func first(_ sql: String, _ parameters: [SQLiteValue] = []) async throws -> SQLiteRow? {
    try await perform { try $0.first(sql, parameters) }
  }

  /// Commits what `body` did, or rolls all of it back when it throws.
  public func transaction<Output: Sendable>(
    _ body: @escaping @Sendable (SQLiteConnection) throws -> Output
  ) async throws -> Output {
    try await perform { connection in try connection.transaction { try body(connection) } }
  }

  /// Closes the file; the next call opens it again.
  public func close() async {
    await withCheckedContinuation { continuation in
      queue.async {
        self.connection = nil
        self.marked = []
        continuation.resume()
      }
    }
  }

  private func openConnection() throws -> SQLiteConnection {
    if let connection { return connection }
    if path != ":memory:" {
      try FileManager.default.createDirectory(
        at: URL(fileURLWithPath: path).deletingLastPathComponent(),
        withIntermediateDirectories: true)
    }
    let opened: SQLiteConnection
    do {
      opened = try readableConnection()
    } catch where removeIfUnreadable(after: error) {
      opened = try readableConnection()
    }
    connection = opened
    return opened
  }

  private func readableConnection() throws -> SQLiteConnection {
    let opened = try SQLiteConnection(path: path)
    // SQLite looks at the file with the first statement that needs it.
    if isReplaceable { _ = try opened.first("SELECT count(*) FROM sqlite_schema") }
    try prepare(opened)
    return opened
  }

  /// Removes a replaceable file whose content is damaged; the next call starts a new one.
  @discardableResult
  private func removeIfUnreadable(after error: any Error) -> Bool {
    guard isReplaceable, let error = error as? SQLiteError,
      error.code & 0xFF == SQLITE_NOTADB || error.code & 0xFF == SQLITE_CORRUPT
    else { return false }
    connection = nil
    marked = []
    for suffix in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: path + suffix) }
    return true
  }
}

/// The open connection. Not `Sendable`: it stays inside the closure it is given to.
public final class SQLiteConnection {
  private static let maxCachedStatements = 64
  /// Tells SQLite to copy bound bytes before the call returns.
  private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

  private let handle: OpaquePointer
  private var statements: [String: OpaquePointer] = [:]

  fileprivate init(path: String) throws {
    var opened: OpaquePointer?
    var flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE
    #if os(iOS)
      // Named, so no entitlement or folder can weaken it, or lock out work in the background. It
      // covers the journal and the log too.
      flags |= SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION
    #endif
    let code = sqlite3_open_v2(path, &opened, flags, nil)
    guard code == SQLITE_OK, let opened else {
      let error = Self.error(opened, code)
      sqlite3_close_v2(opened)
      throw error
    }
    handle = opened
    // expo-sqlite sets no pragma, but its own SQLite build syncs fully in WAL
    // mode while Apple's defaults to NORMAL there. Keep the durability.
    try execute("PRAGMA synchronous = FULL")
  }

  deinit {
    for statement in statements.values { sqlite3_finalize(statement) }
    sqlite3_close_v2(handle)
  }

  public func execute(_ sql: String) throws {
    try check(sqlite3_exec(handle, sql, nil, nil, nil))
  }

  @discardableResult
  public func run(_ sql: String, _ parameters: [SQLiteValue] = []) throws -> SQLiteRunResult {
    try withStatement(sql, parameters) { statement in
      while try step(statement) {}
    }
    return SQLiteRunResult(
      changes: Int(sqlite3_changes(handle)), lastInsertRowId: sqlite3_last_insert_rowid(handle))
  }

  public func all(_ sql: String, _ parameters: [SQLiteValue] = []) throws -> [SQLiteRow] {
    try withStatement(sql, parameters) { statement in
      var rows: [SQLiteRow] = []
      var columns: [String] = []
      while try step(statement) {
        if rows.isEmpty { columns = Self.columnNames(statement) }
        rows.append(SQLiteRow(columns: columns, values: Self.values(statement)))
      }
      return rows
    }
  }

  public func first(_ sql: String, _ parameters: [SQLiteValue] = []) throws -> SQLiteRow? {
    try withStatement(sql, parameters) { statement in
      guard try step(statement) else { return nil }
      return SQLiteRow(columns: Self.columnNames(statement), values: Self.values(statement))
    }
  }

  public func transaction<Output>(_ body: () throws -> Output) throws -> Output {
    try execute("BEGIN")
    do {
      let output = try body()
      try execute("COMMIT")
      return output
    } catch {
      // SQLite may have rolled back by itself, for example on a full disk.
      if sqlite3_get_autocommit(handle) == 0 { try? execute("ROLLBACK") }
      throw error
    }
  }

  private func withStatement<Output>(
    _ sql: String, _ parameters: [SQLiteValue], _ body: (OpaquePointer) throws -> Output
  ) throws -> Output {
    let statement = try prepared(sql)
    defer {
      sqlite3_reset(statement)
      sqlite3_clear_bindings(statement)
    }
    guard sqlite3_bind_parameter_count(statement) == parameters.count else {
      throw SQLiteError(code: SQLITE_RANGE, message: "wrong number of parameters")
    }
    for (offset, value) in parameters.enumerated() {
      try check(Self.bind(value, to: statement, at: Int32(offset + 1)))
    }
    return try body(statement)
  }

  private func prepared(_ sql: String) throws -> OpaquePointer {
    if let cached = statements[sql] { return cached }
    var statement: OpaquePointer?
    var rest = ""
    let code = sql.withCString { start in
      var tail: UnsafePointer<CChar>?
      let code = sqlite3_prepare_v2(handle, start, -1, &statement, &tail)
      if code == SQLITE_OK, let tail { rest = String(cString: tail) }
      return code
    }
    try check(code)
    guard let statement else {
      throw SQLiteError(code: SQLITE_MISUSE, message: "empty statement")
    }
    // Dropping the rest silently would lose writes; `execute` takes several.
    guard rest.allSatisfy({ $0.isWhitespace || $0 == ";" }) else {
      sqlite3_finalize(statement)
      throw SQLiteError(code: SQLITE_MISUSE, message: "more than one statement")
    }
    if statements.count >= Self.maxCachedStatements {
      for cached in statements.values { sqlite3_finalize(cached) }
      statements.removeAll(keepingCapacity: true)
    }
    statements[sql] = statement
    return statement
  }

  /// True while there is a row to read.
  private func step(_ statement: OpaquePointer) throws -> Bool {
    let code = sqlite3_step(statement)
    if code == SQLITE_ROW { return true }
    guard code == SQLITE_DONE else { throw Self.error(handle, code) }
    return false
  }

  private func check(_ code: Int32) throws {
    guard code == SQLITE_OK else { throw Self.error(handle, code) }
  }

  private static func error(_ handle: OpaquePointer?, _ code: Int32) -> SQLiteError {
    let message =
      handle.map { String(cString: sqlite3_errmsg($0)) } ?? "could not open the database"
    return SQLiteError(code: code, message: message)
  }

  private static func bind(
    _ value: SQLiteValue, to statement: OpaquePointer, at index: Int32
  ) -> Int32 {
    switch value {
    case .null:
      return sqlite3_bind_null(statement, index)
    case .integer(let integer):
      return sqlite3_bind_int64(statement, index, integer)
    case .real(let real):
      return sqlite3_bind_double(statement, index, real)
    case .text(let text):
      var text = text
      return text.withUTF8 { bytes in
        // An empty buffer may have no address, which SQLite would bind as NULL.
        guard let start = bytes.baseAddress, !bytes.isEmpty else {
          return sqlite3_bind_text(statement, index, "", 0, transient)
        }
        return start.withMemoryRebound(to: CChar.self, capacity: bytes.count) {
          sqlite3_bind_text64(
            statement, index, $0, UInt64(bytes.count), transient, UInt8(SQLITE_UTF8))
        }
      }
    case .blob(let data):
      return data.withUnsafeBytes { bytes in
        guard let start = bytes.baseAddress, !bytes.isEmpty else {
          return sqlite3_bind_zeroblob(statement, index, 0)
        }
        return sqlite3_bind_blob64(statement, index, start, UInt64(bytes.count), transient)
      }
    }
  }

  private static func columnNames(_ statement: OpaquePointer) -> [String] {
    (0..<sqlite3_column_count(statement)).map { index in
      sqlite3_column_name(statement, index).map { String(cString: $0) } ?? ""
    }
  }

  private static func values(_ statement: OpaquePointer) -> [SQLiteValue] {
    (0..<sqlite3_column_count(statement)).map { index in
      switch sqlite3_column_type(statement, index) {
      case SQLITE_INTEGER:
        return .integer(sqlite3_column_int64(statement, index))
      case SQLITE_FLOAT:
        return .real(sqlite3_column_double(statement, index))
      case SQLITE_TEXT:
        // The pointer first, then its length, as SQLite asks.
        guard let text = sqlite3_column_text(statement, index) else { return .text("") }
        let count = Int(sqlite3_column_bytes(statement, index))
        return .text(
          String(decoding: UnsafeBufferPointer(start: text, count: count), as: UTF8.self))
      case SQLITE_BLOB:
        guard let blob = sqlite3_column_blob(statement, index) else { return .blob(Data()) }
        return .blob(Data(bytes: blob, count: Int(sqlite3_column_bytes(statement, index))))
      default:
        return .null
      }
    }
  }
}
