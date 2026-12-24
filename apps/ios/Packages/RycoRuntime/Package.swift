// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "RycoRuntime",
  // macOS only so that `swift test` runs without a simulator.
  platforms: [.iOS(.v18), .macOS(.v15)],
  products: [.library(name: "RycoRuntime", targets: ["RycoRuntime"])],
  targets: [
    .target(name: "RycoRuntime"),
    .testTarget(name: "RycoRuntimeTests", dependencies: ["RycoRuntime"]),
  ]
)
