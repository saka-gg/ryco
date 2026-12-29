import SwiftUI

struct GalleryColors: View {
  var body: some View {
    LazyVGrid(
      columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible())], alignment: .leading,
      spacing: .ryco.x2
    ) {
      ForEach(RycoColorToken.allCases, id: \.self) { token in
        HStack(spacing: .ryco.x2) {
          // Translucent tokens sit on the screen color, as they do in the app.
          Color(token.platformColor)
            .frame(width: 36, height: 28)
            .clipShape(.ryco(.badge))
            .overlay { RoundedRectangle.ryco(.badge).strokeBorder(.ryco.border, lineWidth: 1) }
          Text(token.rawValue)
            .rycoFont(size: 11, lineHeight: 14)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
        }
      }
    }
  }
}

struct GalleryTypography: View {
  @Environment(\.rycoTypography) private var typography

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x4) {
      ForEach(RycoTextStyle.allCases, id: \.self) { style in
        VStack(alignment: .leading, spacing: 0) {
          Text(
            "\(style.rawValue) \(Int(typography.fontSize(style)))/\(Int(typography.lineHeight(style)))"
          )
          .rycoMono(.micro)
          .foregroundStyle(.ryco.foregroundMuted)
          Text("Regular text").rycoFont(style)
          Text("Medium text").rycoFont(style, .medium)
          Text("Bold text").rycoFont(style, .bold)
        }
      }
      GalleryItem("mono, caption and body") {
        Text("let answer = 42").rycoMono(.caption)
        Text("let answer = 42").rycoMono(.body)
      }
      GalleryItem("line height: 23 pt lines") {
        paragraph.rycoFont(.body).background(.ryco.subtle)
      }
      GalleryItem("leading: relaxed") {
        paragraph.rycoFont(.body, leading: .relaxed).background(.ryco.subtle)
      }
      ForEach([11, 22], id: \.self) { size in
        GalleryItem("base size \(size)") {
          VStack(alignment: .leading, spacing: 0) {
            Text("Title").rycoFont(.title, .bold)
            Text("Body text follows the reader's size.").rycoFont(.body)
            Text("Label").rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          }
          .environment(\.rycoTypography, RycoTypography(baseSize: CGFloat(size)))
        }
      }
      GalleryItem("Dynamic Type: accessibility 2") {
        VStack(alignment: .leading, spacing: 0) {
          Text("Large title").rycoFont(.largeTitle, .bold)
          Text("Body").rycoFont(.body)
        }
        .dynamicTypeSize(.accessibility2)
      }
    }
  }

  private var paragraph: some View {
    Text("Ryco keeps the same line height on every line, so rows and paragraphs line up.")
  }
}

struct GalleryMetrics: View {
  @State private var isMoved = false

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x6) {
      GalleryItem(".ryco spacing") {
        VStack(alignment: .leading, spacing: .ryco.x1) {
          ForEach(RycoSpacing.all, id: \.name) { step in
            HStack(spacing: .ryco.x2) {
              Text(step.name).rycoMono(.micro).frame(width: 40, alignment: .leading)
              Rectangle().fill(.ryco.accent).frame(width: step.value, height: 10)
              Text("\(Int(step.value))").rycoMono(.micro).foregroundStyle(.ryco.foregroundMuted)
            }
          }
        }
      }
      GalleryItem("RycoRadius") {
        GalleryFlow {
          ForEach(RycoRadius.allCases, id: \.self) { radius in
            Text("\(String(describing: radius))\n\(Int(radius.rawValue))")
              .rycoMono(.micro)
              .multilineTextAlignment(.center)
              .frame(width: 76, height: 72)
              .rycoSurface(.ryco.card, border: .ryco.border, radius: radius)
          }
        }
      }
      GalleryItem("RycoMotion (tap)") {
        VStack(alignment: .leading, spacing: .ryco.x1) {
          ForEach(RycoMotion.allCases, id: \.self) { motion in
            HStack {
              Text(motion.rawValue).rycoMono(.micro).frame(width: 64, alignment: .leading)
              Circle()
                .fill(.ryco.accent)
                .frame(width: 14, height: 14)
                .frame(maxWidth: .infinity, alignment: isMoved ? .trailing : .leading)
                .rycoAnimation(motion, value: isMoved)
              Text("\(Int(motion.duration * 1000)) ms")
                .rycoMono(.micro)
                .foregroundStyle(.ryco.foregroundMuted)
            }
          }
        }
        .contentShape(.rect)
        .onTapGesture { isMoved.toggle() }
      }
    }
  }
}

struct GalleryIcons: View {
  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryItem("RycoSymbol") {
        HStack(spacing: .ryco.x4) {
          ForEach(["plus", "magnifyingglass", "checkmark", "folder.fill", "gearshape"], id: \.self) {
            RycoSymbol($0, size: 22)
          }
        }
        .foregroundStyle(.ryco.icon)
      }
      GalleryItem("RycoProviderIcon") {
        GalleryFlow(spacing: 14) {
          ForEach(RycoProviderIcon.Provider.allCases, id: \.self) { provider in
            VStack {
              RycoProviderIcon(provider, size: 28)
              Text(String(describing: provider)).rycoMono(.micro)
            }
          }
          VStack {
            RycoProviderIcon(driver: "someone-else", size: 28)
            Text("unknown").rycoMono(.micro)
          }
        }
      }
      GalleryItem("RycoSourceControlIcon") {
        HStack(spacing: .ryco.x5) {
          ForEach(RycoSourceControlIcon.Forge.allCases, id: \.self) {
            RycoSourceControlIcon($0, size: 28)
          }
        }
      }
      GalleryItem("RycoLineIcon") {
        GalleryFlow(spacing: 14) {
          ForEach(RycoLineGlyph.allCases, id: \.self) { RycoLineIcon($0, size: 22) }
        }
        .foregroundStyle(.ryco.foreground)
      }
      GalleryItem("RycoGlyphIcon") {
        GalleryFlow(spacing: 14) {
          ForEach(RycoGlyph.allCases, id: \.self) { RycoGlyphIcon($0, size: 22) }
        }
        .foregroundStyle(.ryco.iconMuted)
      }
    }
  }
}
