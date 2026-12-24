import RycoDesign
import Testing
import UIKit

@testable import Ryco

/// Controls of the system outside SwiftUI's tint, such as those of its own sheets, take their color
/// from the asset catalog, which cannot refer to the token.
@MainActor @Suite struct TintTests {
  @Test(arguments: [UIUserInterfaceStyle.light, .dark])
  func theCatalogsAccentIsTheToken(style: UIUserInterfaceStyle) throws {
    let traits = UITraitCollection(userInterfaceStyle: style)
    let catalog = try #require(UIColor(named: "AccentColor"))
    #expect(
      components(catalog.resolvedColor(with: traits))
        == components(RycoColorToken.accent.platformColor.resolvedColor(with: traits)))
  }

  private func components(_ color: UIColor) -> [Int] {
    var (red, green, blue): (CGFloat, CGFloat, CGFloat) = (0, 0, 0)
    color.getRed(&red, green: &green, blue: &blue, alpha: nil)
    return [red, green, blue].map { Int(($0 * 255).rounded()) }
  }
}
