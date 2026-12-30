import SwiftUI

#if canImport(UIKit)
  import UIKit
#else
  import AppKit
#endif

/// The fine line marks of the Chats screen, drawn as one set. Prefer ``RycoSymbol`` elsewhere.
public enum RycoLineGlyph: String, CaseIterable, Sendable {
  case approval
  case archive
  case chat
  case check
  case chevronDown = "chevron-down"
  case chevronRight = "chevron-right"
  case clock
  case cloud
  case copy
  case cross
  case desktop
  case disconnected
  case eyeOff = "eye-off"
  case filter
  case folder
  case gauge
  case gear
  case group
  case laptop
  case machines
  case merge
  case mini
  case offline
  case pc
  case pencil
  case pin
  case plan
  case plus
  case pullRequest = "pull-request"
  case pullRequestDraft = "pull-request-draft"
  case question
  case queue
  case retry
  case search
  case server
  case temporary
  case undo
  case warning

  /// The mark as a template image.
  public var image: Image { Image("Line/\(rawValue)", bundle: .module) }

  /// The mark inside a line of text, a little below the baseline.
  /// - Parameter trailing: the room between it and the next letter.
  @MainActor func text(size: CGFloat, trailing: CGFloat, color: Color) -> Text {
    Text(InlineImages.shared.image(self, size: size, trailing: trailing))
      .foregroundStyle(color)
      .baselineOffset(-size * 2 / 13)
  }
}

extension RycoMachineKind {
  /// The kind among the line marks.
  public var lineGlyph: RycoLineGlyph {
    switch self {
    case .laptop: .laptop
    case .desktop: .desktop
    case .miniPC: .mini
    case .workstation, .linux, .windows: .pc
    case .server: .server
    case .cloud: .cloud
    }
  }
}

/// A ``RycoLineGlyph`` in a square box, in the surrounding foreground style.
public struct RycoLineIcon: View {
  private let glyph: RycoLineGlyph
  private let size: CGFloat

  public init(_ glyph: RycoLineGlyph, size: CGFloat = 20) {
    self.glyph = glyph
    self.size = size
  }

  public var body: some View {
    glyph.image
      .resizable()
      .scaledToFit()
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }
}

/// Images for `Text`, which draws one at its own size and scales none. Kept, because every row of
/// a list asks for the same few.
@MainActor final class InlineImages {
  static let shared = InlineImages()

  private struct Key: Hashable {
    let name: String
    let size: CGSize
  }

  private var images: [Key: Image] = [:]

  func image(_ glyph: RycoLineGlyph, size: CGFloat, trailing: CGFloat) -> Image {
    let name = "Line/\(glyph.rawValue)"
    return image(Key(name: name, size: CGSize(width: size + trailing, height: size))) { _ in
      let rect = CGRect(x: 0, y: 0, width: size, height: size)
      #if canImport(UIKit)
        UIImage(named: name, in: .module, with: nil)?.draw(in: rect)
      #else
        Bundle.module.image(forResource: name)?.draw(in: rect)
      #endif
    }
  }

  /// A round bar that keeps the place of text on its way, as faint as ``RycoColorToken/subtleStrong``:
  /// text draws its images without the alpha of their color.
  func bar(_ size: CGSize) -> Image {
    image(Key(name: "", size: size)) { rect in
      #if canImport(UIKit)
        UIColor.black.withAlphaComponent(0.08).setFill()
        UIBezierPath(roundedRect: rect, cornerRadius: rect.height / 2).fill()
      #else
        NSColor.black.withAlphaComponent(0.08).setFill()
        NSBezierPath(
          roundedRect: rect, xRadius: rect.height / 2, yRadius: rect.height / 2
        ).fill()
      #endif
    }
  }

  private func image(_ key: Key, draw: @escaping (CGRect) -> Void) -> Image {
    if let image = images[key] { return image }
    #if canImport(UIKit)
      let drawn = UIGraphicsImageRenderer(size: key.size).image { _ in
        draw(CGRect(origin: .zero, size: key.size))
      }
      let image = Image(uiImage: drawn.withRenderingMode(.alwaysTemplate))
    #else
      let drawn = NSImage(size: key.size, flipped: false) { rect in
        draw(rect)
        return true
      }
      drawn.isTemplate = true
      let image = Image(nsImage: drawn)
    #endif
    images[key] = image
    return image
  }
}
