import RycoDesign
import RycoRuntime
import SwiftUI

/// One automation: what waits for an answer, when it runs, what each run does, and its runs.
struct ScheduleDetailScreen: View {
  let reference: AutomationsReference

  @Environment(RycoCore.self) private var core

  var body: some View {
    TopicReader(
      AutomationsDetailTopic(
        environmentId: reference.environmentId, projectId: reference.projectId,
        automationId: reference.automationId)
    ) { topic, state in
      if let detail = state.detail {
        AutomationPage(
          reference: reference, detail: detail, runs: topic.lists.runs.rows.map(\.value))
      } else if let missing = state.missing {
        RycoEmptyState(missing.title, detail: missing.detail, variant: .plain)
          .accessibilityIdentifier("automation.missing")
      } else {
        RycoLoadingScreen(state.loading ?? "")
      }
    }
  }
}

private struct AutomationPage: View {
  let reference: AutomationsReference
  let detail: AutomationsDetail
  let runs: [AutomationsRun]

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var asksToCancel = false
  /// The name in the page has gone by: the bar takes over.
  @State private var isNameGone = false

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: .ryco.x5) {
        header
        ForEach(detail.cards, id: \.id) { card in
          AutomationCard(reference: reference, card: card)
        }
        RycoListSection {
          if detail.hasSwitch {
            AutomationSwitch(
              reference: reference, label: detail.switchLabel, isOn: detail.isOn,
              canSwitch: detail.canSwitch
            )
            .rycoFont(size: 17, lineHeight: 23)
            .foregroundStyle(.ryco.foreground)
            .padding(.horizontal, .ryco.x4)
            .padding(.vertical, .ryco.x2)
            .frame(minHeight: 52)
          }
          ForEach(detail.when, id: \.id) { AutomationFactRow(fact: $0) }
        }
        if detail.hasWebhook { AutomationWebhookSection(reference: reference) }
        RycoListSection(detail.eachRun, footer: detail.footer) {
          Text(detail.prompt)
            .rycoFont(.body)
            .foregroundStyle(.ryco.foreground)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.ryco.x4)
            .accessibilityIdentifier("automation.prompt")
          ForEach(detail.facts, id: \.id) { AutomationFactRow(fact: $0) }
          if let chat = detail.chat {
            Button {
              open(chat)
            } label: {
              RycoListRow(detail.openChatLabel) { RycoRowChevron() }
            }
            .buttonStyle(.rycoPress())
            .accessibilityIdentifier("automation.chat")
          }
        }
        history
        if let cancel = detail.cancel {
          RycoListSection {
            Button(role: .destructive) {
              asksToCancel = true
            } label: {
              RycoListRow(cancel.label, symbol: "trash", isDestructive: true)
            }
            .buttonStyle(.rycoPress())
            .disabled(!detail.canChange)
            .accessibilityIdentifier("automation.cancel")
          }
        }
      }
      .padding(.horizontal, .ryco.listInset)
      .padding(.vertical, .ryco.x4)
    }
    .refreshable { await core.attempt(AutomationsRefreshCommand()) }
    .onScrollGeometryChange(for: Bool.self) {
      $0.contentOffset.y + $0.contentInsets.top > RycoLargeTitle.collapseOffset
    } action: { _, isGone in
      isNameGone = isGone
    }
    .navigationTitle(isNameGone ? detail.title : "")
    .toolbar {
      ToolbarItem(placement: .topBarTrailing) {
        Button {
          edit(.edit)
        } label: {
          RycoBarLabel(detail.editLabel)
        }
        .disabled(!detail.canChange)
        .accessibilityIdentifier("automation.edit")
      }
    }
    .rycoAlert(
      detail.cancel?.title ?? "", isPresented: $asksToCancel, presenting: detail.cancel
    ) { cancel in
      Button(cancel.keep, role: .cancel) {}
      Button(cancel.confirm, role: .destructive) {
        core.send(AutomationsCancelCommand(reference: reference))
      }
    } message: { cancel in
      Text(cancel.message)
    }
    .accessibilityIdentifier("automation.screen")
  }

  private var header: some View {
    VStack(alignment: .leading, spacing: .ryco.x1) {
      Text(detail.title)
        .rycoFont(.title, .bold)
        .foregroundStyle(.ryco.foreground)
        .accessibilityAddTraits(.isHeader)
      Text(detail.cadence).rycoFont(.body).foregroundStyle(.ryco.foreground)
      Text(detail.place).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
      if let state = detail.state {
        RycoStatusPill(state, tone: .neutral).padding(.top, .ryco.x1)
      }
      if let readOnly = detail.readOnly {
        Text(readOnly)
          .rycoFont(.footnote)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x1)
          .accessibilityIdentifier("automation.readonly")
      }
    }
    .padding(.horizontal, .ryco.x2)
  }

  private var history: some View {
    VStack(alignment: .leading, spacing: .ryco.x2) {
      RycoListSection(detail.runsTitle) {
        if runs.isEmpty {
          Text(detail.noRuns)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.ryco.x4)
        }
        ForEach(runs, id: \.id) { run in
          AutomationRunRow(run: run) {
            core.send(AutomationsOpenedRunCommand(reference: reference, runId: run.id))
            if let chat = run.chat { open(chat) }
          } retry: {
            core.send(AutomationsRetryRunCommand(reference: reference, runId: run.id))
          }
        }
      }
    }
  }

  private func open(_ chat: AutomationsChat) {
    router.open(ThreadRoute(environmentId: chat.environmentId, threadId: chat.threadId))
  }

  private func edit(_ mode: AutomationsEditorMode) {
    router.open(ScheduleEditorRoute(reference, mode: mode))
  }
}

/// A label with its value: a long one gets a line of its own.
private struct AutomationFactRow: View {
  let fact: AutomationsFact

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: .ryco.x3) {
        label
        Spacer(minLength: .ryco.x2)
        value.lineLimit(1)
      }
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        label
        value.multilineTextAlignment(.leading)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .frame(minHeight: 48)
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("automation.fact.\(fact.id)")
  }

  private var label: some View {
    Text(fact.label).rycoFont(.body).foregroundStyle(.ryco.foreground)
  }

  private var value: some View {
    Text(fact.value).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
  }
}

/// What waits for the person, or what went wrong.
private struct AutomationCard: View {
  let reference: AutomationsReference
  let card: AutomationsCard

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router

  var body: some View {
    VStack(alignment: .leading, spacing: .ryco.x3) {
      HStack(alignment: .top, spacing: .ryco.x3) {
        RycoSymbol(card.symbol, size: 18)
          .foregroundStyle(card.isError ? .ryco.dangerForeground : .ryco.iconMuted)
          .frame(width: 24, height: 24)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(card.title)
            .rycoFont(.body, .medium)
            .foregroundStyle(card.isError ? .ryco.dangerForeground : .ryco.foreground)
          if !card.text.isEmpty {
            Text(card.text).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
          }
        }
      }
      .accessibilityElement(children: .combine)
      if !card.changes.isEmpty {
        VStack(alignment: .leading, spacing: .ryco.x2) {
          ForEach(card.changes, id: \.id) { change in
            VStack(alignment: .leading, spacing: 0) {
              Text(change.label).rycoFont(.caption).foregroundStyle(.ryco.foregroundMuted)
              if let before = change.before {
                Text(before)
                  .strikethrough()
                  .rycoFont(.footnote)
                  .foregroundStyle(.ryco.foregroundMuted)
                  .lineLimit(4)
              }
              Text(change.after)
                .rycoFont(.footnote)
                .foregroundStyle(.ryco.foreground)
                .lineLimit(8)
            }
            .accessibilityElement(children: .combine)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.ryco.x3)
        .background(.ryco.subtle, in: .ryco(.control))
      }
      if !card.buttons.isEmpty {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: .ryco.x2) { buttons }
          VStack(spacing: .ryco.x2) { buttons }
        }
      }
    }
    .padding(.ryco.x4)
    .background(.ryco.card, in: .ryco(.panel))
  }

  private var buttons: some View {
    ForEach(card.buttons, id: \.action) { button in
      Button(button.label) { run(button.action) }
        .buttonStyle(.rycoDecision(isPrimary: button.isPrimary))
        .disabled(!button.isEnabled)
        .accessibilityIdentifier("automation.\(button.action.rawValue)")
    }
  }

  private func run(_ action: AutomationsCardAction) {
    switch action {
    case .approve, .reject:
      core.send(
        AutomationsDecideCommand(
          reference: reference, proposalId: card.id, isApproved: action == .approve))
    case .dismiss: core.send(AutomationsDismissCommand(proposalId: card.id))
    case .repropose: router.open(ScheduleEditorRoute(reference, mode: .repropose))
    }
  }
}

private struct AutomationRunRow: View {
  let run: AutomationsRun
  let open: () -> Void
  let retry: () -> Void

  var body: some View {
    HStack(spacing: .ryco.x3) {
      Button(action: open) {
        HStack(spacing: .ryco.x3) {
          VStack(alignment: .leading, spacing: .ryco.x0_5) {
            HStack(spacing: .ryco.x1_5) {
              Text(run.status).rycoFont(.body, .medium).foregroundStyle(run.tone.color)
              if run.isUnread {
                Circle().fill(.ryco.primary).frame(width: 8, height: 8)
              }
            }
            Text(run.when).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
            if !run.detail.isEmpty {
              Text(run.detail).rycoFont(.footnote).foregroundStyle(.ryco.foregroundMuted)
            }
          }
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
          if run.chat != nil { RycoRowChevron() }
        }
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress())
      // Without a chat a tap still takes the dot away.
      .disabled(run.chat == nil && !run.isUnread)
      .accessibilityLabel(run.accessibilityLabel)
      .accessibilityIdentifier("automation.run.\(run.id)")
      if let label = run.retry {
        Button(label, action: retry).buttonStyle(.rycoRowAction)
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3)
    .frame(minHeight: 56)
  }
}

extension ScheduleEditorRoute {
  init(_ reference: AutomationsReference, mode: AutomationsEditorMode) {
    self.init(
      environmentId: reference.environmentId, projectId: reference.projectId,
      mode: mode.rawValue, automationId: reference.automationId)
  }
}
