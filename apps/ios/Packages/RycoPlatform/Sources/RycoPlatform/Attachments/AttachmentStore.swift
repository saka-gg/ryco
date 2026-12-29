import Foundation
import UniformTypeIdentifiers

/// A file a person attached, as the composer reports it to the core.
public struct StoredAttachment: Hashable, Sendable {
  /// The file's path below the app's Library: an update of the app moves the container.
  public let reference: String
  public let name: String
  public let mimeType: String
  public let sizeBytes: Int
}

public enum AttachmentStoreError: LocalizedError, Equatable {
  case unknownReference
  case unreadable(name: String)

  public var errorDescription: String? {
    switch self {
    case .unknownReference: "The attached file is not on this iPhone any more."
    case .unreadable(let name): "Failed to read '\(name)'."
    }
  }
}

/// Copies of the files a person attached, kept until their message was delivered.
/// Each launch writes into a folder of its own, so a sweep of what earlier launches
/// left cannot take a file that was attached meanwhile.
public struct AttachmentStore: Sendable {
  private static let folder = "Application Support/Attachments"

  private let library: URL
  private let launch = UUID().uuidString
  private let worker = SerialWorker(label: "ryco.attachments")
  /// Copying from iCloud, a server or a drive can take minutes. The core's calls run on `worker`
  /// and give up after a minute, so they must not wait behind it.
  private let copies = SerialWorker(label: "ryco.attachments.copies")
  private let copy: @Sendable (_ source: URL, _ target: URL) throws -> Void

  public init(library: URL = .libraryDirectory) {
    self.init(library: library) { try FileManager.default.copyItem(at: $0, to: $1) }
  }

  init(library: URL, copy: @escaping @Sendable (_ source: URL, _ target: URL) throws -> Void) {
    self.library = library
    self.copy = copy
  }

  private var root: URL { library.appending(path: Self.folder, directoryHint: .isDirectory) }

  /// The file, for a thumbnail or an upload; nil for a reference this store never gave out.
  public func url(for reference: String) -> URL? {
    let parts = reference.split(separator: "/", omittingEmptySubsequences: false)
    guard
      reference.hasPrefix(Self.folder + "/"),
      !parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." })
    else { return nil }
    return library.appending(path: reference, directoryHint: .notDirectory)
  }

  /// Copies a file the system lent, which may be gone once its picker's callback returns.
  public func add(copying source: URL, name: String? = nil) async throws -> StoredAttachment {
    let name = name ?? source.lastPathComponent
    return try await copies.run {
      let scoped = source.startAccessingSecurityScopedResource()
      defer { if scoped { source.stopAccessingSecurityScopedResource() } }
      return try add(name: name) { try copy(source, $0) }
    }
  }

  public func add(_ data: Data, name: String) async throws -> StoredAttachment {
    try await worker.run { try add(name: name) { try data.write(to: $0) } }
  }

  /// Deletes copies nothing took.
  public func remove(_ references: [String]) async {
    try? await copies.run {
      for file in references.compactMap(url(for:)) {
        try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
      }
    }
  }

  /// The bytes, and what they are.
  public func read(_ reference: String) async throws -> (data: Data, mimeType: String) {
    guard let file = url(for: reference) else { throw AttachmentStoreError.unknownReference }
    return try await worker.run {
      guard let data = try? Data(contentsOf: file) else {
        throw AttachmentStoreError.unknownReference
      }
      return (data, Self.mimeType(name: file.lastPathComponent, start: data.prefix(16)))
    }
  }

  /// Deletes what earlier launches left, except these.
  public func keepOnly(_ references: [String]) async throws {
    let kept = Set(references)
    try await worker.run {
      let files = FileManager.default
      let launches = (try? files.contentsOfDirectory(atPath: root.path)) ?? []
      for launch in launches where launch != self.launch {
        let folder = root.appending(path: launch)
        for entry in (try? files.contentsOfDirectory(atPath: folder.path)) ?? [] {
          let prefix = "\(Self.folder)/\(launch)/\(entry)/"
          if !kept.contains(where: { $0.hasPrefix(prefix) }) {
            try files.removeItem(at: folder.appending(path: entry))
          }
        }
        if try files.contentsOfDirectory(atPath: folder.path).isEmpty {
          try files.removeItem(at: folder)
        }
      }
    }
  }

  // MARK: Writing

  private func add(name: String, write: (URL) throws -> Void) throws -> StoredAttachment {
    let entry = "\(Self.folder)/\(launch)/\(UUID().uuidString)"
    let folder = library.appending(path: entry, directoryHint: .isDirectory)
    let files = FileManager.default
    do {
      try files.createDirectory(at: folder, withIntermediateDirectories: true)
      var root = root
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? root.setResourceValues(values)

      // The name on disk is only for the system, which wants a short one without a slash.
      let suffix = (name as NSString).pathExtension.filter { $0.isLetter || $0.isNumber }
      let stored = suffix.isEmpty ? "file" : "file.\(suffix.prefix(16))"
      let file = folder.appending(path: stored)
      try write(file)
      // A copied folder would not be a file to send.
      let about = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
      guard about.isRegularFile == true, let size = about.fileSize else {
        throw AttachmentStoreError.unreadable(name: name)
      }
      let handle = try FileHandle(forReadingFrom: file)
      defer { try? handle.close() }
      let mimeType = Self.mimeType(name: name, start: try handle.read(upToCount: 16) ?? Data())
      return StoredAttachment(
        reference: "\(entry)/\(stored)", name: Self.name(name, for: mimeType), mimeType: mimeType,
        sizeBytes: size)
    } catch {
      try? files.removeItem(at: folder)
      throw AttachmentStoreError.unreadable(name: name)
    }
  }

  // MARK: What a file is

  private static let imageExtensions = [
    "image/jpeg": ["jpg", "jpeg"], "image/png": ["png"], "image/gif": ["gif"],
    "image/webp": ["webp"],
  ]

  /// From the bytes for the images a message carries itself, because the machine refuses an
  /// image that is not what it says; from the name for everything else.
  static func mimeType(name: String, start: Data) -> String {
    let start = [UInt8](start)
    if start.starts(with: [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
    if start.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return "image/png" }
    if start.starts(with: Array("GIF8".utf8)) { return "image/gif" }
    if start.starts(with: Array("RIFF".utf8)), start.dropFirst(8).starts(with: Array("WEBP".utf8)) {
      return "image/webp"
    }
    return UTType(filenameExtension: (name as NSString).pathExtension)?.preferredMIMEType
      ?? "application/octet-stream"
  }

  private static func name(_ name: String, for mimeType: String) -> String {
    guard let extensions = imageExtensions[mimeType] else { return name }
    let name = name as NSString
    if extensions.contains(name.pathExtension.lowercased()) { return name as String }
    return "\(name.deletingPathExtension).\(extensions[0])"
  }
}
