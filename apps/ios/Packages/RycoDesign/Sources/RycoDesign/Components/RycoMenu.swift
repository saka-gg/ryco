import SwiftUI

/// The system's menu over a list of ``RycoMenuAction``. This is the default for every menu; use
/// ``RycoMenuPanel`` in a popover only when the reader must be able to search the entries.
public struct RycoMenu<Label: View>: View {
  private let actions: [RycoMenuAction]
  private let title: String?
  private let staysOpen: Bool
  private let onSelect: (String) -> Void
  private let label: Label

  /// - Parameters:
  ///   - title: a heading over the first entries.
  ///   - staysOpen: keeps the menu open after a choice, for several settings in one menu.
  ///   - onSelect: gets the id of the chosen entry.
  public init(
    _ actions: [RycoMenuAction], title: String? = nil, staysOpen: Bool = false,
    onSelect: @escaping (String) -> Void, @ViewBuilder label: () -> Label
  ) {
    self.actions = actions
    self.title = title
    self.staysOpen = staysOpen
    self.onSelect = onSelect
    self.label = label()
  }

  public var body: some View {
    Menu {
      // As an entry: the entries come in sections, and one around them all shows no title.
      let heading = title.map { RycoMenuAction(id: "menu-title", title: $0, role: .heading) }
      RycoMenuItems([heading].compactMap(\.self) + actions, onSelect: onSelect)
    } label: {
      label
    }
    #if os(iOS)
      .menuActionDismissBehavior(staysOpen ? .disabled : .automatic)
    #endif
  }
}

/// The entries alone, for a `.contextMenu` or a toolbar menu:
///
///     row.contextMenu { RycoMenuItems(actions, onSelect: run) }
public struct RycoMenuItems: View {
  private let actions: [RycoMenuAction]
  private let onSelect: (String) -> Void

  public init(_ actions: [RycoMenuAction], onSelect: @escaping (String) -> Void) {
    self.actions = actions
    self.onSelect = onSelect
  }

  public var body: some View {
    ForEach(RycoMenuSection.split(actions)) { section in
      if let heading = section.heading {
        Section(heading) { entries(section.actions) }
      } else {
        Section { entries(section.actions) }
      }
    }
  }

  private func entries(_ actions: [RycoMenuAction]) -> some View {
    ForEach(actions) { action in
      Group {
        if !action.children.isEmpty {
          Menu {
            RycoMenuItems(action.children, onSelect: onSelect)
          } label: {
            label(action)
          }
        } else if let isOn = action.isOn {
          Toggle(isOn: Binding(get: { isOn }, set: { _ in onSelect(action.id) })) {
            label(action)
          }
        } else {
          Button(role: action.role == .destructive ? .destructive : nil) {
            onSelect(action.id)
          } label: {
            label(action)
          }
        }
      }
      .disabled(action.isDisabled)
    }
  }

  /// A menu reads up to two texts and an image as its title, subtitle and icon.
  @ViewBuilder private func label(_ action: RycoMenuAction) -> some View {
    Text(action.title)
    if let subtitle = action.subtitle { Text(subtitle) }
    if let systemImage = action.systemImage { Image(systemName: systemImage) }
  }
}

/// A searchable menu for a popover: rows with an icon, a subtitle and a checkmark, submenus that
/// slide in, and a search over all of them.
///
///     button.rycoPopover(isPresented: $isPresented) {
///       RycoMenuPanel(models, title: "Model", searchPrompt: "Search models", onSelect: pick) {
///         RycoProviderIcon(driver: $0.id)
///       }
///     }
public struct RycoMenuPanel<Icon: View>: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var path: [String]
  @State private var isGoingBack = false
  @State private var query = ""
  private let actions: [RycoMenuAction]
  private let title: String?
  private let searchPrompt: String?
  private let emptyMessage: String
  private let staysOpen: Bool
  private let onSelect: (String) -> Void
  private let icon: (RycoMenuAction) -> Icon

  /// - Parameters:
  ///   - title: a heading over the top level.
  ///   - searchPrompt: the search field's placeholder; nil leaves the field out.
  ///   - emptyMessage: shown when no entry matches the search.
  ///   - initialSubmenu: the id of a submenu to open first.
  ///   - staysOpen: keeps the popover open after a choice.
  ///   - icon: drawn before an entry's title.
  public init(
    _ actions: [RycoMenuAction], title: String? = nil, searchPrompt: String? = nil,
    emptyMessage: String = "Nothing matches that search.", initialSubmenu: String? = nil,
    staysOpen: Bool = false, onSelect: @escaping (String) -> Void,
    @ViewBuilder icon: @escaping (RycoMenuAction) -> Icon
  ) {
    self.actions = actions
    self.title = title
    self.searchPrompt = searchPrompt
    self.emptyMessage = emptyMessage
    self.staysOpen = staysOpen
    self.onSelect = onSelect
    self.icon = icon
    _path = State(initialValue: initialSubmenu.map { [$0] } ?? [])
  }

  public var body: some View {
    let parent = RycoMenuLevel.parent(in: actions, path: path)
    VStack(spacing: 0) {
      header(parent: parent)
      if let searchPrompt { search(searchPrompt) }
      RycoFittingScrollView { rows(parent: parent) }
        .id(path)
        .transition(levelTransition)
    }
    .clipped()
  }

  /// The panel at its full height without a scroll view, for the gallery's stills.
  var unscrolled: some View {
    let parent = RycoMenuLevel.parent(in: actions, path: path)
    return VStack(spacing: 0) {
      header(parent: parent)
      rows(parent: parent)
    }
  }

  @ViewBuilder private func header(parent: RycoMenuAction?) -> some View {
    if let parent {
      Button {
        navigate(to: Array(path.dropLast()), back: true)
      } label: {
        HStack(spacing: .ryco.x2) {
          RycoSymbol("chevron.left", size: 13).foregroundStyle(.ryco.icon)
          icon(parent)
          Text(parent.title)
            .rycoFont(.footnote, .bold)
            .foregroundStyle(.ryco.foreground)
          Spacer(minLength: 0)
        }
        .padding(.horizontal, .ryco.x3_5)
        .padding(.vertical, .ryco.x2_5)
        .frame(minHeight: .ryco.touchTarget)
        .contentShape(.rect)
      }
      .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
      .accessibilityLabel("Back to \(title ?? "menu")")
    } else if let title {
      Text(title)
        .rycoFont(.label)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
        .padding(.horizontal, .ryco.x3_5)
        .padding(.vertical, .ryco.x2)
        .accessibilityAddTraits(.isHeader)
      Rectangle().fill(.ryco.border).frame(height: 1)
    }
  }

  private func search(_ prompt: String) -> some View {
    HStack(spacing: .ryco.x2) {
      RycoSymbol("magnifyingglass", size: 14).foregroundStyle(.ryco.iconSubtle)
      TextField(prompt, text: $query, prompt: Text(prompt).foregroundStyle(.ryco.iconSubtle))
        .textFieldStyle(.plain)
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.foreground)
        .autocorrectionDisabled()
        #if os(iOS)
          .textInputAutocapitalization(.never)
        #endif
    }
    .padding(.horizontal, .ryco.x2_5)
    .frame(minHeight: 40)
    .background(.ryco.subtle, in: .ryco(.control))
    .padding(.horizontal, .ryco.x3)
    .padding(.vertical, .ryco.x2)
  }

  @ViewBuilder private func rows(parent: RycoMenuAction?) -> some View {
    let level = RycoMenuLevel.actions(in: actions, parent: parent, query: query)
    if level.isEmpty {
      Text(emptyMessage)
        .rycoFont(.footnote)
        .foregroundStyle(.ryco.foregroundMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.ryco.x4)
    }
    VStack(spacing: 0) {
      ForEach(level) { action in
        if action.startsGroup, action.id != level.first?.id {
          Rectangle()
            .fill(.ryco.border)
            .frame(height: 1)
            .padding(.horizontal, .ryco.x3)
            .padding(.vertical, .ryco.x1)
        }
        if action.role == .heading {
          Text(action.title)
            .rycoFont(.label, .medium)
            .foregroundStyle(.ryco.foregroundMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, .ryco.x3_5)
            .padding(.top, .ryco.x2)
            .padding(.bottom, .ryco.x1)
            .accessibilityAddTraits(.isHeader)
        } else {
          row(action)
        }
      }
    }
  }

  private func row(_ action: RycoMenuAction) -> some View {
    let tint: Color? =
      switch action.role {
      case .destructive: .ryco.dangerForeground
      case .caution: .ryco.accessCaution
      case .heading, nil: nil
      }
    return Button {
      select(action)
    } label: {
      HStack(spacing: .ryco.x2_5) {
        icon(action)
        VStack(alignment: .leading, spacing: .ryco.x0_5) {
          Text(action.title)
            .rycoFont(.footnote, .bold)
            .foregroundStyle(tint ?? .ryco.foreground)
          if let subtitle = action.subtitle {
            Text(subtitle)
              .rycoFont(.label, leading: .snug)
              .foregroundStyle(.ryco.foregroundMuted)
          }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        if !action.children.isEmpty {
          RycoSymbol("chevron.right", size: 13).foregroundStyle(.ryco.iconSubtle)
        } else if action.isOn == true {
          RycoSymbol("checkmark", size: 15).foregroundStyle(.ryco.icon)
        } else if let systemImage = action.systemImage {
          RycoSymbol(systemImage, size: 15)
            .foregroundStyle(tint ?? .ryco.icon)
        }
      }
      .padding(.horizontal, .ryco.x3_5)
      .padding(.vertical, .ryco.x2_5)
      .frame(minHeight: .ryco.touchTarget)
      .contentShape(.rect)
    }
    .buttonStyle(.rycoPress(opacity: 1, fill: .ryco.subtle, in: .rect))
    .disabled(action.isDisabled)
    .opacity(action.isDisabled ? 0.45 : 1)
    .accessibilityAddTraits(action.isOn == true ? .isSelected : [])
  }

  private var levelTransition: AnyTransition {
    if reduceMotion { return .identity }
    let direction: CGFloat = isGoingBack ? -1 : 1
    return .asymmetric(
      insertion: .offset(x: 4 * direction).combined(with: .opacity)
        .animation(.ryco(.levelIn).delay(RycoMotion.levelOut.duration)),
      removal: .offset(x: -4 * direction).combined(with: .opacity)
        .animation(.ryco(.levelOut)))
  }

  private func navigate(to path: [String], back: Bool) {
    isGoingBack = back
    withAnimation(RycoMotion.resize.animation(reduceMotion: reduceMotion)) {
      self.path = path
      query = ""
    }
  }

  private func select(_ action: RycoMenuAction) {
    guard action.children.isEmpty else {
      navigate(to: path + [action.id], back: false)
      return
    }
    if !staysOpen {
      dismiss()
    } else if path.count > 1 {
      // A nested submenu folds away part of its parent's list, where the choice now shows.
      navigate(to: Array(path.dropLast()), back: true)
    }
    onSelect(action.id)
  }
}

extension RycoMenuPanel where Icon == EmptyView {
  public init(
    _ actions: [RycoMenuAction], title: String? = nil, searchPrompt: String? = nil,
    emptyMessage: String = "Nothing matches that search.", initialSubmenu: String? = nil,
    staysOpen: Bool = false, onSelect: @escaping (String) -> Void
  ) {
    self.init(
      actions, title: title, searchPrompt: searchPrompt, emptyMessage: emptyMessage,
      initialSubmenu: initialSubmenu, staysOpen: staysOpen, onSelect: onSelect
    ) { _ in EmptyView() }
  }
}

/// A scroll view as tall as its content, up to the height it is offered.
public struct RycoFittingScrollView<Content: View>: View {
  @State private var contentHeight: CGFloat?
  private let content: Content

  public init(@ViewBuilder content: () -> Content) { self.content = content() }

  public var body: some View {
    ScrollView {
      content.onGeometryChange(for: CGFloat.self, of: \.size.height) { contentHeight = $0 }
    }
    .scrollBounceBehavior(.basedOnSize)
    .scrollIndicators(.hidden)
    .frame(idealHeight: contentHeight, maxHeight: contentHeight)
  }
}
