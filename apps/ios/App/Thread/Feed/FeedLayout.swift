import RycoRuntime
import UIKit

/// Rows of their own height, one under the other, and at the bottom while they do not fill the
/// screen. It keeps what the reader sees in place when a row above it turns out taller or shorter
/// than was estimated, or when older rows arrive.
final class FeedLayout: UICollectionViewLayout {
  struct Anchor {
    let id: RowID
    /// The row's top edge, measured from the top of the screen.
    let distance: CGFloat
  }

  private(set) var ids: [RowID] = []
  /// Estimates until a row was on screen.
  private var heights: [RowID: CGFloat] = [:]
  private var measured: Set<RowID> = []
  private var indexes: [RowID: Int] = [:]
  private var origins: [CGFloat] = []
  private var rowsHeight: CGFloat = 0
  private var width: CGFloat = 0
  private var isStale = true

  /// The height the content must have at least.
  var minimumHeight: CGFloat = 0 {
    didSet { if minimumHeight != oldValue { invalidateLayout() } }
  }
  /// The end stays in place instead of what is on screen; the list sees to that itself.
  var keepsEnd = true
  /// What must be where it is after the rows changed.
  var anchor: Anchor?

  func setRows(_ ids: [RowID], estimate: (Int) -> CGFloat) {
    var next: [RowID: CGFloat] = [:]
    next.reserveCapacity(ids.count)
    for (index, id) in ids.enumerated() { next[id] = heights[id] ?? estimate(index) }
    self.ids = ids
    heights = next
    measured.formIntersection(next.keys)
    isStale = true
  }

  func index(of id: RowID) -> Int? { indexes[id] }

  func frame(at index: Int) -> CGRect {
    CGRect(x: 0, y: origins[index], width: width, height: heights[ids[index]] ?? 0)
  }

  /// The first row whose bottom edge is below `y`.
  func firstIndex(below y: CGFloat) -> Int {
    var low = 0
    var high = ids.count
    while low < high {
      let middle = (low + high) / 2
      if origins[middle] + (heights[ids[middle]] ?? 0) > y { high = middle } else { low = middle + 1 }
    }
    return low
  }

  // MARK: UICollectionViewLayout

  override func prepare() {
    super.prepare()
    let width = collectionView?.bounds.width ?? 0
    if width != self.width {
      self.width = width
      // The old heights are the best estimates there are.
      measured = []
      isStale = true
    }
    let sum = isStale ? ids.reduce(0) { $0 + (heights[$1] ?? 0) } : rowsHeight
    let top = max(0, minimumHeight - sum)
    if !isStale, origins.first ?? top == top { return }
    isStale = false
    rowsHeight = sum
    var y = top
    origins = ids.map { id in
      defer { y += heights[id] ?? 0 }
      return y
    }
    indexes = Dictionary(uniqueKeysWithValues: ids.enumerated().map { ($1, $0) })
  }

  override var collectionViewContentSize: CGSize {
    CGSize(width: width, height: max(minimumHeight, rowsHeight))
  }

  override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
    // Before it has a width, a row would be measured without one.
    guard width > 0 else { return [] }
    var found: [UICollectionViewLayoutAttributes] = []
    var index = firstIndex(below: rect.minY)
    while index < ids.count, origins[index] < rect.maxY {
      found.append(attributes(at: index))
      index += 1
    }
    return found
  }

  override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    indexPath.item < ids.count ? attributes(at: indexPath.item) : nil
  }

  // Rows appear and leave where they are, without the default fade.
  override func initialLayoutAttributesForAppearingItem(at indexPath: IndexPath)
    -> UICollectionViewLayoutAttributes?
  { layoutAttributesForItem(at: indexPath) }

  override func finalLayoutAttributesForDisappearingItem(at indexPath: IndexPath)
    -> UICollectionViewLayoutAttributes?
  { nil }

  private func attributes(at index: Int) -> UICollectionViewLayoutAttributes {
    let attributes = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: index, section: 0))
    attributes.frame = frame(at: index)
    return attributes
  }

  override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
    newBounds.width != width
  }

  override func shouldInvalidateLayout(
    forPreferredLayoutAttributes preferred: UICollectionViewLayoutAttributes,
    withOriginalAttributes original: UICollectionViewLayoutAttributes
  ) -> Bool {
    guard preferred.indexPath.item < ids.count else { return false }
    let id = ids[preferred.indexPath.item]
    if abs(preferred.frame.height - (heights[id] ?? 0)) > 0.1 { return true }
    measured.insert(id)
    return false
  }

  override func invalidationContext(
    forPreferredLayoutAttributes preferred: UICollectionViewLayoutAttributes,
    withOriginalAttributes original: UICollectionViewLayoutAttributes
  ) -> UICollectionViewLayoutInvalidationContext {
    let context = super.invalidationContext(
      forPreferredLayoutAttributes: preferred, withOriginalAttributes: original)
    let index = preferred.indexPath.item
    guard index < ids.count, index < origins.count, let collectionView else { return context }
    let id = ids[index]
    let old = heights[id] ?? 0
    let change = preferred.frame.height - old
    let isAbove = index < heldIndex(in: collectionView)
    measured.insert(id)
    heights[id] = preferred.frame.height
    isStale = true
    context.contentSizeAdjustment = CGSize(width: 0, height: change)
    if !keepsEnd, isAbove, rowsHeight + min(0, change) > minimumHeight {
      context.contentOffsetAdjustment = CGPoint(x: 0, y: change)
    }
    return context
  }

  /// The row that stays where it is when others turn out taller or shorter: the first on screen
  /// that was there before. Those above it are new and came in from the top.
  private func heldIndex(in collectionView: UICollectionView) -> Int {
    let top = collectionView.contentOffset.y + collectionView.adjustedContentInset.top
    let first = firstIndex(below: top)
    var index = first
    while index < ids.count, origins[index] < collectionView.bounds.maxY {
      if measured.contains(ids[index]) { return index }
      index += 1
    }
    return first
  }

  override func targetContentOffset(forProposedContentOffset proposed: CGPoint) -> CGPoint {
    guard let anchor, let collectionView, let index = index(of: anchor.id) else { return proposed }
    let y = origins[index] - anchor.distance
    return CGPoint(x: proposed.x, y: max(y, -collectionView.adjustedContentInset.top))
  }
}
