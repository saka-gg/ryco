import RycoDesign
import RycoRuntime
import SwiftUI

/// Notices about the whole chat, under the header or over the composer.
struct ThreadBanners: View {
  let store: TopicStore<ThreadHeaderTopic>
  let placement: ThreadBannerPlacement

  @Environment(ThreadActions.self) private var actions

  var body: some View {
    VStack(spacing: .ryco.x1) {
      ForEach(store.lists.banners.rows.filter { $0.value.placement == placement }) { row in
        let banner = row.value
        Group {
          if banner.kind == .usageLimit { UsageLimitBanner(banner: banner) } else { notice(banner) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("thread.banner.\(banner.kind.rawValue)")
      }
    }
  }

  @ViewBuilder private func notice(_ banner: ThreadBanner) -> some View {
    Group {
      if banner.actions.isEmpty {
        RycoNotice(
          banner.text, title: banner.title, tone: tone(banner.tone), hint: banner.hint,
          error: banner.error)
      } else {
        RycoNotice(
          banner.text, title: banner.title, tone: tone(banner.tone), hint: banner.hint,
          error: banner.error
        ) {
          ForEach(banner.actions, id: \.id) { action in
            Button(action.label) { actions.run(action.id, of: banner.kind) }
              .buttonStyle(.rycoNotice(isPrimary: action.primary))
              .disabled(!action.enabled)
          }
        }
      }
    }
    .padding(.horizontal, .ryco.x4)
  }

  private func tone(_ tone: ThreadBannerTone) -> RycoNoticeTone {
    switch tone {
    case .info: .info
    case .warning: .warning
    case .danger: .danger
    }
  }
}

/// A provider's usage limit stopped the chat: when it goes on, and how.
private struct UsageLimitBanner: View {
  let banner: ThreadBanner

  @Environment(ThreadActions.self) private var actions

  var body: some View {
    HStack(alignment: .top, spacing: .ryco.x2) {
      RycoSymbol("gauge.with.dots.needle.67percent", size: 16).foregroundStyle(.ryco.warning)
        .padding(.top, .ryco.x0_5)
      VStack(alignment: .leading, spacing: .ryco.x2) {
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          if let title = banner.title { Text(title).rycoFont(.footnote, .bold) }
          Text(banner.text).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          if let hint = banner.hint {
            Text(hint).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          }
          if let error = banner.error {
            Text(error).rycoFont(.label).foregroundStyle(.ryco.dangerForeground)
          }
        }
        if !banner.actions.isEmpty {
          RycoFlow(spacing: .ryco.x2, lineSpacing: .ryco.x3) {
            ForEach(banner.actions, id: \.id) { action in
              Button { actions.run(action.id, of: banner.kind) } label: {
                Text(action.label).rycoFont(.label, .medium)
                  .foregroundStyle(action.primary ? .ryco.primaryForeground : .ryco.foreground)
                  .padding(.horizontal, .ryco.x3)
                  .frame(height: 32)
                  .background(action.primary ? .ryco.primary : .ryco.subtle, in: .capsule)
                  .contentShape(RycoTouchShape(.capsule))
              }
              .buttonStyle(.rycoPress)
              .disabled(!action.enabled)
              .opacity(action.enabled ? 1 : 0.5)
            }
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, .ryco.x3_5)
    .padding(.vertical, .ryco.x3)
    .rycoSurface(.ryco.card, border: .ryco.border)
    .padding(.horizontal, .ryco.x3)
    .padding(.bottom, .ryco.x2)
  }
}
