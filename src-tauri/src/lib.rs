use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItemBuilder};
use tauri::{Manager, RunEvent, WindowEvent};

struct Sidecar(Mutex<Option<Child>>);

/// Formats offered by the avatar picker. Anything that is not a common raster
/// image stays unselectable in the native panel, and the web layer validates
/// against the same list before it decodes the bytes.
#[cfg(target_os = "macos")]
const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff"];
#[cfg(target_os = "macos")]
const MAX_IMAGE_BYTES: u64 = 15 * 1024 * 1024;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct PickedImage {
    name: String,
    mime: String,
    data_url: String,
    size: u64,
}

#[cfg(target_os = "macos")]
fn mime_for_extension(extension: &str) -> Option<&'static str> {
    match extension {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "tif" | "tiff" => Some("image/tiff"),
        _ => None,
    }
}

/// Open the macOS open panel restricted to common image formats and return the
/// chosen file as a data URL, so the avatar pipeline never touches the
/// filesystem directly.
#[tauri::command]
async fn pick_image() -> Result<Option<PickedImage>, String> {
    #[cfg(target_os = "macos")]
    {
        use base64::{engine::general_purpose::STANDARD, Engine as _};

        let picked = tauri::async_runtime::spawn_blocking(|| {
            rfd::FileDialog::new()
                .set_title("选择图片")
                .add_filter("常见图片格式", IMAGE_EXTENSIONS)
                .pick_file()
        })
        .await
        .map_err(|error| format!("无法打开文件选择框：{error}"))?;

        let Some(path) = picked else {
            return Ok(None);
        };

        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let mime = mime_for_extension(&extension)
            .ok_or_else(|| "只支持 PNG、JPEG、GIF、WebP、BMP 或 TIFF 图片".to_string())?;

        let metadata =
            std::fs::metadata(&path).map_err(|error| format!("无法读取这张图片：{error}"))?;
        if metadata.len() > MAX_IMAGE_BYTES {
            return Err("图片不能超过 15 MB".to_string());
        }

        let bytes = std::fs::read(&path).map_err(|error| format!("无法读取这张图片：{error}"))?;
        if bytes.len() as u64 > MAX_IMAGE_BYTES {
            return Err("图片不能超过 15 MB".to_string());
        }

        let name = path
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| format!("avatar.{extension}"));

        return Ok(Some(PickedImage {
            name,
            mime: mime.to_string(),
            data_url: format!("data:{mime};base64,{}", STANDARD.encode(&bytes)),
            size: bytes.len() as u64,
        }));
    }

    #[cfg(not(target_os = "macos"))]
    {
        Err("当前平台暂不支持系统文件选择框".to_string())
    }
}

/// Absolute path of the enclosing `.app` bundle, or `None` in `tauri dev`.
fn app_bundle_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let macos_dir = exe.parent()?;
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name()? != "Contents" {
        return None;
    }
    let bundle = contents_dir.parent()?;
    if bundle.extension()? != "app" {
        return None;
    }
    Some(bundle.to_path_buf())
}

/// Marks the "restart the app" item inserted below "检查更新…".
const RESTART_MENU_ID: &str = "restart-app";

/// Default macOS menu plus "检查更新…" and "重新启动" right below
/// "About Bun Mail". Building on `Menu::default` keeps Services/Hide/Quit and
/// the Edit menu (copy & paste shortcuts) exactly as macOS expects them.
fn install_app_menu(app: &tauri::AppHandle) -> tauri::Result<()> {
    let menu = Menu::default(app)?;
    let check_updates = MenuItemBuilder::with_id("check-for-updates", "检查更新…").build(app)?;
    let restart = MenuItemBuilder::with_id(RESTART_MENU_ID, "重新启动").build(app)?;
    let items = menu.items()?;
    if let Some(app_menu) = items.first().and_then(|item| item.as_submenu()) {
        app_menu.insert(&check_updates, 1)?;
        app_menu.insert(&restart, 2)?;
    }
    app.set_menu(menu)?;
    Ok(())
}

/// Stops the Bun sidecar so the port is free for the next instance before this
/// process goes away.
fn stop_sidecar(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<Sidecar>() {
        if let Ok(mut guard) = state.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn spawn_server(version: &str, bundle: Option<&Path>) -> std::io::Result<Child> {
    // Debug builds always run the TypeScript entrypoint so `tauri dev` picks
    // up server changes. Release builds use the bundled sidecar.
    #[cfg(debug_assertions)]
    {
        let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let root = manifest_dir.parent().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "project root not found")
        })?;

        // LaunchServices does not necessarily inherit the user's shell PATH,
        // so `open "Bun Mail.app"` can start the debug shell without finding
        // `bun` on PATH. Try the common install locations explicitly instead
        // of leaving the app without a sidecar.
        let mut candidates: Vec<String> = Vec::new();
        if let Ok(value) = std::env::var("BUN_MAIL_BUN") {
            if !value.trim().is_empty() {
                candidates.push(value);
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            candidates.push(format!("{home}/.bun/bin/bun"));
        }
        candidates.push("/opt/homebrew/bin/bun".to_string());
        candidates.push("/usr/local/bin/bun".to_string());
        candidates.push("bun".to_string());

        let mut last_error: Option<std::io::Error> = None;
        for candidate in candidates {
            if candidate != "bun" && !std::path::Path::new(&candidate).is_file() {
                continue;
            }
            let mut command = Command::new(&candidate);
            command
                .arg("run")
                .arg("src/main.ts")
                .current_dir(root)
                .env("BUN_MAIL_PORT", "43117")
                .env("BUN_MAIL_APP_VERSION", version)
                .stdout(Stdio::inherit())
                .stderr(Stdio::inherit());
            if let Some(bundle) = bundle {
                command.env("BUN_MAIL_APP_BUNDLE", bundle);
            }
            let result = command.spawn();
            match result {
                Ok(child) => return Ok(child),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    last_error = Some(error);
                }
                Err(error) => return Err(error),
            }
        }

        Err(last_error.unwrap_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "bun executable not found; set BUN_MAIL_BUN to its absolute path",
            )
        }))
    }

    #[cfg(not(debug_assertions))]
    {
        let exe = std::env::current_exe()?;
        let dir = exe.parent().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::NotFound, "executable directory not found")
        })?;
        let sidecar = dir.join("bun-mail-server");
        if !sidecar.exists() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "bundled bun-mail-server sidecar not found",
            ));
        }
        let mut command = Command::new(sidecar);
        command
            .env("BUN_MAIL_PORT", "43117")
            .env("BUN_MAIL_APP_VERSION", version)
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if let Some(bundle) = bundle {
            command.env("BUN_MAIL_APP_BUNDLE", bundle);
        }
        command.spawn()
    }
}

/// Quits the current build and launches the freshly installed bundle. The
/// sidecar is stopped first so the new instance can bind its port.
#[tauri::command]
fn restart_to_update(app: tauri::AppHandle) -> Result<(), String> {
    let bundle = app_bundle_path().ok_or_else(|| "当前不是 .app 包，无法自动重启".to_string())?;

    stop_sidecar(&app);

    Command::new("/usr/bin/open")
        .arg("-n")
        .arg(&bundle)
        .spawn()
        .map_err(|error| format!("启动新版本失败：{error}"))?;

    app.exit(0);
    Ok(())
}

/// Applies the appearance chosen in Settings to the native shell, so window
/// vibrancy, the menu bar and the traffic lights follow the page. `None`
/// restores the system appearance.
#[tauri::command]
fn set_app_theme(app: tauri::AppHandle, theme: Option<String>) {
    let theme = match theme.as_deref() {
        Some("light") => Some(tauri::Theme::Light),
        Some("dark") => Some(tauri::Theme::Dark),
        _ => None,
    };
    app.set_theme(theme);
}

/// Full quit followed by a fresh launch. The sidecar is stopped first so the
/// new instance can bind the port, then the bundle is reopened through
/// LaunchServices without `-g`, which also brings the new window to the front.
fn restart_app(app: &tauri::AppHandle) {
    stop_sidecar(app);

    // `tauri dev` runs from a plain binary instead of an .app bundle.
    let Some(bundle) = app_bundle_path() else {
        app.restart();
    };

    match Command::new("/usr/bin/open")
        .arg("-n")
        .arg(&bundle)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(_) => app.exit(0),
        Err(error) => {
            eprintln!("failed to relaunch Bun Mail: {error}");
            app.restart();
        }
    }
}

/// WKWebView keeps a disk network cache keyed by the app's custom scheme.
/// Without invalidation, a freshly installed build can keep serving the
/// previous index.html (and its hashed JS/CSS), so an update appears to do
/// nothing. Clear only the network cache when CFBundleVersion changes; the
/// WebKit website data store (localStorage, theme choices) is left alone.
fn refresh_webview_cache_for_new_build() {
    #[cfg(target_os = "macos")]
    {
        let Some(bundle) = app_bundle_path() else {
            return;
        };
        let plist = bundle.join("Contents/Info.plist");
        let read_plist = |key: &str| -> Option<String> {
            let output = Command::new("/usr/bin/plutil")
                .args(["-extract", key, "raw", "-o", "-"])
                .arg(&plist)
                .output()
                .ok()?;
            let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
            (!value.is_empty()).then_some(value)
        };
        let Some(build) = read_plist("CFBundleVersion") else {
            return;
        };
        let Some(identifier) = read_plist("CFBundleIdentifier") else {
            return;
        };
        let Ok(home) = std::env::var("HOME") else {
            return;
        };
        let cache_root = PathBuf::from(home).join("Library/Caches").join(identifier);
        let marker = cache_root.join("webview-cache-build.txt");
        let previous = std::fs::read_to_string(&marker)
            .ok()
            .map(|value| value.trim().to_string());
        if previous.as_deref() == Some(build.as_str()) {
            return;
        }
        let network_cache = cache_root.join("WebKit/NetworkCache");
        if network_cache.exists() {
            let _ = std::fs::remove_dir_all(&network_cache);
        }
        if std::fs::create_dir_all(&cache_root).is_ok() {
            let _ = std::fs::write(&marker, &build);
        }
    }
}

pub fn run() {
    refresh_webview_cache_for_new_build();

    tauri::Builder::default()
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    // macOS convention: the red button closes the window, the
                    // app (and its mail sync sidecar) keeps running. Cmd+Q or
                    // the app menu still quits for real.
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            let version = app.package_info().version.to_string();
            let bundle = app_bundle_path();
            match spawn_server(&version, bundle.as_deref()) {
                Ok(child) => {
                    app.manage(Sidecar(Mutex::new(Some(child))));
                }
                Err(error) => {
                    eprintln!("failed to start Bun Mail server: {error}");
                    app.manage(Sidecar(Mutex::new(None)));
                }
            }

            install_app_menu(app.handle())?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == "check-for-updates" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                    // The web layer owns the update UI; it listens for this
                    // event and asks the sidecar to check for updates.
                    let _ = window
                        .eval("window.dispatchEvent(new CustomEvent('bunmail:check-updates'));");
                }
            } else if id == RESTART_MENU_ID {
                restart_app(app);
            }
        })
        .invoke_handler(tauri::generate_handler![
            pick_image,
            restart_to_update,
            set_app_theme
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| match event {
            RunEvent::Reopen {
                has_visible_windows,
                ..
            } => {
                if !has_visible_windows {
                    if let Some(window) = app_handle.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            }
            RunEvent::Exit | RunEvent::ExitRequested { .. } => {
                if let Some(state) = app_handle.try_state::<Sidecar>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
            }
            _ => {}
        });
}