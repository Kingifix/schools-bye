fn main() {
    tauri_plugin::Builder::new(&["open", "share"])
        .ios_path("ios")
        .build();
}
