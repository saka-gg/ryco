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
    // What the share extension and Shortcuts hand over to the app, and what it leaves for them.
    // Apart from RycoPush: neither needs the push key.
    .library(name: "RycoHandOver", targets: ["RycoHandOver"]),
  ],
  targets: [
    .target(name: "RycoPush"),
    .target(name: "RycoHandOver"),
    .target(name: "RycoPlatform", dependencies: ["RycoPush"]),
    .testTarget(
      name: "RycoPlatformTests",
      dependencies: ["RycoPlatform", "RycoPush", "RycoHandOver"],
      resources: [.copy("Fixtures")]
    ),
  ],
  swiftLanguageModes: [.v6]
)
