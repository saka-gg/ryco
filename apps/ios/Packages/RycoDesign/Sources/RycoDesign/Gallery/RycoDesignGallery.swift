import SwiftUI

/// Every token and component in its states, for the app's debug menu.
///
/// Push it onto a `NavigationStack`: `NavigationLink("Design system") { RycoDesignGallery() }`.
public struct RycoDesignGallery: View {
  private enum Scheme: String, CaseIterable {
    case system = "System"
    case light = "Light"
    case dark = "Dark"

    var colorScheme: ColorScheme? {
      switch self {
      case .system: nil
      case .light: .light
      case .dark: .dark
      }
    }
  }

  @State private var scheme = Scheme.system
  @State private var baseSize = Double(RycoTypography.defaultBaseSize)
  @State private var usesOpaqueGlass = false

  public init() {}

  public var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: .ryco.x8) {
        settings.padding(.horizontal, .ryco.pageInset)
        ForEach(RycoGallerySection.allCases) { section in
          RycoGallerySectionView(section: section)
        }
      }
      .padding(.vertical, .ryco.x5)
    }
    .background(Color.ryco.screen.ignoresSafeArea())
    .navigationTitle("Design system")
    .rycoRoot(typography: RycoTypography(baseSize: baseSize))
    .environment(\.rycoGlassMode, usesOpaqueGlass ? .opaque : .automatic)
    .preferredColorScheme(scheme.colorScheme)
  }

  private var settings: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      RycoSegmentedControl(
        Scheme.allCases.map { RycoChoice($0.rawValue, value: $0) }, selection: $scheme)
      Stepper(
        "Base size \(Int(baseSize))", value: $baseSize,
        in: Double(
          RycoTypography.baseSizeRange.lowerBound)...Double(RycoTypography.baseSizeRange.upperBound)
      )
      .rycoFont(.body)
      Toggle("Opaque glass", isOn: $usesOpaqueGlass)
        .rycoFont(.body)
        .tint(.ryco.switchActive)
    }
    .rycoCard()
  }
}

enum RycoGallerySection: String, CaseIterable, Identifiable {
  case colors = "Colors"
  case typography = "Typography"
  case metrics = "Spacing, radii, motion"
  case icons = "Icons and marks"
  case controls = "Controls"
  case surfaces = "Surfaces and text"
  case overlays = "Menus, popovers, sheets"
  case states = "States"
  case badges = "Badges"
  case machines = "Machines"
  case chat = "Chat"

  var id: Self { self }
}

/// One section with its title. The render tests draw these.
struct RycoGallerySectionView: View {
  let section: RycoGallerySection

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x4) {
      Text(section.rawValue).rycoFont(.title, .bold)
      switch section {
      case .colors: GalleryColors()
      case .typography: GalleryTypography()
      case .metrics: GalleryMetrics()
      case .icons: GalleryIcons()
      case .controls: GalleryControls()
      case .surfaces: GallerySurfaces()
      case .overlays: GalleryOverlays()
      case .states: GalleryStates()
      case .badges: GalleryBadges()
      case .machines: GalleryMachines()
      case .chat: GalleryChat()
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, .ryco.pageInset)
  }
}

/// A labelled example.
struct GalleryItem<Content: View>: View {
  let title: String
  @ViewBuilder let content: Content

  init(_ title: String, @ViewBuilder content: () -> Content) {
    self.title = title
    self.content = content()
  }

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      Text(title)
        .rycoMono(.micro)
        .foregroundStyle(.ryco.foregroundMuted)
      content
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// A row that wraps to the next line when it is full.
struct GalleryFlow: Layout {
  var spacing: CGFloat = 8

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let frames = place(subviews, width: proposal.width ?? .infinity)
    return CGSize(
      width: frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    for (subview, frame) in zip(subviews, place(subviews, width: bounds.width)) {
      subview.place(
        at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
        proposal: ProposedViewSize(frame.size))
    }
  }

  private func place(_ subviews: Subviews, width: CGFloat) -> [CGRect] {
    var origin = CGPoint.zero
    var rowHeight: CGFloat = 0
    return subviews.map { subview in
      let size = subview.sizeThatFits(.unspecified)
      if origin.x > 0, origin.x + size.width > width {
        origin = CGPoint(x: 0, y: origin.y + rowHeight + spacing)
        rowHeight = 0
      }
      defer {
        origin.x += size.width + spacing
        rowHeight = max(rowHeight, size.height)
      }
      return CGRect(origin: origin, size: size)
    }
  }
}

#Preview {
  NavigationStack { RycoDesignGallery() }
}
