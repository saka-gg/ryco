import RycoDesign
import RycoRuntime
import SwiftUI

/// Who may use a machine: its pairing links, its paired clients, and where it can be reached.
/// What this phone may not do is explained in place.
struct MachineAccessScreen: View {
  let environmentId: String

  var body: some View {
    TopicReader(ConnectionAccessTopic(environmentId: environmentId)) { access, state in
      MachineAccessContent(environmentId: environmentId, state: state, lists: access.lists)
    }
  }
}

private struct MachineAccessContent: View {
  let environmentId: String
  let state: ConnectionAccessTopic.State
  let lists: ConnectionAccessTopic.Lists

  @Environment(RycoCore.self) private var core
  /// The row whose command runs; "" for all of them.
  @State private var busy: String?
  @State private var error: String?
  @State private var notice: String?
  @State private var isAddingDevice = false
  @State private var shared: SharedLink?
  @State private var question: ConnectionConfirmation?
  @State private var confirmed: () -> Void = {}

  private struct SharedLink: Identifiable {
    let id: String
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: .ryco.x1_5) {
          Text(state.title)
            .rycoFont(.largeTitle, .bold)
            .foregroundStyle(.ryco.foreground)
            .accessibilityAddTraits(.isHeader)
          Text(state.subtitle)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foregroundMuted)
        }
        .padding(.horizontal, .ryco.pageInset)
        .padding(.top, .ryco.x5)
        if let notice {
          Text(notice)
            .rycoFont(.footnote)
            .foregroundStyle(.ryco.foreground)
            .frame(maxWidth: .infinity, alignment: .leading)
            .rycoCard(padding: .ryco.x3)
            .padding(.horizontal, .ryco.pageInset)
            .padding(.top, .ryco.x4)
        }
        if let error {
          RycoErrorBanner(error)
            .padding(.horizontal, .ryco.pageInset)
            .padding(.top, .ryco.x4)
            .accessibilityIdentifier("machine-access.error")
        }
        if state.known {
          if let unavailable = state.unavailable {
            AccessSection("Pairing and clients") {
              VStack(alignment: .leading, spacing: .ryco.x1) {
                Text(unavailable.title)
                  .rycoFont(.body, .medium)
                  .foregroundStyle(.ryco.foreground)
                Text(unavailable.detail)
                  .rycoFont(.footnote, leading: .relaxed)
                  .foregroundStyle(.ryco.foregroundMuted)
              }
              .padding(.ryco.x4)
              .accessibilityElement(children: .combine)
              .accessibilityIdentifier("machine-access.unavailable")
            }
          } else {
            links
            clients
          }
          network
        }
      }
      .padding(.bottom, 48)
    }
    .sheet(isPresented: $isAddingDevice) {
      AddDeviceSheet(environmentId: environmentId) { isAddingDevice = false }
    }
    .sheet(item: $shared) { ShareSheet(text: $0.id).presentationDetents([.medium, .large]) }
    .modifier(ConfirmationQuestion(question: $question, confirmed: { confirmed() }))
  }

  private var links: some View {
    AccessSection(
      "Pairing links",
      footnote:
        "A new code pairs one device as a client. It works once and expires in a few minutes."
    ) {
      Button {
        isAddingDevice = true
      } label: {
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text("Add a device")
            .rycoFont(.body, .bold)
            .foregroundStyle(.ryco.accentStrong)
          Text("Show a QR code, link and code to pair a phone or computer")
            .rycoFont(.label)
            .foregroundStyle(.ryco.foregroundMuted)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, .ryco.x4)
        .padding(.vertical, .ryco.x3_5)
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
      .accessibilityIdentifier("machine-access.add-device")
      if let status = state.linksStatus {
        AccessQuietRow(status, isLoading: state.loading)
      }
      ForEach(lists.links.rows) { row in
        AccessRow(row: row.value) {
          if row.value.canShare {
            Button("Share") { withLink(row.value.id) { shared = SharedLink(id: $0) } }
            Button("Copy link") { withLink(row.value.id, { copyText($0) }) }
          }
          if let revoke = row.value.revoke {
            Button(busy == row.value.id ? "Revoking…" : "Revoke", role: .destructive) {
              ask(revoke) {
                perform(
                  ConnectionRevokePairingLinkCommand(
                    environmentId: environmentId, linkId: row.value.id),
                  on: row.value.id)
              }
            }
          }
        }
        .disabled(busy != nil)
        .accessibilityIdentifier("machine-access.link")
      }
    }
  }

  private var clients: some View {
    AccessSection("Clients") {
      if let status = state.clientsStatus {
        AccessQuietRow(status, isLoading: state.loading)
      }
      ForEach(lists.clients.rows) { row in
        AccessRow(row: row.value) {
          if let revoke = row.value.revoke {
            Button(busy == row.value.id ? "Removing…" : "Remove", role: .destructive) {
              ask(revoke) {
                perform(
                  ConnectionRemoveClientCommand(
                    environmentId: environmentId, sessionId: row.value.id),
                  on: row.value.id)
              }
            }
          }
        }
        .disabled(busy != nil)
      }
    } trailing: {
      if let removeOthers = state.removeOthers {
        Button("Remove others") {
          ask(removeOthers) {
            perform(ConnectionRemoveOtherClientsCommand(environmentId: environmentId), on: "") {
              notice = $0.notice
            }
          }
        }
        .rycoFont(.label, .bold)
        .foregroundStyle(.ryco.dangerForeground)
        .buttonStyle(.rycoPress)
        .disabled(busy != nil)
      }
    }
  }

  private var network: some View {
    AccessSection("Network", footnote: state.networkFootnote) {
      if let summary = state.networkSummary {
        AccessEntry(title: "Network access", detail: summary)
      }
      if let isOn = state.tailscaleHttps {
        AccessEntry(
          title: "Tailscale HTTPS", status: isOn ? "On" : "Off", tone: isOn ? .success : .neutral)
      }
      if let status = state.endpointsStatus { AccessQuietRow(status, isLoading: false) }
      ForEach(lists.endpoints.rows) { row in
        let endpoint = row.value
        AccessEntry(
          title: endpoint.title, detail: endpoint.hint, mono: endpoint.address,
          status: endpoint.status,
          tone: endpoint.tone == .available
            ? .success : endpoint.tone == .unavailable ? .danger : .neutral)
      }
    }
  }

  private func ask(_ question: ConnectionConfirmation, then action: @escaping () -> Void) {
    confirmed = action
    self.question = question
  }

  private func withLink(_ id: String, _ use: @escaping (String) -> Void) {
    perform(ConnectionReadPairingLinkCommand(environmentId: environmentId, linkId: id), on: id) {
      use($0.link)
    }
  }

  private func perform<Command: BridgeCommand>(
    _ command: Command, on row: String, then done: @escaping (Command.Result) -> Void = { _ in }
  ) {
    guard busy == nil else { return }
    busy = row
    error = nil
    notice = nil
    Task {
      defer { busy = nil }
      do throws(CommandError<Command.Failure>) {
        done(try await core.run(command))
      } catch {
        self.error = error.message
      }
    }
  }
}

/// A titled card with hairlines between its rows.
private struct AccessSection<Content: View, Trailing: View>: View {
  let title: String
  let footnote: String?
  let content: Content
  let trailing: Trailing

  init(
    _ title: String, footnote: String? = nil, @ViewBuilder content: () -> Content,
    @ViewBuilder trailing: () -> Trailing = { EmptyView() }
  ) {
    self.title = title
    self.footnote = footnote
    self.content = content()
    self.trailing = trailing()
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: .ryco.x3) {
        Text(title)
          .rycoFont(.footnote, .medium)
          .foregroundStyle(.ryco.foregroundMuted)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityAddTraits(.isHeader)
        trailing
      }
      .frame(minHeight: 24)
      .padding(.bottom, .ryco.x2_5)
      VStack(alignment: .leading, spacing: 0) {
        Group(subviews: content) { rows in
          ForEach(rows) { row in
            row.overlay(alignment: .top) {
              if row.id != rows.first?.id {
                Rectangle().fill(.ryco.borderSubtle).frame(height: 1)
              }
            }
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .clipShape(.ryco(.card))
      .rycoSurface(.ryco.card, border: .ryco.border)
      if let footnote {
        Text(footnote)
          .rycoFont(.label, leading: .relaxed)
          .foregroundStyle(.ryco.foregroundMuted)
          .padding(.top, .ryco.x2)
      }
    }
    .padding(.horizontal, .ryco.pageInset)
    .padding(.top, 28)
  }
}

private struct AccessQuietRow: View {
  let title: String
  let isLoading: Bool

  init(_ title: String, isLoading: Bool) {
    self.title = title
    self.isLoading = isLoading
  }

  var body: some View {
    HStack(spacing: .ryco.x3) {
      if isLoading { ProgressView().tint(.ryco.spinner) }
      Text(title)
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.foregroundMuted)
    }
    .padding(.ryco.x4)
  }
}

/// One link or client, with what can be done with it under it.
private struct AccessRow<Actions: View>: View {
  let row: ConnectionAccessRow
  @ViewBuilder let actions: Actions

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      AccessEntry(
        title: row.title, detail: row.detail, note: row.note, status: row.status,
        tone: row.live ? .success : .neutral)
      if row.canShare || row.revoke != nil {
        HStack(spacing: .ryco.x2) { actions }
          .buttonStyle(.rycoRowAction)
          .padding(.horizontal, .ryco.x4)
          .padding(.bottom, .ryco.x3_5)
      }
    }
  }
}

private struct AccessEntry: View {
  let title: String
  var detail: String?
  var mono: String?
  var note: String?
  var status: String?
  var tone = RycoStatusPill.Tone.neutral

  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let isStacked = textSize.isAccessibilitySize
    let layout =
      isStacked
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: .ryco.x2))
      : AnyLayout(HStackLayout(alignment: .top, spacing: .ryco.x3))
    layout {
      VStack(alignment: .leading, spacing: .ryco.x0_5) {
        Text(title)
          .rycoFont(.body, .medium)
          .foregroundStyle(.ryco.foreground)
          .lineLimit(2)
        if let detail {
          Text(detail).rycoFont(.label).foregroundStyle(.ryco.foregroundMuted).lineLimit(3)
        }
        if let mono {
          Text(mono)
            .rycoMono(.label)
            .foregroundStyle(.ryco.foregroundMuted)
            .lineLimit(2)
            .textSelection(.enabled)
        }
        if let note {
          Text(note).rycoFont(.label).foregroundStyle(.ryco.foregroundTertiary)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if let status {
        RycoStatusPill(status, tone: tone)
          .lineLimit(isStacked ? nil : 1)
          .fixedSize(horizontal: !isStacked, vertical: true)
      }
    }
    .padding(.horizontal, .ryco.x4)
    .padding(.vertical, .ryco.x3_5)
  }
}

/// The system's share sheet, for a link that is read only when it is asked for.
private struct ShareSheet: UIViewControllerRepresentable {
  let text: String

  func makeUIViewController(context: Context) -> UIActivityViewController {
    UIActivityViewController(activityItems: [text], applicationActivities: nil)
  }

  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
