import RycoDesign
import RycoMarkdown
import SwiftUI

/// The line around the match the reader is at, in a text SwiftUI draws. It also says where the
/// match is, so that the conversation can scroll to it.
struct CurrentMatch: View {
  let rects: [CGRect]
  let onShow: MarkdownMatchAction

  var body: some View {
    ZStack(alignment: .topLeading) {
      ForEach(Array(rects.enumerated()), id: \.offset) { _, rect in
        let shape = RoundedRectangle(cornerRadius: MatchLook.radius)
        shape.fill(.ryco.warning.opacity(MatchLook.currentFill - MatchLook.fill))
          .overlay { shape.strokeBorder(.ryco.foreground, lineWidth: MatchLook.lineWidth) }
          .frame(width: rect.width, height: rect.height)
          .offset(x: rect.minX, y: rect.minY)
      }
      if let first = rects.first {
        Place(onShow: onShow)
          .frame(width: first.width, height: first.height)
          .offset(x: first.minX, y: first.minY)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

private struct Place: UIViewRepresentable {
  let onShow: MarkdownMatchAction

  func makeUIView(context: Context) -> PlaceView { PlaceView() }
  func updateUIView(_ view: PlaceView, context: Context) { view.onShow = onShow }
}

private final class PlaceView: UIView {
  var onShow: MarkdownMatchAction?
  private var told: CGRect?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    told = nil
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // Where it is in its row, which a scroll does not change.
    var row: UIView = self
    while let parent = row.superview, !(row is UICollectionViewCell) { row = parent }
    let place = convert(bounds, to: row)
    guard window != nil, place != told else { return }
    told = place
    Task { @MainActor in if self.window != nil { self.onShow?(self.bounds, self) } }
  }
}
