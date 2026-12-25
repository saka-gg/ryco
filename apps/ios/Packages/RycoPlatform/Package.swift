// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "RycoPlatform",
  platforms: [.iOS(.v18), .macOS(.v15)],
  products: [
    .library(name: "RycoPlatform", targets: ["RycoPlatform"]),
    // What the notification service extension shares with the app. It has little memory and no
    // use for the rest.
    .library(name: "RycoPush", targets: ["RycoPush"]),
    // What the widget extension shares with the app. Never the push key: a widget has no use for it.
    .library(name: "RycoGlance", targets: ["RycoGlance"]),
  ],
  targets: [
    .target(name: "RycoPush"),
    .target(name: "RycoGlance"),
    .target(name: "RycoPlatform", dependencies: ["RycoPush"]),
    .testTarget(
      name: "RycoPlatformTests",
      dependencies: ["RycoPlatform", "RycoPush", "RycoGlance"],
      resources: [.copy("Fixtures")]
    ),
  ],
  swiftLanguageModes: [.v6]
)
