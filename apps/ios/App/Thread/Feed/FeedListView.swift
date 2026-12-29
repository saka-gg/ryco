import RycoRuntime
import SwiftUI
import UIKit

/// Where the list is, for what changes with it.
struct FeedScroll {
  /// The top edge of what is visible.
  var offset: CGFloat
  /// What is left below.
  var distanceFromEnd: CGFloat
  /// The reader's drag or its momentum moved it, not an arriving message.
  var byReader: Bool
}

/// The scrolling list under the conversation. It is UIKit's, because SwiftUI's lazy stack can
/// neither hold the reader's place when older messages arrive above nor stay at an end that grows
/// with every word.
final class FeedListView: UICollectionView, UICollectionViewDataSource, UICollectionViewDelegate {
  var content: ((RowID) -> AnyView)?
  var onFollowChange: ((Bool) -> Void)?
  var onScroll: ((FeedScroll) -> Void)?
  /// The reader goes elsewhere themselves.
  var onReaderScroll: (() -> Void)?
  /// The start of what is loaded comes near. Answers whether it asked for older rows.
  var onReachStart: ((_ readerDragged: Bool) -> Bool)?

  private let feedLayout = FeedLayout()
  private(set) var follow = FeedFollow()
  private var readerDragged = false
  /// On its way to the end with an animation, which must not be cut short.
  private var isJumping = false
  private var isPinning = false
  /// The oldest row when older ones were last asked for: once per page.
  private var askedAt: RowID?
  /// The same without a scroll, for rows that do not fill the screen. A page that failed must not
  /// be asked for over and over by this.
  private var askedWithoutScrollAt: RowID?
  /// Rows that are no message, such as the button for older ones: nothing is held in place by them.
  private var leadingRows = 0
  private var shownWidth: CGFloat = 0
  /// Where the last scroll left the list, to tell which way the next one goes.
  private var lastScroll: (offset: CGFloat, end: CGFloat) = (0, 0)

  init() {
    super.init(frame: .zero, collectionViewLayout: feedLayout)
    register(FeedCell.self, forCellWithReuseIdentifier: "row")
    dataSource = self
    delegate = self
    backgroundColor = .clear
    contentInsetAdjustmentBehavior = .never
    // The screen lays its own fade under the floating header. The system's would dim and blur the
    // rows only up to a hard line, with text to read right above it.
    if #available(iOS 26, *) { topEdgeEffect.isHidden = true }
    keyboardDismissMode = .interactive
    alwaysBounceVertical = true
    allowsSelection = false
    accessibilityIdentifier = "thread.timeline"
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  // MARK: Rows

  func show(_ ids: [RowID], leadingRows: Int, estimate: (Int) -> CGFloat) {
    let old = feedLayout.ids
    if ids == old { return }
    self.leadingRows = leadingRows
    guard !old.isEmpty, !ids.isEmpty, window != nil else {
      let held = old.isEmpty || follow.isFollowing ? nil : anchor(keeping: Set(ids))
      feedLayout.setRows(ids, estimate: estimate)
      feedLayout.invalidateLayout()
      reloadData()
      hold(held)
      return
    }
    // A batch update asks the list how many rows it has first.
    layoutIfNeeded()
    feedLayout.anchor = follow.isFollowing ? nil : anchor(keeping: Set(ids))
    let changes = ids.difference(from: old)
    isUpdating = true
    UIView.performWithoutAnimation {
      performBatchUpdates {
        feedLayout.setRows(ids, estimate: estimate)
        for change in changes {
          switch change {
          case .remove(let offset, _, _): deleteItems(at: [IndexPath(item: offset, section: 0)])
          case .insert(let offset, _, _): insertItems(at: [IndexPath(item: offset, section: 0)])
          }
        }
      }
      layoutIfNeeded()
    }
    isUpdating = false
    feedLayout.anchor = nil
    askIfAtStart()
  }

  /// Draws these rows from their content again.
  func redraw(_ ids: [RowID]) {
    let paths = ids.compactMap { feedLayout.index(of: $0) }.map { IndexPath(item: $0, section: 0) }
    if !paths.isEmpty { reconfigureItems(at: paths) }
  }

  /// After a reload, which forgets where things were.
  private func hold(_ anchor: FeedLayout.Anchor?) {
    guard let anchor else { return }
    super.layoutSubviews()
    if let index = feedLayout.index(of: anchor.id) {
      contentOffset.y = feedLayout.frame(at: index).minY - anchor.distance
    }
  }

  func has(_ id: RowID) -> Bool { feedLayout.ids.contains(id) }

  /// The first message on screen that is still there afterwards.
  private func anchor(keeping ids: Set<RowID>) -> FeedLayout.Anchor? {
    let top = contentOffset.y + contentInset.top
    var index = max(feedLayout.firstIndex(below: top), leadingRows)
    while index < feedLayout.ids.count {
      let id = feedLayout.ids[index]
      if ids.contains(id) {
        return FeedLayout.Anchor(
          id: id, distance: feedLayout.frame(at: index).minY - contentOffset.y)
      }
      index += 1
    }
    return nil
  }

  func setInsets(top: CGFloat, bottom: CGFloat) {
    let insets = UIEdgeInsets(top: top, left: 0, bottom: bottom, right: 0)
    if insets == contentInset { return }
    // UIKit moves the content with its top inset, also under a reader's eyes.
    let offset = contentOffset
    let wasUpdating = isUpdating
    isUpdating = true
    contentInset = insets
    verticalScrollIndicatorInsets = insets
    // By its bounds, which lets a flick go on.
    if !follow.isFollowing, contentOffset != offset { bounds.origin = offset }
    isUpdating = wasUpdating
    setNeedsLayout()
    layoutIfNeeded()
  }

  // MARK: The end

  private var endOffset: CGFloat {
    max(-contentInset.top, contentSize.height + contentInset.bottom - bounds.height)
  }
  private var isAtEnd: Bool { contentOffset.y >= endOffset - 1 }
  /// The offset and the content's size change one after the other, which can look like the end.
  private var isUpdating = false

  override func layoutSubviews() {
    if bounds.width != shownWidth { widthChanged() }
    feedLayout.keepsEnd = follow.isFollowing
    feedLayout.minimumHeight = max(0, bounds.height - contentInset.top - contentInset.bottom)
    super.layoutSubviews()
    if follow.isFollowing, !isJumping, !isPinning { pinToEnd() }
    if !isUpdating, feedLayout.ids.count > leadingRows,
      askedWithoutScrollAt != feedLayout.ids[leadingRows], askIfAtStart()
    {
      askedWithoutScrollAt = feedLayout.ids[leadingRows]
    }
  }

  private func pinToEnd() {
    isPinning = true
    // Rows that come on screen at the end are measured there, which moves it again.
    for _ in 0..<8 where abs(contentOffset.y - endOffset) > 0.5 {
      contentOffset.y = endOffset
      super.layoutSubviews()
    }
    isPinning = false
  }

  /// Rows keep the size they were measured with until they are made again.
  private func widthChanged() {
    let anchor = follow.isFollowing || shownWidth == 0 ? nil : anchor(keeping: Set(feedLayout.ids))
    shownWidth = bounds.width
    feedLayout.invalidateLayout()
    reloadData()
    hold(anchor)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // An animation ends without a word when the list leaves the screen.
    if window == nil { isJumping = false } else { setNeedsLayout() }
  }

  func jumpToLatest() {
    send(.reset)
    let distance = endOffset - contentOffset.y
    guard distance > 1, window != nil, !UIAccessibility.isReduceMotionEnabled else {
      isJumping = false
      setNeedsLayout()
      return
    }
    isJumping = true
    // Only the last stretch is animated: rows on the way would be built just to fly by.
    if distance > bounds.height * 2 {
      contentOffset.y = endOffset - bounds.height
      super.layoutSubviews()
    }
    setContentOffset(CGPoint(x: 0, y: endOffset), animated: true)
  }

  func isShowing(_ id: RowID) -> Bool {
    indexPathsForVisibleItems.contains { feedLayout.ids[$0.item] == id }
  }

  /// Goes to a row and stays there, a third of the way down the screen.
  func scroll(to id: RowID) {
    layoutIfNeeded()
    guard let index = feedLayout.index(of: id) else { return }
    goTo { self.feedLayout.frame(at: index).minY }
  }

  /// The same for a place in a row on screen.
  func scroll(to rect: CGRect, in view: UIView) {
    layoutIfNeeded()
    guard view.isDescendant(of: self) else { return }
    goTo { view.isDescendant(of: self) ? self.convert(rect, from: view).minY : nil }
  }

  private func goTo(_ top: () -> CGFloat?) {
    send(.leftEnd)
    isJumping = false
    let visible = bounds.height - contentInset.top - contentInset.bottom
    // Again until it stays: the rows around it are measured once they are near.
    for _ in 0..<8 {
      guard let top = top() else { return }
      let wanted = top - contentInset.top - visible * 0.3
      let target = min(max(wanted, -contentInset.top), endOffset)
      if abs(contentOffset.y - target) < 0.5 { break }
      contentOffset.y = target
      super.layoutSubviews()
    }
  }

  private func send(_ event: FeedFollow.Event) {
    let before = follow.isFollowing
    follow.handle(event)
    if before != follow.isFollowing { onFollowChange?(follow.isFollowing) }
  }

  @discardableResult private func askIfAtStart() -> Bool {
    guard feedLayout.ids.count > leadingRows, bounds.height > 0, shownWidth > 0, !isJumping
    else { return false }
    let first = feedLayout.ids[leadingRows]
    let isNear = contentOffset.y + contentInset.top < bounds.height * 0.35
    guard isNear, first != askedAt, onReachStart?(readerDragged) == true else { return false }
    askedAt = first
    return true
  }

  /// After a page that could not be read, arriving at the start asks again.
  func askAgain() { askedAt = nil }

  // MARK: UICollectionViewDataSource

  func collectionView(_ view: UICollectionView, numberOfItemsInSection section: Int) -> Int {
    feedLayout.ids.count
  }

  func collectionView(_ view: UICollectionView, cellForItemAt indexPath: IndexPath)
    -> UICollectionViewCell
  {
    let cell = view.dequeueReusableCell(withReuseIdentifier: "row", for: indexPath)
    if let content {
      let id = feedLayout.ids[indexPath.item]
      let width = bounds.width
      cell.contentConfiguration = UIHostingConfiguration {
        RowWidth(width: width) { content(id).id(id) }
      }
      .margins(.all, 0)
    }
    return cell
  }

  // MARK: UIScrollViewDelegate

  func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    readerDragged = true
    isJumping = false
    onReaderScroll?()
    send(.dragBegan)
  }

  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    send(.dragEnded(atEnd: isAtEnd, carriesOn: decelerate))
  }

  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
    send(.momentumEnded(atEnd: isAtEnd))
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    if !isUpdating {
      onScroll?(
        FeedScroll(
          offset: contentOffset.y, distanceFromEnd: endOffset - contentOffset.y,
          byReader: isTracking || isDecelerating))
    }
    // The first steps of an animation away from the end are so small that it still is there.
    let movesBack = contentOffset.y < lastScroll.offset && endOffset == lastScroll.end
    lastScroll = (contentOffset.y, endOffset)
    if !isPinning, !isJumping, !isUpdating, !follow.isFollowing {
      send(.scrolled(atEnd: isAtEnd && !movesBack))
    }
    if !follow.isFollowing { askIfAtStart() }
  }

  func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
    isJumping = false
    setNeedsLayout()
  }

  func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
    readerDragged = true
    onReaderScroll?()
    send(.leftEnd)
    return true
  }

  // VoiceOver scrolls a page at a time without a drag.
  override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
    readerDragged = true
    onReaderScroll?()
    // A page forward from the end goes nowhere.
    if !(isAtEnd && (direction == .down || direction == .next)) { send(.leftEnd) }
    return super.accessibilityScroll(direction)
  }
}

/// Has the list's width from the start. A cell asks its content for an ideal size first and keeps
/// that height when the width happens to fit; a text without a width does not know its height.
private struct RowWidth: Layout {
  let width: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let height = subviews.first?.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
    return CGSize(width: width, height: height ?? 0)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: width, height: nil))
  }
}

/// A row that takes its new height at once: a reply grows many times a second, and an animated
/// step would lag behind the next.
private final class FeedCell: UICollectionViewCell {
  /// Else a row that scrolls under the status bar grows by its height.
  override var safeAreaInsets: UIEdgeInsets { .zero }

  override func invalidateIntrinsicContentSize() {
    UIView.performWithoutAnimation { super.invalidateIntrinsicContentSize() }
  }
}
