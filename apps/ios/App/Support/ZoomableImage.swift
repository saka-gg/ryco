import SwiftUI
import UIKit

/// An image that zooms by pinch and double tap.
struct ZoomableImage: UIViewRepresentable {
  /// What to draw an image at: more than any phone shows at once would only fill the memory.
  static let side: CGFloat = 4096

  let image: UIImage
  /// Whether a small image grows to the screen instead of keeping its size.
  var fills = true
  /// One that is swiped away goes back to its size.
  var isShown = true
  var onZoom: (Bool) -> Void = { _ in }

  func makeUIView(context: Context) -> ZoomScrollView { ZoomScrollView() }

  func updateUIView(_ view: ZoomScrollView, context: Context) {
    view.onZoom = onZoom
    view.show(image, fills: fills)
    if !isShown, view.zoomScale != 1 { view.zoomScale = 1 }
  }
}

final class ZoomScrollView: UIScrollView, UIScrollViewDelegate {
  var onZoom: (Bool) -> Void = { _ in }
  private var fills = true
  private let picture = UIImageView()
  private var laidOut = CGSize.zero

  init() {
    super.init(frame: .zero)
    delegate = self
    showsHorizontalScrollIndicator = false
    showsVerticalScrollIndicator = false
    contentInsetAdjustmentBehavior = .never
    // Not in the way of the swipe to the next image until there is something to move.
    isScrollEnabled = false
    picture.contentMode = .scaleAspectFit
    addSubview(picture)
    let tap = UITapGestureRecognizer(target: self, action: #selector(doubleTap))
    tap.numberOfTapsRequired = 2
    addGestureRecognizer(tap)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  func show(_ image: UIImage, fills: Bool) {
    self.fills = fills
    guard picture.image !== image else { return }
    picture.image = image
    laidOut = .zero
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.size != laidOut, let image = picture.image, bounds.width > 0,
      image.size.width > 0, image.size.height > 0
    else { return }
    laidOut = bounds.size
    zoomScale = 1
    let fit = min(bounds.width / image.size.width, bounds.height / image.size.height)
    let scale = fills ? fit : min(1, fit)
    // Far enough to see the pixels of a large one.
    maximumZoomScale = max(6, 2 / scale)
    picture.frame = CGRect(
      x: 0, y: 0, width: image.size.width * scale, height: image.size.height * scale)
    contentSize = picture.frame.size
    center()
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    center()
    let isZoomed = zoomScale > 1.01
    guard isScrollEnabled != isZoomed else { return }
    isScrollEnabled = isZoomed
    // Not inside the update that may have caused it.
    Task { @MainActor [onZoom] in onZoom(isZoomed) }
  }

  private func center() {
    contentInset = UIEdgeInsets(
      top: max(0, (bounds.height - picture.frame.height) / 2),
      left: max(0, (bounds.width - picture.frame.width) / 2), bottom: 0, right: 0)
  }

  @objc private func doubleTap(_ tap: UITapGestureRecognizer) {
    if zoomScale > 1.01 {
      setZoomScale(1, animated: true)
    } else {
      let point = tap.location(in: picture)
      let size = CGSize(width: bounds.width / 3, height: bounds.height / 3)
      zoom(
        to: CGRect(
          x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width,
          height: size.height), animated: true)
    }
  }
}
