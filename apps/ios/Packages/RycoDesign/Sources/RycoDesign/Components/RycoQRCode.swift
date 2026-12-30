import CoreImage.CIFilterBuiltins
import SwiftUI

/// A QR code: dark modules on a light surface in both themes, because many scanners cannot read
/// it the other way round. Nothing shows for a text that is too long for one.
public struct RycoQRCode: View {
  @Environment(\.rycoLabels) private var words
  private let code: Matrix?
  private let size: CGFloat

  /// - Parameter size: the side of the surface, quiet zone included.
  public init(_ text: String, size: CGFloat = 220) {
    code = Matrix(text)
    self.size = size
  }

  public var body: some View {
    Canvas { context, canvas in
      guard let code else { return }
      // Four modules of quiet zone on each side, and whole pixels, so that no line shows between
      // two dark modules.
      let count = CGFloat(code.size + 8)
      let module =
        (canvas.width * context.environment.displayScale / count).rounded(.down)
        / context.environment.displayScale
      let inset = (canvas.width - module * CGFloat(code.size)) / 2
      var path = Path()
      for row in 0..<code.size {
        for column in 0..<code.size where code[row, column] {
          path.addRect(
            CGRect(
              x: inset + CGFloat(column) * module, y: inset + CGFloat(row) * module,
              width: module, height: module))
        }
      }
      context.fill(path, with: .color(.ryco.qrModule), style: FillStyle(antialiased: false))
    }
    .frame(width: size, height: size)
    .rycoSurface(.ryco.qrSurface, border: .ryco.border)
    .accessibilityElement()
    .accessibilityLabel(words["code"] ?? "QR code")
    .accessibilityAddTraits(.isImage)
  }

  /// The dark modules, without a quiet zone.
  struct Matrix {
    let size: Int
    private let dark: [Bool]

    subscript(row: Int, column: Int) -> Bool { dark[row * size + column] }

    init?(_ text: String) {
      let filter = CIFilter.qrCodeGenerator()
      filter.message = Data(text.utf8)
      filter.correctionLevel = "M"
      guard let image = filter.outputImage else { return nil }
      // One pixel a module, with a border of one.
      let side = Int(image.extent.width)
      var pixels = [UInt8](repeating: 0, count: side * side * 4)
      CIContext(options: [.useSoftwareRenderer: true]).render(
        image, toBitmap: &pixels, rowBytes: side * 4, bounds: image.extent, format: .RGBA8,
        colorSpace: CGColorSpace(name: CGColorSpace.sRGB))
      size = side - 2
      guard size > 0 else { return nil }
      dark = (1...size).flatMap { row in
        (1...(side - 2)).map { pixels[(row * side + $0) * 4] < 128 }
      }
    }
  }
}
