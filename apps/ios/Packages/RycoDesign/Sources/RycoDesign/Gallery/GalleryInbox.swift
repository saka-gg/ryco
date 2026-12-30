import SwiftUI

struct GalleryInbox: View {
  @State private var filter = "all"
  @State private var isExpanded = true
  @State private var row = RycoSwipeRowState()
  private static let now = Date.now

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryItem("RycoChipBar(look: .quiet), with a removal") {
        GalleryLive { chips(removal: nil) } still: { still(nil) }
        GalleryLive { chips(removal: Self.removal) } still: { still(Self.removal) }
      }
      .clipped()
      GalleryItem("RycoSlimLine: action, way on, only words") {
        VStack(spacing: 0) {
          RycoSlimLine(
            strong: "MacBook Pro", "offline", glyph: .disconnected, actionTitle: "Try again"
          ) {}
          RycoSlimLine(
            strong: "Codex limit reached", "· resets 18:00 · read 4 min ago", glyph: .gauge) {}
          RycoSlimLine("Checking 3 machines")
        }
      }
      GalleryItem("RycoInboxHeading, .rycoInboxCard with RycoInboxRow, RycoInboxMore") {
        VStack(spacing: 0) {
          RycoInboxHeading("Needs you", isTop: true)
          waiting.rycoInboxCard(isFirst: true, isLast: false)
          loading.rycoInboxCard(isFirst: false, isLast: false)
          RycoInboxMore("2 more wait outside this filter", actionTitle: "Show", hasLine: true)
            .rycoInboxCard(isFirst: false, isLast: true)
        }
      }
      GalleryItem("RycoInboxFold, compact rows, RycoInboxGroup, a swiped row's blocks") {
        VStack(spacing: 0) {
          RycoInboxFold(
            "Working", count: 4, isExpanded: isExpanded, detail: "longest",
            detailStart: Self.now.addingTimeInterval(-7_500)
          ) { isExpanded.toggle() }
          RycoInboxFold(
            "Working", count: 4, isExpanded: false, detail: "longest",
            detailStart: Self.now.addingTimeInterval(-7_500)) {}
          working
          RycoInboxGroup("3 delegated · 1 working · 2 done", isExpanded: false)
          BlockStill()
        }
      }
      GalleryItem("A group's row with a capsule, closed and open, .member rows, RycoInboxGroupEnd") {
        VStack(spacing: 0) {
          group(isExpanded: false)
          group(isExpanded: true)
          member("Port the composer", now: .init(tone: .accent, startedAt: Self.now - 2_280))
          member("Files and previews", now: .init("1 h ago", tone: .plain))
          RycoInboxGroupEnd(more: "Show 15 finished", close: "Close") {
          } onClose: {
          }
        }
      }
      GalleryItem("Regular rows, a search's hits, RycoInboxFoot, RycoInboxNote") {
        VStack(spacing: 0) {
          RycoInboxHeading("2 chats", isQuiet: true)
          RycoSwipeRow(row, leading: Self.pin, primary: Self.archive, style: .blocks) { failed }
          found
          RycoInboxFoot("Snoozed 2", glyph: .clock, trailing: .folds(isExpanded: false))
          RycoInboxFoot("Archived 38", glyph: .archive, trailing: .opens)
          RycoInboxNote("Nothing waits for you.")
        }
      }
      GalleryItem("RycoPanelMenu, RycoDetailsPanel") {
        RycoPanelMenu(
          [
            RycoPanelEntry(id: "all", title: "All projects", glyph: .folder, isSelected: true),
            RycoPanelEntry(
              id: "a", title: "storefront", glyph: .folder, count: 9, isSelected: false),
          ], title: "Show chats of", onSelect: { _ in }
        )
        .padding(6).frame(width: 268).rycoPanelSurface()
        RycoDetailsPanel(
          "Rewrite the launcher in Tauri",
          facts: [.init("State", "Working for 14 min"), .init("Branch", "feat/tauri-launcher")],
          entries: [
            RycoPanelEntry(id: "pin", title: "Pin", glyph: .pin),
            RycoPanelEntry(id: "archive", title: "Archive", glyph: .archive, isDisabled: true),
          ], onSelect: { _ in }
        )
        .padding(6).rycoPanelSurface()
      }
    }
  }

  private static let removal = RycoChipBar<String>.Removal(
    "storefront", accessibilityLabel: "Only storefront. Show all projects") {}

  private func chips(removal: RycoChipBar<String>.Removal?) -> RycoChipBar<String> {
    RycoChipBar(
      [
        RycoChoice("All", value: "all"),
        RycoChoice("Needs you", value: "needs", count: 3, isUrgent: true),
        RycoChoice("Working", value: "working", count: 4), RycoChoice("Done", value: "done"),
        RycoChoice("By project", value: "project", startsGroup: true),
      ], selection: $filter, look: .quiet, removal: removal)
  }

  /// Cut at the edge, as the scrolling bar is.
  private func still(_ removal: RycoChipBar<String>.Removal?) -> some View {
    Color.clear.frame(height: 44).overlay(alignment: .leading) { chips(removal: removal).row }
  }

  private var waiting: some View {
    Button {
    } label: {
      RycoInboxRow(
        "Which database for the importer?", isProminent: true,
        now: .init("Question", tone: .warning, glyph: .question, waited: "12 min"),
        parts: [.init("data-tools"), .init("SQLite in the repository, or the shared Postgres?")])
    }
    .buttonStyle(.rycoInboxRow(.card))
  }

  private var loading: some View {
    Button {
    } label: {
      RycoInboxRow(
        "Plan the billing migration", isProminent: true,
        now: .init("Plan ready", tone: .warning, glyph: .plan),
        parts: [.init("storefront"), .init("", isLoading: true)])
    }
    .buttonStyle(.rycoInboxRow(.card, hasLine: true))
  }

  private var working: some View {
    Button {
    } label: {
      RycoInboxRow(
        "Rewrite the iPhone app in native Swift and keep the Expo app working until parity",
        now: .init(tone: .accent, startedAt: Self.now.addingTimeInterval(-7_500)),
        parts: [
          .init("mobile"), .init("#1430 draft", glyph: .pullRequestDraft),
          .init("1 queued", glyph: .queue),
        ])
    }
    .buttonStyle(.rycoInboxRow(.compact))
  }

  private func group(isExpanded: Bool) -> some View {
    Button {
    } label: {
      RycoInboxRow(
        "Native iPhone app", capsule: .init("Approval", glyph: .approval), isExpanded: isExpanded,
        parts: [
          .init("mobile", glyph: .group), .init("6 chats"), .init("3 working"), .init("2 done"),
        ])
    }
    .buttonStyle(.rycoInboxRow(.compact, hasLine: isExpanded))
    .rycoInboxCapsule {}
  }

  private func member(_ title: String, now: RycoInboxRow.Now) -> some View {
    Button {
    } label: {
      RycoInboxRow(title, now: now, parts: [])
    }
    .buttonStyle(.rycoInboxRow(.member, indent: .ryco.x4, hasLine: true))
  }

  private var failed: some View {
    Button {
    } label: {
      RycoInboxRow(
        "Port the importer to streams",
        parts: [
          .init("data-tools"), .init("Failed", tone: .danger),
          .init("20 min ago", isJoined: true), .init("Usage limit reached, resets 18:00"),
        ])
    }
    .buttonStyle(.rycoInboxRow(.regular))
  }

  private var found: some View {
    Button {
    } label: {
      RycoInboxRow(
        "Rewrite the launcher in Tauri", titleHit: "Tauri",
        parts: [
          .init("launcher"),
          .init("Working", tone: .accent, startedAt: Self.now.addingTimeInterval(-840)),
          .init("#660 merged", glyph: .merge, glyphTone: .merged),
          .init("feat/tauri-launcher", hit: "tauri"),
        ])
    }
    .buttonStyle(.rycoInboxRow(.regular, hasLine: true))
  }

  static let pin = RycoSwipeAction(
    "Pin", glyph: .pin, tone: .secondary, accessibilityLabel: "Pin Fix the login"
  ) {}
  static let snooze = RycoSwipeAction(
    "Snooze", glyph: .clock, tone: .secondary, accessibilityLabel: "Snooze Fix the login"
  ) {}
  static let archive = RycoSwipeAction(
    "Archive", glyph: .archive, tone: .primary, accessibilityLabel: "Archive Fix the login"
  ) {}
}

/// The blocks behind a row, as wide as they stand open.
private struct BlockStill: View {
  var body: some View {
    HStack(spacing: 0) {
      SwipeBlock(action: GalleryInbox.pin) { _ in }
      Spacer(minLength: 0)
      SwipeBlock(action: GalleryInbox.snooze) { _ in }
      SwipeBlock(action: GalleryInbox.archive) { _ in }
    }
    .frame(height: 52)
  }
}
