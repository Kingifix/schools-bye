// swift-tools-version:5.3
import PackageDescription

let package = Package(
  name: "tauri-plugin-file-viewer",
  platforms: [
    .macOS(.v10_13),
    .iOS(.v13),
  ],
  products: [
    .library(
      name: "tauri-plugin-file-viewer",
      type: .static,
      targets: ["tauri-plugin-file-viewer"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-file-viewer",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources")
  ]
)
