import RycoDesign
import SwiftUI

/// The icon of a workspace file, as replies draw it beside a file's name.
public struct RycoFileIcon: View {
  private let path: String
  private let size: CGFloat

  public init(path: String, size: CGFloat = 16) {
    self.path = path
    self.size = size
  }

  public var body: some View {
    if let image = Self.load(path) {
      #if canImport(UIKit)
        Image(uiImage: image).resizable().scaledToFit().frame(width: size, height: size)
          .accessibilityHidden(true)
      #else
        Image(nsImage: image).resizable().scaledToFit().frame(width: size, height: size)
          .accessibilityHidden(true)
      #endif
    }
  }

  #if canImport(UIKit)
    /// For UIKit code. The icon keeps its own colors.
    public static func image(for path: String) -> UIImage? {
      load(path)?.withRenderingMode(.alwaysOriginal)
    }
  #endif

  private static func load(_ path: String) -> PlatformImage? {
    let name = "pierre_\(FileIcon.name(for: (path as NSString).lastPathComponent))"
    return Bundle.module.url(
      forResource: name, withExtension: "png", subdirectory: "FileIcons"
    ).flatMap { PlatformImage(contentsOfFile: $0.path) }
  }
}
