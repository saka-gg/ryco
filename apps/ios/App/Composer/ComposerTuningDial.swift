import RycoDesign
import RycoRuntime
import SwiftUI

/// How the model in use works: its speed, how hard it thinks, and how much it can read.
struct ComposerTuningDial: View {
  let choice: ComposerModelChoice
  let dial: ComposerDial
  let modelLabel: String
  let onReveal: () -> Void

  private var stop: ComposerDialStop? {
    guard let scale = dial.scale, scale.stops.indices.contains(scale.index) else { return nil }
    return scale.stops[scale.index]
  }

  private var tone: ComposerEffortTone {
    if dial.scale?.kind == .thinking { return stop?.id == "off" ? .off : .thinking }
    return stop?.tone ?? .off
  }

  var body: some View {
    let isEnabled = choice.isEnabled()
    VStack(alignment: .leading, spacing: 0) {
      controls
      if let scale = dial.scale, scale.stops.count > 1 {
        let isLocked = !isEnabled || scale.lockedReason != nil
        DialTrack(scale: scale, color: tone.color, isDisabled: isLocked) { stop in
          await choice.tune(.scale, stop.id)
        }
        if let reason = scale.lockedReason {
          Text(reason).rycoFont(.micro).foregroundStyle(.ryco.foregroundMuted)
            .padding(.bottom, .ryco.x1)
        }
      }
      if !dial.contextWindow.isEmpty { contextWindow }
    }
    .disabled(!isEnabled)
    .padding(.horizontal, .ryco.x3)
    .padding(.vertical, .ryco.x0_5)
  }

  private var controls: some View {
    HStack(spacing: 0) {
      if let speed = dial.speed {
        DialButton(
          symbol: speed.value.symbol, color: speed.value.color,
          label: "Speed: \(speed.label). Tap for \(speed.next.rawValue)"
        ) { change(.speed, speed.next.rawValue) }
      }
      HStack(spacing: .ryco.x1_5) {
        if let stop {
          Text(stop.label).rycoFont(.footnote, .bold).foregroundStyle(tone.color).fixedSize()
            .accessibilityIdentifier("composer.dial.stop")
        }
        Button(action: onReveal) {
          HStack(spacing: .ryco.x0_5) {
            Text(modelLabel).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted).lineLimit(1)
            RycoSymbol("chevron.right", size: 9).foregroundStyle(.ryco.iconMuted)
          }
          .padding(.horizontal, .ryco.x0_5)
          .contentShape(RycoTouchShape(.rect))
        }
        .buttonStyle(.rycoPress(opacity: 0.6))
        .accessibilityLabel("Show \(modelLabel) in the list")
      }
      .padding(.leading, dial.speed == nil ? 0 : .ryco.x1)
      .frame(maxWidth: .infinity, alignment: .leading)
      if let thinking = dial.thinking {
        DialButton(
          symbol: "brain", color: thinking ? .ryco.reasoningThinking : .ryco.iconMuted,
          label: thinking ? "Thinking on" : "Thinking off"
        ) { change(.thinking, thinking ? "off" : "on") }
      }
      DialButton(
        symbol: "arrow.counterclockwise", size: 14, color: .ryco.iconMuted,
        label: "Reset to model defaults"
      ) { change(.reset) }
      .disabled(dial.isDefault)
    }
    .frame(minHeight: .ryco.touchTarget)
    // The icons, not their touch areas, line up with the rest.
    .padding(.leading, dial.speed == nil ? 0 : -.ryco.x2_5)
    .padding(.trailing, -.ryco.x2_5)
  }

  private var contextWindow: some View {
    HStack(spacing: .ryco.x3) {
      Text(dial.contextWindowTitle).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
      windowSizes
    }
    .frame(minHeight: .ryco.touchTarget)
  }

  private var windowSizes: some View {
    HStack(spacing: 0) {
      ForEach(dial.contextWindow, id: \.id) { choice in
        Button {
          if !choice.selected { change(.contextWindow, choice.id) }
        } label: {
          Text(choice.label)
            .rycoFont(.label, .medium)
            .foregroundStyle(choice.selected ? Color.ryco.foreground : .ryco.foregroundMuted)
            .padding(.horizontal, .ryco.x2)
            .frame(minWidth: .ryco.touchTarget, minHeight: 24)
            .background(choice.selected ? Color.ryco.subtleStrong : .clear, in: .capsule)
            .contentShape(RycoTouchShape(.rect))
        }
        .buttonStyle(.rycoPress)
        .accessibilityAddTraits(choice.selected ? .isSelected : [])
      }
    }
    .padding(.ryco.x0_5)
    .background(.ryco.subtleStrong, in: .capsule)
    .fixedSize()
    .accessibilityElement(children: .contain)
    .accessibilityLabel(dial.contextWindowTitle)
  }

  private func change(_ change: ComposerTuningChange, _ value: String = "") {
    Task { await choice.tune(change, value) }
  }
}

extension ComposerSpeed {
  fileprivate var symbol: String {
    switch self {
    case .standard: "bolt"
    case .fast: "bolt.fill"
    case .ultrafast: "bolt.horizontal.fill"
    }
  }

  fileprivate var color: Color {
    switch self {
    case .standard: .ryco.iconMuted
    case .fast: .ryco.fastMode
    case .ultrafast: .ryco.ultrafastMode
    }
  }
}

private struct DialButton: View {
  let symbol: String
  var size: CGFloat = 15
  let color: Color
  let label: String
  let action: () -> Void

  @Environment(\.isEnabled) private var isEnabled

  var body: some View {
    Button(action: action) {
      RycoSymbol(symbol, size: size)
        .foregroundStyle(color)
        .frame(width: .ryco.touchTarget, height: .ryco.touchTarget)
        .contentShape(.rect)
    }
    .buttonStyle(
      .rycoPress(opacity: 1, fill: .ryco.subtleStrong, in: .rect(cornerRadius: 6).inset(by: 8)))
    .opacity(isEnabled ? 1 : 0.3)
    .accessibilityLabel(label)
  }
}

/// A track that snaps to one of a few stops. It follows the finger, and every stop it passes is
/// chosen at once.
private struct DialTrack: View {
  private static let thumb: CGFloat = 30
  private static let height: CGFloat = 26
  private static let snap = Animation.timingCurve(0.3, 1.36, 0.44, 1, duration: 0.494)

  let scale: ComposerScale
  let color: Color
  let isDisabled: Bool
  let choose: (ComposerDialStop) async -> Void

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// 0 to 1 while the finger is on it.
  @State private var drag: CGFloat?
  /// The stop chosen here, until the core shows it.
  @State private var chosen: Int?
  @State private var requests = 0
  @State private var width: CGFloat = 0

  private var index: Int { chosen ?? scale.index }
  private var last: Int { scale.stops.count - 1 }

  var body: some View {
    let span = max(0, width - Self.thumb)
    let position = min(1, max(0, drag ?? CGFloat(index) / CGFloat(last)))
    ZStack(alignment: .leading) {
      Capsule().fill(.ryco.dialTrack)
      Capsule()
        .fill(
          LinearGradient(
            colors: [color.opacity(0.45), color], startPoint: .leading, endPoint: .trailing)
        )
        .frame(width: Self.thumb + span * position)
      ForEach(scale.stops.indices, id: \.self) { stop in
        Circle()
          .fill(stop <= index ? Color.white.opacity(0.72) : .ryco.dialNotch)
          .frame(width: 4, height: 4)
          .offset(x: Self.thumb / 2 - 2 + span * CGFloat(stop) / CGFloat(last))
      }
      Circle()
        .fill(.ryco.dialThumb)
        .shadow(color: .black.opacity(0.5), radius: 1, y: 1)
        .shadow(color: .black.opacity(0.45), radius: 9, y: 6)
        .frame(width: Self.thumb, height: Self.thumb)
        .scaleEffect(drag == nil ? 1 : 0.94)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.12), value: drag == nil)
        .offset(x: span * position)
    }
    .frame(height: Self.height)
    .frame(minHeight: .ryco.touchTarget)
    .onGeometryChange(for: CGFloat.self, of: \.size.width) { width = $0 }
    .animation(drag == nil && !reduceMotion ? Self.snap : nil, value: position)
    .opacity(isDisabled ? 0.55 : 1)
    .contentShape(.rect)
    .gesture(
      DragGesture(minimumDistance: 0)
        .onChanged { value in
          let next = min(1, max(0, (value.location.x - Self.thumb / 2) / max(1, span)))
          drag = next
          pick(Int((next * CGFloat(last)).rounded()))
        }
        .onEnded { _ in drag = nil },
      isEnabled: !isDisabled
    )
    .sensoryFeedback(.selection, trigger: chosen) { _, new in new != nil }
    .accessibilityElement()
    .accessibilityLabel(scale.kind == .effort ? "Reasoning effort" : "Thinking")
    .accessibilityValue(scale.stops[min(max(0, index), last)].label)
    .accessibilityAdjustableAction { direction in
      if isDisabled { return }
      pick(min(last, max(0, index + (direction == .increment ? 1 : -1))))
    }
    .accessibilityIdentifier("composer.dial")
  }

  private func pick(_ next: Int) {
    guard next != index else { return }
    chosen = next
    requests += 1
    let request = requests
    Task {
      await choose(scale.stops[next])
      // The core has it, or did not take it.
      if request == requests { chosen = nil }
    }
  }
}
