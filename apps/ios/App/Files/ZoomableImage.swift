import ImageIO
import SwiftUI
import UIKit

/// An image that fits the screen, and zooms with a pinch or a double tap.
struct ZoomableImage: UIViewRepresentable {
  let image: UIImage
  let label: String

  func makeUIView(context: Context) -> ZoomView { ZoomView() }

  func updateUIView(_ view: ZoomView, context: Context) {
    view.imageView.accessibilityLabel = label
    view.show(image)
  }

  /// Decodes off the main thread, no larger than a screen can use when zoomed in.
  @concurrent static func decode(_ base64: String) async -> UIImage? {
    guard let data = Data(base64Encoded: base64),
      let source = CGImageSourceCreateWithData(data as CFData, nil),
      let image = CGImageSourceCreateThumbnailAtIndex(
        source, 0,
        [
          kCGImageSourceCreateThumbnailFromImageAlways: true,
          kCGImageSourceCreateThumbnailWithTransform: true,
          kCGImageSourceShouldCacheImmediately: true,
          kCGImageSourceThumbnailMaxPixelSize: 4096,
        ] as CFDictionary)
    else { return nil }
    return UIImage(cgImage: image)
  }
}

final class ZoomView: UIScrollView, UIScrollViewDelegate {
  let imageView = UIImageView()
  private var fitted = CGSize.zero

  override init(frame: CGRect) {
    super.init(frame: frame)
    delegate = self
    showsHorizontalScrollIndicator = false
    showsVerticalScrollIndicator = false
    imageView.isAccessibilityElement = true
    imageView.accessibilityTraits = .image
    imageView.accessibilityIdentifier = "files.image"
    addSubview(imageView)
    let tap = UITapGestureRecognizer(target: self, action: #selector(toggleZoom))
    tap.numberOfTapsRequired = 2
    addGestureRecognizer(tap)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

  func show(_ image: UIImage) {
    guard imageView.image !== image else { return }
    imageView.image = image
    fitted = .zero
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if fitted != bounds.size { fit() }
    let size = imageView.frame.size
    imageView.center = CGPoint(
      x: max(size.width, bounds.width) / 2, y: max(size.height, bounds.height) / 2)
  }

  private func fit() {
    guard let size = imageView.image?.size, size.width > 0, size.height > 0, bounds.width > 0,
      bounds.height > 0
    else { return }
    fitted = bounds.size
    zoomScale = 1
    imageView.bounds = CGRect(origin: .zero, size: size)
    // A small image keeps its size.
    let fit = min(1, bounds.width / size.width, bounds.height / size.height)
    minimumZoomScale = fit
    maximumZoomScale = max(4, fit * 8)
    zoomScale = fit
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }

  func scrollViewDidZoom(_ scrollView: UIScrollView) { setNeedsLayout() }

  @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
    guard zoomScale <= minimumZoomScale * 1.01 else {
      return setZoomScale(minimumZoomScale, animated: true)
    }
    let scale = min(maximumZoomScale, max(minimumZoomScale * 3, 1))
    let point = tap.location(in: imageView)
    let size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
    zoom(
      to: CGRect(
        x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width,
        height: size.height), animated: true)
  }
}
