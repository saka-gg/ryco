import Foundation
import OSLog
import RycoRuntime
import SwiftUI
import UIKit

/// The file on screen, written down for the share sheet and the system's preview: in a protected
/// folder of its own, which goes when the screen closes.
final class FileExports: Sendable {
  private let folder = FileManager.default.temporaryDirectory
    .appending(path: "viewed-files/\(UUID().uuidString)", directoryHint: .isDirectory)

  /// What an app that was ended before its screens closed left behind, at the next start.
  static func removeLeftovers() {
    let folder = FileManager.default.temporaryDirectory.appending(path: "viewed-files")
    do {
      try FileManager.default.removeItem(at: folder)
    } catch CocoaError.fileNoSuchFile {
      // The usual start.
    } catch {
      Logger(subsystem: "dev.ryco.app", category: "files")
        .error("Files viewed earlier could not be removed: \((error as NSError).code)")
    }
  }

  deinit { try? FileManager.default.removeItem(at: folder) }

  /// Fetches the file from its machine. Always anew: it may have changed since.
  func fetch(_ command: FilesBytesCommand, named name: String, from core: RycoCore) async throws
    -> URL
  {
    try await write(try await core.run(command).base64, named: name)
  }

  @concurrent private func write(_ base64: String, named name: String) async throws -> URL {
    guard let data = Data(base64Encoded: base64) else { throw CocoaError(.fileReadCorruptFile) }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let url = folder.appending(path: Self.plain(name))
    try data.write(to: url, options: [.atomic, .completeFileProtection])
    return url
  }

  /// A name from another machine is never a way out of the folder.
  private static func plain(_ name: String) -> String {
    let plain = name.replacing("/", with: "_").replacing("\0", with: "")
    return plain.isEmpty || plain.allSatisfy { $0 == "." } ? "file" : plain
  }
}

struct SharedFile: Identifiable {
  let url: URL
  var id: URL { url }
}

struct FileShareSheet: UIViewControllerRepresentable {
  let file: URL

  func makeUIViewController(context: Context) -> UIActivityViewController {
    UIActivityViewController(activityItems: [file], applicationActivities: nil)
  }

  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
