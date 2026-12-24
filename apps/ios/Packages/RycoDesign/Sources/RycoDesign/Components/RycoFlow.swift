import SwiftUI

/// A row that wraps to the next line when it is full. The items of a line are centered on it.
public struct RycoFlow: Layout {
  private let spacing: CGFloat
  private let lineSpacing: CGFloat

  /// - Parameter lineSpacing: between the lines; `spacing` when left out.
  public init(spacing: CGFloat = 8, lineSpacing: CGFloat? = nil) {
    self.spacing = spacing
    self.lineSpacing = lineSpacing ?? spacing
  }

  public func sizeThatFits(
    proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) -> CGSize {
    let frames = place(subviews, width: proposal.width ?? .infinity)
    return CGSize(width: frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
  }

  public func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    for (subview, frame) in zip(subviews, place(subviews, width: bounds.width)) {
      subview.place(
        at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
        proposal: ProposedViewSize(frame.size))
    }
  }

  private func place(_ subviews: Subviews, width: CGFloat) -> [CGRect] {
    let sizes = subviews.map { subview in
      let size = subview.sizeThatFits(.unspecified)
      // An item wider than the row has to fit into it.
      return size.width > width
        ? subview.sizeThatFits(ProposedViewSize(width: width, height: nil)) : size
    }
    return Self.frames(of: sizes, width: width, spacing: spacing, lineSpacing: lineSpacing)
  }

  static func frames(
    of sizes: [CGSize], width: CGFloat, spacing: CGFloat, lineSpacing: CGFloat
  ) -> [CGRect] {
    var frames: [CGRect] = []
    var line: [CGRect] = []
    var y: CGFloat = 0
    func finishLine() {
      let height = line.map(\.height).max() ?? 0
      frames += line.map { $0.offsetBy(dx: 0, dy: y + (height - $0.height) / 2) }
      y += height + lineSpacing
      line = []
    }
    for size in sizes {
      var x = line.last.map { $0.maxX + spacing } ?? 0
      if !line.isEmpty, x + size.width > width {
        finishLine()
        x = 0
      }
      line.append(CGRect(origin: CGPoint(x: x, y: 0), size: size))
    }
    finishLine()
    return frames
  }
}
