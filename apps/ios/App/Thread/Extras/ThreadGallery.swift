import RycoDesign
import RycoRuntime
import SwiftUI

/// The images of a chat, one a page, over the whole screen.
struct ThreadGallery: View {
  let first: ThreadOpened

  @Environment(ThreadActions.self) private var actions
  @Environment(\.dismiss) private var dismiss
  @State private var images: [ThreadOpened] = []
  @State private var shown: String?
  @State private var isZoomed = false
  @State private var pull: CGFloat = 0
  @GestureState private var isPulling = false
  @State private var isLeaving = false
  @State private var shared: URL?

  var body: some View {
    let index = images.firstIndex { $0.id == shown } ?? 0
    ScrollView(.horizontal) {
      LazyHStack(spacing: 0) {
        ForEach(Array(images.enumerated()), id: \.element.id) { place, image in
          GalleryPage(image: image, isShown: place == index, isNear: abs(place - index) <= 1) {
            isZoomed = $0
          }
          .containerRelativeFrame(.horizontal)
        }
      }
      .scrollTargetLayout()
    }
    .scrollTargetBehavior(.paging)
    .scrollPosition(id: $shown)
    .scrollIndicators(.hidden)
    .scrollDisabled(isZoomed)
    .offset(y: pull)
    .ignoresSafeArea()
    .background(Color.black.opacity(1 - min(pull / 600, 0.5)).ignoresSafeArea())
    .simultaneousGesture(pullDown)
    .safeAreaInset(edge: .top, spacing: 0) { bar(index) }
    .environment(\.colorScheme, .dark)
    .threadShare($shared)
    // Also when something else took the touch, which ends no drag.
    .onChange(of: isPulling) {
      if !isPulling, !isLeaving { withAnimation(.snappy) { pull = 0 } }
    }
    .onChange(of: shown) { isZoomed = false }
    .onAppear {
      guard images.isEmpty else { return }
      let all = actions.images()
      // One the timeline no longer shows, such as from the list of artifacts, stands alone.
      images = all.contains { $0.id == first.id } ? all : [first]
      shown = first.id
    }
    .accessibilityAction(.escape) { dismiss() }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("thread.gallery")
  }

  private func bar(_ index: Int) -> some View {
    HStack(spacing: 0) {
      button("xmark", actions.words.close) { dismiss() }
        .accessibilityIdentifier("thread.gallery.close")
      VStack(spacing: 0) {
        if images.indices.contains(index) {
          Text(images[index].attachment.name).rycoFont(.label, .medium).lineLimit(1)
        }
        if images.count > 1 {
          Text("\(index + 1) / \(images.count)").rycoFont(.caption).monospacedDigit()
            .opacity(0.7)
            .accessibilityIdentifier("thread.gallery.count")
        }
      }
      .foregroundStyle(.white)
      .frame(maxWidth: .infinity)
      button("square.and.arrow.up", actions.words.shareOrSave) {
        guard images.indices.contains(index) else { return }
        let image = images[index]
        Task { shared = await actions.readable(image.attachment, of: image.messageId) }
      }
      .accessibilityIdentifier("thread.gallery.share")
    }
    .padding(.horizontal, .ryco.x2)
    .background(Color.black.opacity(0.4).ignoresSafeArea(edges: .top))
  }

  private func button(
    _ symbol: String, _ label: String, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      RycoSymbol(symbol, size: 17, weight: .medium).foregroundStyle(.white)
        .frame(width: 44, height: 44)
        .contentShape(.rect)
    }
    .buttonStyle(.rycoPress)
    .accessibilityLabel(label)
  }

  private var pullDown: some Gesture {
    DragGesture(minimumDistance: 20)
      .updating($isPulling) { _, isPulling, _ in isPulling = true }
      .onChanged { drag in
        guard !isZoomed, drag.translation.height > abs(drag.translation.width) else { return }
        pull = max(0, drag.translation.height)
      }
      .onEnded { _ in
        guard !isZoomed, pull > 120 else { return }
        isLeaving = true
        dismiss()
      }
  }
}

private struct GalleryPage: View {
  let image: ThreadOpened
  let isShown: Bool
  let isNear: Bool
  let onZoom: (Bool) -> Void

  @Environment(ThreadActions.self) private var actions
  @State private var original: UIImage?
  @State private var failed = false
  @State private var attempt = 0

  /// More than any phone shows at once; what is larger would only fill the memory.
  private static let side: CGFloat = 4096

  var body: some View {
    let picture = original ?? actions.tile(of: image)
    ZStack {
      if let picture {
        ZoomView(image: picture, isShown: isShown, onZoom: onZoom)
          .accessibilityElement()
          .accessibilityLabel(image.attachment.name)
          .accessibilityAddTraits(.isImage)
      }
      if failed {
        Button("\(actions.words.imageFailed)\n\(actions.words.tryAgain)") { attempt += 1 }
          .rycoFont(.label, .medium)
          .foregroundStyle(.white)
          .padding(.ryco.x4)
          .background(Color.black.opacity(0.6), in: .ryco(.card))
          .padding(.ryco.x6)
      } else if original == nil {
        ProgressView().tint(.white)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    // One beside it is ready before the swipe, unless it is large enough to be asked for.
    .task(id: [isShown || (isNear && image.attachment.autoLoad) ? 1 : 0, isNear ? 1 : 0, attempt]) {
      guard isNear else {
        original = nil
        return
      }
      guard original == nil, isShown || image.attachment.autoLoad else { return }
      failed = false
      do {
        let file = try await actions.file(image.attachment, of: image.messageId)
        original = await ThreadPicture.read(file, side: Self.side)
        failed = original == nil
      } catch {
        failed = !Task.isCancelled
      }
    }
  }
}

/// An image that zooms by pinch and double tap.
private struct ZoomView: UIViewRepresentable {
  let image: UIImage
  let isShown: Bool
  let onZoom: (Bool) -> Void

  func makeUIView(context: Context) -> ZoomScrollView { ZoomScrollView() }

  func updateUIView(_ view: ZoomScrollView, context: Context) {
    view.onZoom = onZoom
    view.show(image)
    if !isShown, view.zoomScale != 1 { view.zoomScale = 1 }
  }
}

private final class ZoomScrollView: UIScrollView, UIScrollViewDelegate {
  var onZoom: (Bool) -> Void = { _ in }
  private let picture = UIImageView()
  private var laidOut = CGSize.zero

  init() {
    super.init(frame: .zero)
    delegate = self
    maximumZoomScale = 6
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

  func show(_ image: UIImage) {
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
    let scale = min(bounds.width / image.size.width, bounds.height / image.size.height)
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
