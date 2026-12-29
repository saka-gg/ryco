import RycoDesign
import RycoRuntime
import SwiftUI

/// Over the composer while the chat has a simulator or emulator attached: names it and leads to
/// its live screen.
struct DevicePill: View {
  let environmentId: String
  let threadId: String

  @Environment(RycoCore.self) private var core
  @Environment(Router.self) private var router
  @State private var store: TopicStore<DevicesPillTopic>?

  var body: some View {
    // Nothing at all without a device: no spinner, and no room taken.
    HStack(spacing: 0) {
      if let pill = store?.state?.pill {
        Button {
          router.open(ThreadDeviceRoute(environmentId: environmentId, threadId: threadId))
        } label: {
          HStack(spacing: .ryco.x1_5) {
            RycoSymbol("iphone", size: 14).foregroundStyle(.ryco.iconMuted)
            Text(pill.name).rycoFont(.label, .medium).foregroundStyle(.ryco.foreground)
            Text("· \(pill.detail)").rycoFont(.label).foregroundStyle(.ryco.foregroundMuted)
          }
          .lineLimit(1)
          .padding(.horizontal, .ryco.x3)
          .padding(.vertical, .ryco.x2)
          .rycoGlass(in: .capsule)
          .contentShape(RycoTouchShape(.capsule))
        }
        .buttonStyle(.rycoPress)
        .accessibilityLabel("\(pill.accessibilityLabel), \(pill.detail)")
        .accessibilityIdentifier("device.pill")
        .padding(.horizontal, .ryco.x4)
        .padding(.vertical, .ryco.x1_5)
      }
      Spacer(minLength: 0)
    }
    .onAppear {
      store = store ?? core.subscribe(
        to: DevicesPillTopic(environmentId: environmentId, threadId: threadId))
    }
  }
}
