import SwiftUI

struct GalleryControls: View {
  @State private var status = "working"
  @State private var tab = "changes"
  @State private var option = 1
  private static let chips = [
    RycoChoice("All", value: "all"), RycoChoice("Working", value: "working", count: 3),
    RycoChoice("Done", value: "done", count: 12), RycoChoice("Failed", value: "failed"),
  ]

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryItem("RycoChipBar") {
        GalleryLive { RycoChipBar(Self.chips, selection: $status) } still: {
          RycoChipBar(Self.chips, selection: $status).row
        }
        .padding(.horizontal, -CGFloat.ryco.pageInset)
      }
      GalleryItem("RycoSegmentedControl (UIKit's on iOS)") {
        GalleryLive {
          RycoSegmentedControl(
            [
              RycoChoice("Unstaged", value: "changes", count: 4),
              RycoChoice("Staged", value: "staged", count: 1),
            ], selection: $tab)
        } still: {
          NativeControlNote()
        }
      }
      GalleryItem("RycoOptionRow") {
        RycoOptionRow(
          "New worktree", detail: "From main", isSelected: option == 1, action: { option = 1 }
        ) {
          RycoGlyphIcon(.gitFork, size: 22).foregroundStyle(.ryco.icon)
        }
        RycoOptionRow("This checkout", detail: "main", isSelected: option == 2) { option = 2 }
        RycoOptionRow(
          "Studio", detail: "Offline, last seen 2 hours ago", isSelected: false, action: {}
        )
        .disabled(true)
      }
      GalleryItem("RycoFloatingActionButton") {
        HStack(spacing: .ryco.x6) {
          RycoFloatingActionButton("New task", glyph: .plus, action: {})
          RycoFloatingActionButton("New chat", glyph: .chat, action: {}, onHold: {})
        }
        .padding(.ryco.x2)
      }
      GalleryItem("RycoHeaderIconButton: plain, active, badge, filled") {
        HStack(spacing: .ryco.x2) {
          RycoHeaderIconButton("Search", systemImage: "magnifyingglass") {}
          RycoHeaderIconButton(
            "Filter", systemImage: "line.3.horizontal.decrease.circle.fill", isActive: true
          ) {}
          RycoHeaderIconButton(
            "Filter", systemImage: "line.3.horizontal.decrease.circle.fill", isActive: true,
            badge: 2
          ) {}
          RycoHeaderIconButton("Search", systemImage: "magnifyingglass", isFilled: true) {}
        }
      }
      GalleryItem("RycoNavigationButton, RycoCopyButton: plain, bordered, copied") {
        HStack(spacing: .ryco.x2) {
          RycoNavigationButton(.back) {}
          RycoNavigationButton(.close) {}
          RycoCopyButton("Copy message", text: "Hello")
          RycoCopyButton("Copy key", text: "Hello", appearance: .bordered)
          RycoCopyButton("Copy key", text: "Hello", appearance: .bordered).label(isCopied: true)
        }
      }
      GalleryItem("RycoTouchRow with .rycoIconArea(): small icons, 44 pt each for a finger") {
        RycoTouchRow {
          RycoSymbol("doc.on.doc", size: 12).rycoIconArea()
          RycoSymbol("speaker.wave.2", size: 14).rycoIconArea()
          RycoSymbol("arrow.triangle.branch", size: 12).rycoIconArea()
        }
        .foregroundStyle(.ryco.foregroundTertiary)
      }
      GalleryItem(".buttonStyle(.rycoPrimary)") {
        HStack {
          Button("Connect") {}.buttonStyle(.rycoPrimary)
          Button("Compact") {}.buttonStyle(.rycoPrimary(.compact))
          Button("Disabled") {}.buttonStyle(.rycoPrimary).disabled(true)
        }
      }
    }
  }
}

struct GallerySurfaces: View {
  @State private var name = ""

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryItem(".rycoGlass(): default, capsule, tinted") {
        Text("Glass surface")
          .rycoFont(.body, .medium)
          .padding(.ryco.x5)
          .rycoGlass(radius: .sheet)
        HStack {
          Text("Capsule")
            .rycoFont(.footnote, .medium)
            .padding(.horizontal, .ryco.x4)
            .padding(.vertical, .ryco.x3)
            .rycoGlass(in: .capsule)
          Text("Tinted")
            .rycoFont(.footnote, .medium)
            .padding(.horizontal, .ryco.x4)
            .padding(.vertical, .ryco.x3)
            .rycoGlass(in: .capsule, tint: .ryco.accentBg)
        }
      }
      GalleryItem(".rycoCard()") {
        Text("A card holds one thing the reader can act on.")
          .rycoFont(.footnote)
          .frame(maxWidth: .infinity, alignment: .leading)
          .rycoCard()
      }
      GalleryItem("RycoTextField") {
        GalleryLive { RycoTextField("Machine name", text: $name) } still: {
          Text("Machine name")
            .foregroundStyle(.ryco.placeholder)
            .frame(maxWidth: .infinity, alignment: .leading)
            .rycoInputSurface()
        }
      }
      GalleryItem("RycoWordmark") {
        RycoWordmark(stage: "Dev")
        RycoWordmark.compact
      }
      GalleryItem("RycoLogo") { RycoLogo(size: 64) }
      GalleryItem("RycoQRCode") { RycoQRCode("https://ryco.example/pair", size: 120) }
      GalleryItem("Buttons: rycoPrimary(.large), rycoQuiet, rycoRowAction") {
        Button("Continue") {}.buttonStyle(.rycoPrimary(.large))
        Button("Add a machine") {}.buttonStyle(.rycoQuiet)
        HStack {
          Button("Share") {}
          Button("Revoke", role: .destructive) {}
        }
        .buttonStyle(.rycoRowAction)
      }
      GalleryItem("RycoHighlightedText") {
        RycoHighlightedText("Fix the login screen's logic", query: "log fix")
        RycoHighlightedText("Fix the login screen's logic", query: "screen", style: .body)
      }
    }
  }
}

struct GalleryOverlays: View {
  @State private var showsPopover = false
  @State private var showsSheet = false
  @State private var toast: RycoToast?
  @State private var access = "ask"

  private var accessActions: [RycoMenuAction] {
    [
      RycoMenuAction(id: "heading", title: "Access", role: .heading),
      RycoMenuAction(
        id: "ask", title: "Ask first", subtitle: "Confirm edits and commands",
        systemImage: "lock", isOn: access == "ask"),
      RycoMenuAction(
        id: "full", title: "Full access", subtitle: "Runs without asking",
        systemImage: "lock.open", role: .caution,
        isOn: access == "full"),
      RycoMenuAction(
        id: "more", title: "More", startsGroup: true,
        children: [RycoMenuAction(id: "plan", title: "Plan mode")]),
      RycoMenuAction(id: "off", title: "Unavailable", isDisabled: true),
      RycoMenuAction(id: "stop", title: "Stop", systemImage: "stop.fill", role: .destructive),
    ]
  }

  private static let models = [
    RycoMenuAction(
      id: "claudeAgent", title: "Claude", isOn: true,
      children: [
        RycoMenuAction(id: "opus", title: "Opus", subtitle: "Most capable", isOn: true),
        RycoMenuAction(id: "sonnet", title: "Sonnet", isOn: false),
      ]),
    RycoMenuAction(
      id: "codex", title: "Codex", children: [RycoMenuAction(id: "gpt", title: "GPT")]),
  ]

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryLive { live } still: { EmptyView() }
      GalleryItem("RycoMenuPanel, as a popover draws it") {
        still { RycoMenuPanel(accessActions, onSelect: { access = $0 }) }
        still {
          RycoMenuPanel(
            Self.models, title: "Model", initialSubmenu: "claudeAgent", onSelect: { _ in }
          ) {
            if !$0.children.isEmpty { RycoProviderIcon(driver: $0.id, size: 16) }
          }
        }
        still {
          RycoMenuPanel([], emptyMessage: "No models match that search.", onSelect: { _ in })
        }
      }
      GalleryItem("rycoSheet, its content") {
        RycoSheetContent { sheetContent }
          .overlay(alignment: .top) {
            Capsule().fill(.ryco.subtleStrong).frame(width: 36, height: 6).padding(.top, 10)
          }
          .rycoSurface(.ryco.screen, border: .ryco.border, radius: .sheet)
      }
      GalleryItem("RycoToastView") {
        RycoToastView(RycoToast(id: 1, message: "Task archived", detail: "Fix the login", actionTitle: "Undo")) {}
        RycoToastView(
          RycoToast(
            id: 2, message: "Updating task…", actionTitle: "Undoing…", isActionDisabled: true)
        ) {}
        RycoToastView(RycoToast(id: 3, message: "Connecting again")) {}
      }
    }
  }

  /// The real presentations, which only a running app can show.
  private var live: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      RycoMenu(accessActions, onSelect: { access = $0 }) { Text("RycoMenu") }
      Button("rycoPopover with a searchable RycoMenuPanel") { showsPopover = true }
        .rycoPopover(isPresented: $showsPopover, width: 288) {
          RycoMenuPanel(
            Self.models, title: "Model", searchPrompt: "Search models", onSelect: { _ in }
          ) {
            if !$0.children.isEmpty { RycoProviderIcon(driver: $0.id, size: 16) }
          }
        }
      Button("rycoSheet") { showsSheet = true }
        .rycoSheet(isPresented: $showsSheet, label: "Context") { sheetContent }
      Button("rycoToast") {
        toast = RycoToast(id: (toast?.id ?? 0) + 1, message: "Task archived", detail: "Fix login", actionTitle: "Undo")
      }
      Color.clear
        .frame(height: 72)
        .rycoToast(toast, bottomInset: 0) { _ in toast = nil } onDismiss: { _ in toast = nil }
    }
    .rycoFont(.body, .medium)
    .foregroundStyle(.ryco.accentStrong)
  }

  @ViewBuilder private var sheetContent: some View {
    Text("Context").rycoFont(.headline, .bold).foregroundStyle(.ryco.foreground)
    Text("This chat uses 42% of the model's context window.")
      .rycoFont(.footnote)
      .foregroundStyle(.ryco.foregroundMuted)
    Button("Compact now") {}.buttonStyle(.rycoPrimary(.compact))
  }

  private func still<Icon: View>(_ panel: () -> RycoMenuPanel<Icon>) -> some View {
    let panel = panel()
    return panel.unscrolled
      .frame(width: 288)
      .rycoSurface(.ryco.popover, border: .ryco.border, radius: .popover)
  }
}

struct GalleryStates: View {
  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryItem("RycoEmptyState: card") {
        RycoEmptyState(
          "No machines yet", detail: "Pair a computer that runs Ryco to see its tasks here.",
          actionTitle: "Add a machine", action: {})
      }
      GalleryItem("RycoEmptyState: plain") {
        RycoEmptyState(
          "Nothing found", detail: "Try another word or a different filter.", variant: .plain,
          actionTitle: "Clear filter", action: {})
      }
      GalleryItem("RycoErrorBanner") {
        RycoErrorBanner("Could not reach Studio. Check that it is awake and try again.")
      }
      GalleryItem("RycoLoadingStrip: 60%, unknown (moves only in the app)") {
        RycoLoadingStrip(progress: 0.6)
        RycoLoadingStrip()
      }
      GalleryItem("RycoLoadingScreen") {
        RycoLoadingScreen("Loading settings…")
          .frame(height: 220)
          .clipShape(.ryco(.card))
          .overlay { RoundedRectangle.ryco(.card).strokeBorder(.ryco.border, lineWidth: 1) }
      }
    }
  }
}

struct GalleryBadges: View {
  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryItem("RycoStatusPill") {
        GalleryFlow {
          ForEach(RycoStatusPill.Tone.allCases, id: \.self) { tone in
            RycoStatusPill(String(describing: tone).capitalized, tone: tone)
          }
          ForEach(RycoStatusPill.Tone.allCases, id: \.self) { tone in
            RycoStatusPill("Compact", tone: tone, size: .compact)
          }
        }
      }
      GalleryItem("RycoChangeRequestBadge") {
        GalleryFlow {
          ForEach(RycoChangeRequestBadge.Tone.allCases, id: \.self) { tone in
            RycoChangeRequestBadge(
              "#42", kind: .pullRequest, tone: tone, accessibilityLabel: "Pull request 42")
          }
          RycoChangeRequestBadge("#7", kind: .issue, tone: .open, accessibilityLabel: "Issue 7")
          RycoChangeRequestBadge(
            "RYC-8", kind: .workItem, tone: .open, accessibilityLabel: "Work item RYC-8")
        }
      }
      GalleryItem("RycoCheckSummaryBadge") {
        GalleryFlow(spacing: 14) {
          ForEach(RycoCheckSummaryBadge.State.allCases, id: \.self) { state in
            RycoCheckSummaryBadge(
              state, count: state == .unknown ? nil : "3/9", accessibilityLabel: "Checks")
          }
        }
      }
      GalleryItem("RycoFollowUpQueueMark") {
        HStack {
          RycoFollowUpQueueMark("2 queued", isHeld: false)
          RycoFollowUpQueueMark("2 held", isHeld: true)
        }
      }
      GalleryItem("RycoProjectBadge, RycoProjectIcon") {
        GalleryFlow {
          ForEach(["ryco", "web-app", "über", "2fa", "---"], id: \.self) {
            RycoProjectBadge($0, id: nil, size: 34)
          }
          RycoProjectBadge("ryco", id: nil, size: 22)
          RycoProjectIcon(nil, size: 34)
          RycoProjectIcon(Image("Provider/pi", bundle: .module), size: 34)
        }
      }
    }
  }
}

struct GalleryMachines: View {
  @State private var selection: String?
  private static let machines = [
    RycoMachine(
      id: "m5", name: "MacBook M5", kind: .laptop, kindName: "Laptop", tone: .connected,
      state: "Online"),
    RycoMachine(
      id: "m4", name: "MacBook Pro M4", kind: .laptop, kindName: "Laptop", tone: .connected,
      state: "Online"),
    RycoMachine(
      id: "pc", name: "Desktop", kind: .windows, kindName: "Windows PC", tone: .connected,
      state: "Online"),
    RycoMachine(
      id: "mini", name: "Mac mini", kind: .miniPC, kindName: "Mini PC", tone: .connected,
      state: "Online"),
    RycoMachine(
      id: "build", name: "build-server", kind: .server, kindName: "Server", tone: .connecting,
      state: "Reconnecting"),
    RycoMachine(
      id: "studio", name: "Studio", kind: .desktop, kindName: "Desktop", tone: .offline,
      state: "Offline"),
    RycoMachine(
      id: "cloud", name: "A cloud box with a long name", kind: .cloud, kindName: "Cloud",
      tone: .offline, state: "Offline"),
  ]

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x5) {
      GalleryItem("RycoMachineAvatar: tones, no ring, rim") {
        HStack(spacing: .ryco.x5) {
          ForEach(RycoMachineTone.allCases, id: \.self) {
            RycoMachineAvatar(.laptop, tone: $0, size: 44, showsDot: true)
          }
          RycoMachineAvatar(.cloud, tone: nil, size: 44)
          RycoMachineAvatar(.server, tone: .connected, size: 44, hasRim: true)
        }
        .padding(.ryco.x1)
      }
      GalleryItem("RycoMachineIcon") {
        HStack(spacing: .ryco.x4) {
          ForEach(RycoMachineKind.allCases, id: \.self) { RycoMachineIcon($0) }
        }
      }
      GalleryItem("RycoMachineControl: all, some away, one, one away") {
        HStack(spacing: .ryco.x3) {
          RycoMachineControl("3 machines", detail: "All online", kind: nil, warns: false) {}
          RycoMachineControl("7 machines", detail: "4 of 7 online", kind: nil, warns: true) {}
        }
        HStack(spacing: .ryco.x3) {
          RycoMachineControl("MacBook M5", detail: "Online", kind: .laptop, warns: false) {}
          RycoMachineControl(
            "A cloud box with a long name", detail: "Offline", kind: .cloud, warns: true
          ) {}
        }
      }
      GalleryItem("RycoMachinePanel: seven machines") {
        RycoMachinePanel(
          all: ("All machines", "4 of 7 online"), machines: Self.machines, selection: selection,
          retryTitle: "Try again", manageTitle: "Manage machines", onSelect: { selection = $0 },
          onRetry: {}, onManage: {}
        )
        .padding(6).frame(width: 316).rycoPanelSurface()
      }
      GalleryItem("RycoMachinePanel: one machine") {
        RycoMachinePanel(
          all: nil, machines: [Self.machines[0]], selection: nil, retryTitle: nil,
          manageTitle: "Manage machines", onSelect: { _ in }, onRetry: {}, onManage: {}
        )
        .padding(6).frame(width: 316).rycoPanelSurface()
      }
    }
  }
}

/// Draws a live control in the app and a still version of it in a snapshot, because
/// `ImageRenderer` cannot draw scroll views, text fields or presentations.
struct GalleryLive<Live: View, Still: View>: View {
  @Environment(\.rycoIsSnapshot) private var isSnapshot
  let live: Live
  let still: Still

  init(@ViewBuilder _ live: () -> Live, @ViewBuilder still: () -> Still) {
    self.live = live()
    self.still = still()
  }

  var body: some View {
    if isSnapshot { still } else { live }
  }
}

/// Stands in for a control the system draws.
struct NativeControlNote: View {
  var body: some View {
    Text("Drawn by the system, so only a running app shows it")
      .rycoFont(.label)
      .foregroundStyle(.ryco.foregroundTertiary)
      .multilineTextAlignment(.center)
  }
}

extension EnvironmentValues {
  @Entry var rycoIsSnapshot = false
}
