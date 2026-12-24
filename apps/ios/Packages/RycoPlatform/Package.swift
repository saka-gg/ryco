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
  ],
  targets: [
    .target(name: "RycoPush"),
    .target(name: "RycoPlatform", dependencies: ["RycoPush"]),
    .testTarget(
      name: "RycoPlatformTests",
      dependencies: ["RycoPlatform", "RycoPush"],
      resources: [.copy("Fixtures")]
    ),
  ],
  swiftLanguageModes: [.v6]
)
