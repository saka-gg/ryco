import SwiftUI

/// An SF Symbol fitted into a square box, monochrome, as the old `SymbolView` draws it.
/// It takes the surrounding foreground style; it is decorative unless it gets a label.
public struct RycoSymbol: View {
  private let name: String
  private let size: CGFloat
  private let weight: Font.Weight

  public init(_ name: String, size: CGFloat = 24, weight: Font.Weight = .regular) {
    self.name = name
    self.size = size
    self.weight = weight
  }

  public var body: some View {
    Image(systemName: name)
      .resizable()
      .scaledToFit()
      .fontWeight(weight)
      .symbolRenderingMode(.monochrome)
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }
}

/// The outline marks that have no SF Symbol of the same shape (Tabler icons, MIT).
public enum RycoGlyph: String, CaseIterable, Sendable {
  case activity
  case alertCircle = "alert-circle"
  case brain
  case circleDot = "circle-dot"
  case clock
  case coin
  case database
  case fileDiff = "file-diff"
  case folder
  case gitBranch = "git-branch"
  case gitFork = "git-fork"
  case gitMerge = "git-merge"
  case gitPullRequest = "git-pull-request"
  case message
  case messages
  case sparkles
  case stack = "stack-2"
  case ticket
  case tool

  /// The mark as a template image.
  public var image: Image { Image("Glyph/\(rawValue)", bundle: .module) }
}

/// A ``RycoGlyph`` in a square box, in the surrounding foreground style.
public struct RycoGlyphIcon: View {
  private let glyph: RycoGlyph
  private let size: CGFloat

  public init(_ glyph: RycoGlyph, size: CGFloat = 16) {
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
