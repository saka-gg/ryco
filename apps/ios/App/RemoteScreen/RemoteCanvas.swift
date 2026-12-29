import RycoDesign
import RycoRuntime
import SwiftUI
import UIKit

/// The picture of a remote screen, as large as it fits: one finger and the keyboard are the
/// remote's, two fingers zoom and move the picture here.
struct RemoteCanvas: UIViewRepresentable {
  let screen: RemoteScreen
  let style: RemoteTouchRecognizer.Style
  /// Width over height of the unturned picture, before the first one says it.
  var aspect: CGFloat?
  /// Clockwise degrees.
  var rotation = 0
  /// The device or tab that shows. Another one gets nothing of what the reader did to the last.
  let subject: String?
  /// Without it one finger moves a zoomed picture too.
  let canDrive: Bool
  let label: String
  /// Of the field without a text that takes the keyboard.
  let keyboardLabel: String
  var hint: String?
  let identifier: String
  /// Points from 0 to 1 on the unturned picture, distances as a share of it.
  let onTouch: (RemoteTouch) -> Void
  let onType: (RemoteTyping) -> Void

  /// What the last update was about.
  final class Coordinator { var subject: String? }

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeUIView(context: Context) -> RemoteCanvasView { RemoteCanvasView(screen: screen) }

  func updateUIView(_ view: RemoteCanvasView, context: Context) {
    view.recognizer.style = style
    view.onTouch = onTouch
    view.keys.onType = onType
    view.keys.accessibilityLabel = keyboardLabel
    view.keyboardBar = screen.typingBarHeight
    if context.coordinator.subject != subject || !canDrive { view.recognizer.stop() }
    context.coordinator.subject = subject
    view.canDrive = canDrive
    view.corner = style == .follow ? RycoRadius.panel.rawValue : 0
    view.show(size: screen.pictureSize ?? aspect.map { CGSize(width: $0, height: 1) }, rotation)
    view.fit(screen.fits)
    view.setTyping(screen.isTyping && canDrive)
    let surface = view.surface
    surface.isAccessibilityElement = true
    surface.accessibilityLabel = label
    surface.accessibilityHint = hint
    surface.accessibilityIdentifier = identifier
    surface.accessibilityTraits = canDrive ? [.image, .allowsDirectInteraction] : .image
    // VoiceOver's own gestures work on it until the reader asks to touch through.
    surface.accessibilityDirectTouchOptions = .requiresActivation
  }

  static func dismantleUIView(_ view: RemoteCanvasView, coordinator: Coordinator) { view.stop() }
}

final class RemoteCanvasView: UIView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
  let recognizer = RemoteTouchRecognizer()
  let keys = RemoteKeys()
  /// The turned picture; what zooms.
  let surface = UIView()
  var onTouch: ((RemoteTouch) -> Void)?
  var keyboardBar: CGFloat = 0
  var canDrive = false {
    didSet { scroll.panGestureRecognizer.minimumNumberOfTouches = canDrive ? 2 : 1 }
  }
  var corner: CGFloat = 0 { didSet { surface.layer.cornerRadius = corner } }

  private let screen: RemoteScreen
  private let scroll = UIScrollView()
  /// The unturned picture inside.
  private let picture = UIView()
  private var pictureSize: CGSize?
  private var rotation = 0
  private var laidOut = CGSize.zero
  private var fits = 0
  /// The keyboard's top edge in the window, while it is up.
  private var keyboardTop: CGFloat?
  /// Where the reader last tapped, as a share of the surface: what they type into.
  private var lastTouch: CGPoint?

  init(screen: RemoteScreen) {
    self.screen = screen
    fits = screen.fits
    super.init(frame: .zero)
    clipsToBounds = true
    scroll.delegate = self
    scroll.maximumZoomScale = 5
    scroll.bouncesZoom = true
    scroll.delaysContentTouches = false
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.showsVerticalScrollIndicator = false
    scroll.showsHorizontalScrollIndicator = false
    scroll.scrollsToTop = false
    addSubview(scroll)
    surface.clipsToBounds = true
    scroll.addSubview(surface)
    picture.layer.addSublayer(screen.picture.videoLayer)
    picture.layer.addSublayer(screen.picture.imageLayer)
    surface.addSubview(picture)
    keys.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
    keys.accessibilityIdentifier = "remote.keys"
    addSubview(keys)
    keys.onResign = { [weak self] in self?.screen.isTyping = false }
    recognizer.delegate = self
    recognizer.onTouch = { [weak self] in self?.follow($0) }
    picture.addGestureRecognizer(recognizer)
    NotificationCenter.default.addObserver(
      self, selector: #selector(keyboardMoves),
      name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
  }

  required init?(coder: NSCoder) { fatalError() }

  /// The screen is left: nothing runs on.
  func stop() {
    recognizer.stop()
    recognizer.isEnabled = false
    onTouch = nil
    keys.onResign = nil
    keys.resignFirstResponder()
  }

  // MARK: Layout

  func show(size: CGSize?, _ rotation: Int) {
    let sameShape = pictureSize.map { $0.width / $0.height } == size.map { $0.width / $0.height }
    let turned = self.rotation != rotation
    pictureSize = size
    self.rotation = rotation
    if !sameShape || turned { lay() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if laidOut != bounds.size { lay() }
  }

  private func lay() {
    laidOut = bounds.size
    guard let pictureSize, pictureSize.height > 0, bounds.width > 0, bounds.height > 0 else {
      surface.isHidden = true
      return
    }
    surface.isHidden = false
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    scroll.zoomScale = 1
    scroll.frame = bounds
    let isSideways = rotation % 180 != 0
    let whole = isSideways
      ? CGSize(width: pictureSize.height, height: pictureSize.width) : pictureSize
    let scale = min(bounds.width / whole.width, bounds.height / whole.height)
    let fitted = CGSize(width: whole.width * scale, height: whole.height * scale)
    surface.frame = CGRect(origin: .zero, size: fitted)
    scroll.contentSize = fitted
    picture.transform = .identity
    picture.bounds = CGRect(
      origin: .zero,
      size: isSideways ? CGSize(width: fitted.height, height: fitted.width) : fitted)
    picture.center = CGPoint(x: fitted.width / 2, y: fitted.height / 2)
    picture.transform = CGAffineTransform(rotationAngle: CGFloat(rotation) * .pi / 180)
    screen.picture.videoLayer.frame = picture.bounds
    screen.picture.imageLayer.frame = picture.bounds
    CATransaction.commit()
    center()
    scroll.contentOffset = CGPoint(x: -scroll.contentInset.left, y: -scroll.contentInset.top)
  }

  /// In the middle of what the keyboard leaves free, while there is room; below it none is wasted.
  private func center() {
    let size = scroll.contentSize
    let covered = covered
    let free = bounds.height - covered
    let side = max(0, (bounds.width - size.width) / 2)
    let top = max(0, ((covered > 0 ? free : bounds.height) - size.height) / 2)
    scroll.contentInset = UIEdgeInsets(
      top: top, left: side, bottom: covered + (covered > 0 ? 0 : top), right: side)
  }

  /// What the keyboard hides of this view.
  private var covered: CGFloat {
    guard let keyboardTop, keys.isFirstResponder else { return 0 }
    return min(bounds.height * 0.8, max(0, convert(bounds, to: nil).maxY - keyboardTop + keyboardBar))
  }

  // MARK: Zoom

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { surface }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    center()
    let isZoomed = scroll.zoomScale > 1.01
    // This can come from a layout, in the middle of an update of the view that reads it.
    if screen.isZoomed != isZoomed {
      DispatchQueue.main.async { [screen] in screen.isZoomed = isZoomed }
    }
  }

  func fit(_ count: Int) {
    guard count != fits else { return }
    fits = count
    scroll.setZoomScale(1, animated: !UIAccessibility.isReduceMotionEnabled)
  }

  // MARK: Touch

  private func follow(_ touch: RemoteTouch) {
    let size = picture.bounds.size
    guard size.width > 0, size.height > 0 else { return }
    func share(_ point: CGPoint) -> CGPoint {
      CGPoint(
        x: min(1, max(0, point.x / size.width)), y: min(1, max(0, point.y / size.height)))
    }
    switch touch {
    case .down(let point):
      lastTouch = surfaceShare(of: point)
      onTouch?(.down(share(point)))
    case .move(let point): onTouch?(.move(share(point)))
    case .up(let point): onTouch?(.up(share(point)))
    case .cancel(let point): onTouch?(.cancel(share(point)))
    case .tap(let point):
      lastTouch = surfaceShare(of: point)
      onTouch?(.tap(share(point)))
    case .scroll(let at, let by):
      onTouch?(
        .scroll(at: share(at), by: CGVector(dx: by.dx / size.width, dy: by.dy / size.height)))
    }
  }

  private func surfaceShare(of point: CGPoint) -> CGPoint {
    let place = picture.convert(point, to: surface)
    return CGPoint(
      x: place.x / max(1, surface.bounds.width), y: place.y / max(1, surface.bounds.height))
  }

  /// Zooming goes on beside it; everything else, such as the swipe that goes back, waits for it.
  func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool { other.view === scroll }

  // MARK: Typing

  func setTyping(_ isTyping: Bool) {
    guard isTyping != keys.isFirstResponder else { return }
    // Not in the middle of an update: the keyboard changes the layout it belongs to.
    DispatchQueue.main.async { [self] in
      guard window != nil, isTyping == (screen.isTyping && canDrive) else { return }
      if isTyping { keys.becomeFirstResponder() } else { keys.resignFirstResponder() }
    }
  }

  @objc private func keyboardMoves(_ notification: Notification) {
    guard
      let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
      let window
    else { return }
    let top = window.convert(frame, from: window.screen.coordinateSpace).minY
    let next = top < window.bounds.maxY ? top : nil
    guard next != keyboardTop else { return }
    keyboardTop = next
    let duration =
      notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
    UIView.animate(withDuration: duration) { [self] in
      center()
      let free = bounds.height - covered
      let lowest = scroll.contentSize.height + scroll.contentInset.bottom - bounds.height
      var top = min(scroll.contentOffset.y, lowest)
      if covered > 0, let lastTouch {
        let place = lastTouch.y * scroll.contentSize.height
        if place > top + free - 60 || place < top { top = place - free * 0.4 }
        top = min(lowest, top)
      }
      scroll.contentOffset.y = max(-scroll.contentInset.top, top)
    }
  }
}

/// What the reader's keyboard sends.
enum RemoteTyping: Equatable {
  case text(String)
  case backspace, `return`, tab
}

/// Takes the phone's keyboard without a field of its own: what is typed goes on at once, and
/// nothing of it stays here. iOS treats it like a password, so it neither learns nor suggests, and
/// no keyboard of another company sees it.
final class RemoteKeys: UIView, UIKeyInput {
  var onType: ((RemoteTyping) -> Void)?
  var onResign: (() -> Void)?

  let hasText = true
  var isSecureTextEntry = true
  var autocorrectionType = UITextAutocorrectionType.no
  var autocapitalizationType = UITextAutocapitalizationType.none
  var spellCheckingType = UITextSpellCheckingType.no
  var smartQuotesType = UITextSmartQuotesType.no
  var smartDashesType = UITextSmartDashesType.no
  var smartInsertDeleteType = UITextSmartInsertDeleteType.no
  var inlinePredictionType = UITextInlinePredictionType.no

  override var canBecomeFirstResponder: Bool { true }

  override func becomeFirstResponder() -> Bool {
    let became = super.becomeFirstResponder()
    isAccessibilityElement = became
    return became
  }

  override func resignFirstResponder() -> Bool {
    let resigned = super.resignFirstResponder()
    if resigned {
      isAccessibilityElement = false
      onResign?()
    }
    return resigned
  }

  func insertText(_ text: String) {
    switch text {
    case "\n": onType?(.return)
    case "\t": onType?(.tab)
    default: onType?(.text(text))
    }
  }

  func deleteBackward() { onType?(.backspace) }
}
