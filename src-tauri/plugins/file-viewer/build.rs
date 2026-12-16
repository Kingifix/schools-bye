fn main() {
    tauri_plugin::Builder::new(&[
        "open",
        "share",
        "haptic",
        "askNotifications",
        "canNotify",
        "openNotificationSettings",
        "testNotify",
        "schedule",
        "cancelAll",
    ])
    .ios_path("ios")
    .build();
}
