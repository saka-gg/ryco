import AppKit
import SwiftUI
import Testing

@testable import RycoDesign

/// Draws every gallery section to a PNG, for people to look at:
/// `~/Library/Caches/ryco-native/design-renders/<section>-<scheme>.png`.
///
/// `ImageRenderer` cannot draw materials, Liquid Glass, scroll views or controls that AppKit
/// draws (it puts a yellow placeholder there), so glass shows its opaque fallback.
@MainActor @Suite struct GalleryRenderTests {
  private static let directory = URL.cachesDirectory
    .appending(path: "ryco-native/design-renders", directoryHint: .isDirectory)

  @Test(arguments: RycoGallerySection.allCases, [ColorScheme.dark, .light])
  func renders(section: RycoGallerySection, scheme: ColorScheme) throws {
    let view = RycoGallerySectionView(section: section)
      .padding(.vertical, .ryco.x5)
      .frame(width: 393)
      .fixedSize(horizontal: false, vertical: true)
      .rycoRoot()
      .background(.ryco.screen)
      .environment(\.rycoGlassMode, .opaque)
      .environment(\.rycoIsSnapshot, true)
      .environment(\.colorScheme, scheme)
    let renderer = ImageRenderer(content: view)
    renderer.scale = 2
    let image = try #require(renderer.cgImage)
    #expect(image.width == 786)

    let bitmap = NSBitmapImageRep(cgImage: image)
    let token = RycoColorToken.screen
    let screen = scheme == .dark ? token.dark : token.light
    let corner = try #require(bitmap.colorAt(x: 0, y: 0)?.usingColorSpace(.sRGB))
    #expect(abs(corner.redComponent - screen.red) < 0.02)

    let png = try #require(bitmap.representation(using: .png, properties: [:]))
    try FileManager.default.createDirectory(at: Self.directory, withIntermediateDirectories: true)
    let name = "\(section)-\(scheme == .dark ? "dark" : "light").png"
    try png.write(to: Self.directory.appending(path: name))
  }
}
