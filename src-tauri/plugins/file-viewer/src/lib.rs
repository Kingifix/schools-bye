use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    Runtime,
};

pub struct FileViewer<R: Runtime>(pub PluginHandle<R>);

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_file_viewer);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("file-viewer")
        .setup(|app, api| {
            #[cfg(target_os = "ios")]
            {
                use tauri::Manager;
                let handle = api.register_ios_plugin(init_plugin_file_viewer)?;
                app.manage(FileViewer(handle));
            }
            #[cfg(not(target_os = "ios"))]
            let _ = (app, api);
            Ok(())
        })
        .build()
}
