import RycoDesign
import RycoRuntime
import SwiftUI

/// Moves a chat to another machine: where to, what goes along and what does not, and how far it is.
/// The move goes on when this closes.
struct ContinueElsewhereScreen: View {
  let topic: ContinueElsewherePageTopic

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some View {
    TopicReader(topic) { store, state in
      Group {
        if let missing = state.missing {
          RycoEmptyState(missing.title, detail: missing.detail, variant: .plain)
            .frame(maxHeight: .infinity)
            .accessibilityIdentifier("move.missing")
        } else {
          page(store, state)
        }
      }
      .navigationTitle(state.title)
    }
    .navigationTitle("")
  }

  private func page(
    _ store: TopicStore<ContinueElsewherePageTopic>, _ state: ContinueElsewherePageTopic.State
  ) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: .ryco.x6) {
        Text(state.intro)
          .rycoFont(.body, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundSecondary)
        if let blocked = state.blocked {
          RycoNotice(blocked, tone: .warning).accessibilityIdentifier("move.blocked")
        }
        if let failure = state.failure {
          RycoNotice(
            [failure.message, failure.detail].compactMap(\.self).joined(separator: "\n\n"),
            title: failure.title, tone: .danger
          )
          .accessibilityIdentifier("move.failure")
        }
        targets(store, state)
        facts(state.facts)
        InlineFooter { footer(state) }
      }
      .padding(.horizontal, .ryco.pageInset)
      .padding(.top, .ryco.x4)
      .padding(.bottom, .ryco.x6)
    }
    .accessibilityIdentifier("move.page")
    .pinnedFooter { footer(state) }
  }

  private func targets(
    _ store: TopicStore<ContinueElsewherePageTopic>, _ state: ContinueElsewherePageTopic.State
  ) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      heading(state.targetsTitle)
      if let none = state.noTargets {
        Text(none)
          .rycoFont(.footnote, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
          .accessibilityIdentifier("move.none")
      }
      ForEach(store.lists.targets.rows) { row in
        let target = row.value
        RycoOptionRow(
          target.label, detail: target.detail, isSelected: target.selected, detailLines: 4
        ) {
          core.send(
            ContinueElsewherePickCommand(
              environmentId: topic.environmentId, threadId: topic.threadId, targetId: target.id))
        } icon: {
          RycoSymbol("desktopcomputer", size: 18).foregroundStyle(.ryco.iconMuted)
        }
        .disabled(!target.enabled)
        .accessibilityIdentifier("move.target.\(target.label)")
        if let copy = target.copyProject, let projectId = state.projectId {
          Button(copy) {
            router.close(.threadContinueElsewhere)
            router.open(
              CopyProjectRoute(
                environmentId: topic.environmentId, projectId: projectId,
                targetEnvironmentId: target.id))
          }
          .buttonStyle(.rycoRowAction)
          .accessibilityIdentifier("move.copy.\(target.label)")
        }
      }
      if let warning = state.warning {
        RycoNotice(warning, tone: .warning).accessibilityIdentifier("move.warning")
      }
    }
  }

  private func facts(_ facts: [ContinueElsewhereFact]) -> some View {
    VStack(alignment: .leading, spacing: .ryco.x4) {
      ForEach(facts, id: \.id) { fact in
        HStack(alignment: .firstTextBaseline, spacing: .ryco.x3) {
          RycoSymbol(fact.id.symbol, size: 16)
            .foregroundStyle(.ryco.iconMuted)
            .frame(width: 22)
            .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: .ryco.x1) {
            heading(fact.title)
            Text(fact.text)
              .rycoFont(.footnote, leading: .relaxed)
              .foregroundStyle(.ryco.foregroundMuted)
          }
        }
        .accessibilityElement(children: .combine)
      }
    }
  }

  private func heading(_ text: String) -> some View {
    Text(text)
      .rycoFont(.body, .medium)
      .foregroundStyle(.ryco.foreground)
      .accessibilityAddTraits(.isHeader)
  }

  private func footer(_ state: ContinueElsewherePageTopic.State) -> some View {
    VStack(spacing: .ryco.x3) {
      if let progress = state.progress {
        VStack(alignment: .leading, spacing: .ryco.x1) {
          Text(progress.label)
            .rycoFont(.body, .medium)
            .foregroundStyle(.ryco.foreground)
            .contentTransition(.opacity)
            .accessibilityIdentifier("move.progress")
          Text(progress.hint)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if let stop = state.stop {
          Button {
            core.send(
              ContinueElsewhereStopCommand(
                environmentId: topic.environmentId, threadId: topic.threadId))
          } label: {
            Text(stop).frame(maxWidth: .infinity)
          }
          .buttonStyle(.rycoQuiet)
          .accessibilityIdentifier("move.stop")
        }
      } else {
        Button {
          core.send(
            ContinueElsewhereStartCommand(
              environmentId: topic.environmentId, threadId: topic.threadId))
        } label: {
          Text(state.start).frame(maxWidth: .infinity)
        }
        .buttonStyle(.rycoPrimary(.large))
        .disabled(!state.canStart)
        .accessibilityIdentifier("move.start")
      }
    }
    .padding(.horizontal, .ryco.pageInset)
    .padding(.vertical, .ryco.x3)
    .frame(maxWidth: .infinity)
    .background(Color.ryco.screen.ignoresSafeArea(edges: .bottom))
    .overlay(alignment: .top) {
      if let progress = state.progress { RycoLoadingStrip(progress: progress.fraction) }
    }
  }
}

extension ContinueElsewhereFactKind {
  fileprivate var symbol: String {
    switch self {
    case .moves: "shippingbox"
    case .stays: "archivebox"
    case .ends: "minus.circle"
    }
  }
}

extension View {
  /// Shows a chat a move opened on another machine, or the original when its files could not
  /// follow. Once for the app: the move goes on when its screen is closed.
  func movedChats() -> some View { modifier(MovedChats()) }
}

private struct MovedChats: ViewModifier {
  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var store: TopicStore<ContinueElsewhereArrivalTopic>?
  /// The last one shown; the first reading is history.
  @State private var shown: Int?

  func body(content: Content) -> some View {
    content
      .onAppear { store = store ?? core.subscribe(to: ContinueElsewhereArrivalTopic()) }
      .onChange(of: store?.state) { _, state in
        guard let state else { return }
        defer { shown = state.count }
        guard let shown, shown != state.count, let chat = state.chat else { return }
        if let from = state.from,
          router.chatInFront
            != NotificationsChat(environmentId: from.environmentId, threadId: from.threadId)
        {
          return
        }
        router.openOverSheets(
          ThreadRoute(environmentId: chat.environmentId, threadId: chat.threadId))
      }
  }
}
