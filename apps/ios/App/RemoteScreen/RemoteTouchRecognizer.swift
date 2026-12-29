import UIKit

/// What one finger on a remote screen comes to.
enum RemoteTouch: Equatable {
  /// `follow` sends the finger itself: a device's screen feels every touch.
  case down(CGPoint)
  case move(CGPoint)
  case up(CGPoint)
  /// It was the first of two fingers, or the system took it away.
  case cancel(CGPoint)
  /// A page takes clicks and wheels instead.
  case tap(CGPoint)
  /// From `at`, by this much since the last one.
  case scroll(at: CGPoint, by: CGVector)
}

/// One finger is the remote screen's, two are the reader's own zoom. A finger waits a moment
/// before it counts, so that the first of two sends nothing.
final class RemoteTouchRecognizer: UIGestureRecognizer {
  enum Style { case follow, page }

  static let hold = 0.07
  static let slop: CGFloat = 4
  /// What still counts as a tap on a page.
  static let tapSlop: CGFloat = 10
  /// Room at the screen's edge for the swipe back.
  static let edge: CGFloat = 18

  var style = Style.follow
  /// Points in the coordinates of the view this sits on.
  var onTouch: ((RemoteTouch) -> Void)?

  private var finger: UITouch?
  private var start = CGPoint.zero
  private var last = CGPoint.zero
  private var isDown = false
  private var startsAtEdge = false
  private var wait: Timer?
  private let glide = Glide()

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    let stoppedGlide = glide.stop()
    let count = event.touches(for: self)?.count ?? touches.count
    guard finger == nil, count == 1, let touch = touches.first else {
      return end(isDown ? .cancelled : .failed)
    }
    finger = touch
    start = touch.location(in: view)
    last = start
    startsAtEdge = style == .page && touch.location(in: nil).x < Self.edge
    if style == .follow {
      wait = Timer.scheduledTimer(withTimeInterval: Self.hold, repeats: false) { [weak self] _ in
        MainActor.assumeIsolated { self?.press() }
      }
    } else if stoppedGlide {
      // It caught the page, as on any scroll view, and does not click it.
      isDown = true
      state = .began
    }
  }

  private func press() {
    wait?.invalidate()
    wait = nil
    guard finger != nil, !isDown else { return }
    isDown = true
    state = .began
    if style == .follow { onTouch?(.down(start)) }
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let finger, touches.contains(finger) else { return }
    let point = finger.location(in: view)
    if !isDown {
      guard distance(start, point) > (style == .follow ? Self.slop : Self.tapSlop) else { return }
      if startsAtEdge { return end(.failed) }
      press()
    } else {
      state = .changed
    }
    let by = CGVector(dx: point.x - last.x, dy: point.y - last.y)
    guard by != .zero else { return }
    last = point
    switch style {
    case .follow: onTouch?(.move(point))
    case .page:
      glide.follow(by, at: finger.timestamp)
      onTouch?(.scroll(at: start, by: by))
    }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let finger, touches.contains(finger) else { return }
    let point = finger.location(in: view)
    switch style {
    case .follow:
      press()
      onTouch?(.up(point))
    case .page:
      if isDown {
        glide.start(at: finger.timestamp) { [weak self, start] by in
          self?.onTouch?(.scroll(at: start, by: by))
        }
      } else {
        onTouch?(.tap(point))
      }
    }
    isDown = false
    end(.ended)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { end(.cancelled) }

  private func end(_ state: UIGestureRecognizer.State) {
    self.state = state
    forget()
  }

  override func reset() {
    super.reset()
    forget()
  }

  private func forget() {
    wait?.invalidate()
    wait = nil
    // The view was taken away, or input switched off, with the finger down.
    if isDown, style == .follow { onTouch?(.cancel(last)) }
    isDown = false
    finger = nil
  }

  /// What was going on is over: the finger is let go of, and the page stops.
  func stop() {
    glide.stop()
    guard finger != nil else { return }
    isEnabled = false
    isEnabled = true
  }

  private func distance(_ from: CGPoint, _ to: CGPoint) -> CGFloat {
    hypot(to.x - from.x, to.y - from.y)
  }
}

/// Lets a page run on after the finger, as a scroll view does.
@MainActor private final class Glide {
  private var recent: [(by: CGVector, at: TimeInterval)] = []
  private var velocity = CGVector.zero
  private var link: CADisplayLink?
  private var step: ((CGVector) -> Void)?
  /// `UIScrollView.DecelerationRate.normal`, per millisecond.
  private let rate = UIScrollView.DecelerationRate.normal.rawValue

  func follow(_ by: CGVector, at time: TimeInterval) {
    recent.append((by, time))
    recent.removeAll { time - $0.at > 0.08 }
  }

  func start(at time: TimeInterval, step: @escaping (CGVector) -> Void) {
    defer { recent = [] }
    recent.removeAll { time - $0.at > 0.08 }
    guard recent.count > 1, let first = recent.first else { return }
    let elapsed = max(time - first.at, 1 / 120)
    velocity = CGVector(
      dx: recent.map(\.by.dx).reduce(0, +) / elapsed,
      dy: recent.map(\.by.dy).reduce(0, +) / elapsed)
    guard hypot(velocity.dx, velocity.dy) > 120 else { return }
    self.step = step
    let link = CADisplayLink(target: Target(self), selector: #selector(Target.tick))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  /// - Returns: whether it was still moving.
  @discardableResult func stop() -> Bool {
    recent = []
    step = nil
    link?.invalidate()
    defer { link = nil }
    return link != nil
  }

  private func tick(_ link: CADisplayLink) {
    let elapsed = min(link.targetTimestamp - link.timestamp, 0.05)
    step?(CGVector(dx: velocity.dx * elapsed, dy: velocity.dy * elapsed))
    let slower = pow(rate, elapsed * 1000)
    velocity = CGVector(dx: velocity.dx * slower, dy: velocity.dy * slower)
    if hypot(velocity.dx, velocity.dy) < 20 { stop() }
  }

  /// A display link holds its target.
  private final class Target: NSObject {
    private weak var glide: Glide?
    init(_ glide: Glide) { self.glide = glide }

    @MainActor @objc func tick(_ link: CADisplayLink) {
      if let glide { glide.tick(link) } else { link.invalidate() }
    }
  }
}
