import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Copies the files another app shares. An extension has little memory, so nothing is read whole.
enum SharedFile {
  typealias Place = (_ extension: String) -> (url: URL, stored: String)

  struct Copy {
    let url: URL
    let stored: String
    /// As the other app calls it.
    let name: String?
    /// False for an image no agent can look at, which goes as a file.
    var isImage = false
  }

  /// What agents can look at, the best first.
  private static let images: [UTType] = [.png, .jpeg, .gif, .webP]

  @MainActor static func copy(_ provider: NSItemProvider, isImage: Bool, to place: Place) async
    -> Copy?
  {
    guard isImage else {
      let types = provider.registeredTypes.filter { $0 != .fileURL && $0 != .url }
      guard let type = types.first(where: { $0.conforms(to: .data) }) ?? types.first else {
        return await copyOfFileURL(provider, to: place)
      }
      let target = place(suffix(of: provider, type))
      guard let name = await provider.copyFile(as: type, to: target.url) else {
        return await copyOfFileURL(provider, to: place)
      }
      return Copy(url: target.url, stored: target.stored, name: name)
    }
    if let type = images.first(where: { provider.registeredTypes.contains($0) }) {
      let target = place(type.preferredFilenameExtension ?? "")
      if let name = await provider.copyFile(as: type, to: target.url) {
        return Copy(url: target.url, stored: target.stored, name: name, isImage: true)
      }
    }
    // A HEIC photo or a raw image: agents get a JPEG.
    let original = place("original")
    defer { try? FileManager.default.removeItem(at: original.url) }
    let target = place("jpg")
    if let type = provider.registeredTypes.first(where: { $0.conforms(to: .image) }),
      let name = await provider.copyFile(as: type, to: original.url)
    {
      if await writeJPEG(of: original.url, to: target.url) {
        let base = (name as NSString).deletingPathExtension
        return Copy(url: target.url, stored: target.stored, name: "\(base).jpg", isImage: true)
      }
      // A drawing, such as an SVG.
      let file = place(suffix(of: provider, type))
      guard (try? FileManager.default.moveItem(at: original.url, to: file.url)) != nil else {
        return nil
      }
      return Copy(url: file.url, stored: file.stored, name: name)
    }
    // An image without a file, such as a screenshot that was not saved.
    if let image = await provider.sharedImage(),
      let data = image.jpegData(compressionQuality: 0.9),
      (try? data.write(to: target.url, options: .completeFileProtection)) != nil
    {
      return Copy(url: target.url, stored: target.stored, name: nil, isImage: true)
    }
    return nil
  }

  @MainActor private static func copyOfFileURL(_ provider: NSItemProvider, to place: Place) async
    -> Copy?
  {
    guard let source = await provider.sharedURL(), source.isFileURL else { return nil }
    let target = place(source.pathExtension)
    let copied = await Task.detached {
      let scoped = source.startAccessingSecurityScopedResource()
      defer { if scoped { source.stopAccessingSecurityScopedResource() } }
      return copyProtected(source, to: target.url)
    }.value
    return copied
      ? Copy(url: target.url, stored: target.stored, name: source.lastPathComponent) : nil
  }

  private static func suffix(of provider: NSItemProvider, _ type: UTType) -> String {
    type.preferredFilenameExtension
      ?? ((provider.suggestedName ?? "") as NSString).pathExtension
  }

  static func copyProtected(_ source: URL, to target: URL) -> Bool {
    let files = FileManager.default
    do {
      try files.copyItem(at: source, to: target)
      try files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
      return true
    } catch {
      try? files.removeItem(at: target)
      return false
    }
  }

  // MARK: Images

  static func preview(of file: URL) async -> UIImage? {
    await Task.detached { scaled(file, to: 480).map { UIImage(cgImage: $0) } }.value
  }

  private static func writeJPEG(of file: URL, to target: URL) async -> Bool {
    await Task.detached {
      guard let image = scaled(file, to: 4096),
        let destination = CGImageDestinationCreateWithURL(
          target as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
      else { return false }
      let options = [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary
      CGImageDestinationAddImage(destination, image, options)
      return CGImageDestinationFinalize(destination)
    }.value
  }

  /// Decodes no more pixels than it returns, upright.
  private static func scaled(_ file: URL, to pixels: Int) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(file as CFURL, nil) else { return nil }
    let options =
      [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: pixels,
      ] as CFDictionary
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options)
  }
}

extension NSItemProvider {
  var registeredTypes: [UTType] { registeredTypeIdentifiers.compactMap { UTType($0) } }

  /// The file's own name once it is copied. iOS deletes its file when the callback returns.
  @MainActor fileprivate func copyFile(as type: UTType, to target: URL) async -> String? {
    await withCheckedContinuation { done in
      _ = loadFileRepresentation(for: type, openInPlace: false) { source, _, _ in
        guard let source, SharedFile.copyProtected(source, to: target) else {
          done.resume(returning: nil)
          return
        }
        done.resume(returning: source.lastPathComponent)
      }
    }
  }

  @MainActor func sharedURL() async -> URL? {
    await withCheckedContinuation { done in
      _ = loadObject(ofClass: URL.self) { url, _ in done.resume(returning: url) }
    }
  }

  @MainActor func sharedText() async -> String? {
    await withCheckedContinuation { done in
      _ = loadObject(ofClass: String.self) { text, _ in done.resume(returning: text) }
    }
  }

  @MainActor fileprivate func sharedImage() async -> UIImage? {
    guard canLoadObject(ofClass: UIImage.self) else { return nil }
    return await withCheckedContinuation { done in
      _ = loadObject(ofClass: UIImage.self) { image, _ in done.resume(returning: image as? UIImage) }
    }
  }
}
